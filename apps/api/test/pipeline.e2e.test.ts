// The two end-to-end tests of docs/TESTING.md#end-to-end-tests: the api, the worker as its own
// process, Postgres, Redis and the mock receiver, driven only through HTTP as a user would.
// E2E-1 is the happy path with a filter; E2E-2 is failure -> DEAD -> replay. Both use the
// integration backoff profile from .env.test (20 ms base, 200 ms cap, 4 attempts).
import type { Delivery, DeliveryDetail, EventDetail } from '@hdl/shared';
import { Webhook } from 'standardwebhooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRoute,
  openLiveStream,
  sendWebhook,
  startSystem,
  startWorkerProcess,
  waitFor,
} from './e2e-helpers.js';
import type { E2eSystem, LiveStream, WorkerProcess } from './e2e-helpers.js';

const MATCHING = '{"type":"order.created","data":{"id":"ord_1","amount":250}}';
const NOT_MATCHING = '{"type":"order.updated","data":{"id":"ord_1","amount":250}}';

/** The integration profile's backoff ceilings after attempts 1, 2 and 3: base * 2^(n-1). */
const CEILINGS_MS = [20, 40, 80];

let system: E2eSystem;
let worker: WorkerProcess;
let stream: LiveStream;

beforeAll(async () => {
  system = await startSystem();
  worker = await startWorkerProcess(system.workerEnv);
  stream = await openLiveStream(system);
});

afterAll(async () => {
  stream?.close();
  await worker?.kill();
  await system?.close();
});

/** Polls GET /api/v1/events/{id} until `ready` accepts it. */
function waitForEvent(eventId: string, ready: (event: EventDetail) => boolean) {
  return waitFor(
    async () => {
      const { status, body } = await system.call<EventDetail>('GET', `/api/v1/events/${eventId}`);
      return status === 200 && ready(body) ? body : null;
    },
    { what: `event ${eventId}` },
  );
}

/** Polls GET /api/v1/deliveries/{id} until `ready` accepts it. */
function waitForDelivery(deliveryId: string, ready: (delivery: DeliveryDetail) => boolean) {
  return waitFor(
    async () => {
      const { status, body } = await system.call<DeliveryDetail>(
        'GET',
        `/api/v1/deliveries/${deliveryId}`,
      );
      return status === 200 && ready(body) ? body : null;
    },
    { what: `delivery ${deliveryId}` },
  );
}

describe('E2E-1 happy path', () => {
  it('a matching webhook is verified, fanned out, delivered byte-identical and signed, and streamed live', async () => {
    const route = await createRoute(system, 'e2e-happy', { body: { type: 'order.created' } });

    const sent = await sendWebhook(system.baseUrl, route.source, MATCHING);
    expect(sent.status).toBe(202);
    expect(sent.body.status).toBe('accepted');
    const eventId = sent.body.id;

    const event = await waitForEvent(
      eventId,
      (e) => e.status === 'FANNED_OUT' && e.deliveries[0]?.status === 'SUCCEEDED',
    );
    expect(event).toMatchObject({ deliveryCount: 1, filteredCount: 0, body: MATCHING });
    expect(event.deliveries).toHaveLength(1);

    // What the subscriber received.
    const [request] = system.receiver.requests('e2e-happy');
    expect(request).toBeDefined();
    expect(request!.body).toBe(MATCHING);
    expect(request!.headers['webhook-id']).toBe(eventId);
    // Verified with the official package and the secret the API showed once at creation.
    expect(() =>
      new Webhook(route.destination.signingSecret).verify(request!.body, request!.headers),
    ).not.toThrow();

    // NFR5: the attempt reached the live stream within 2 s of being made.
    const lifecycle = await waitFor(
      () => {
        const forEvent = stream.messages.filter(
          ({ message }) => 'eventId' in message.data && message.data.eventId === eventId,
        );
        const types = forEvent.map(({ message }) => message.type);
        return types.includes('delivery.attempted') ? forEvent : null;
      },
      { timeoutMs: 5000, what: 'stream messages' },
    );
    const types = lifecycle.map(({ message }) => message.type);
    expect(types).toEqual(
      expect.arrayContaining(['event.received', 'delivery.created', 'delivery.attempted']),
    );
    const delivery = await system.call<DeliveryDetail>(
      'GET',
      `/api/v1/deliveries/${event.deliveries[0]!.id}`,
    );
    const attempt = delivery.body.attempts[0]!;
    const attemptEndedAt = new Date(attempt.startedAt).getTime() + attempt.durationMs;
    const streamed = lifecycle.find(({ message }) => message.type === 'delivery.attempted')!;
    expect(streamed.receivedAt - attemptEndedAt).toBeLessThan(2000);
  });

  it('a non-matching webhook is FANNED_OUT with one filtered connection, and the receiver sees nothing', async () => {
    const route = await createRoute(system, 'e2e-filtered', { body: { type: 'order.created' } });

    const sent = await sendWebhook(system.baseUrl, route.source, NOT_MATCHING);
    expect(sent.status).toBe(202);

    const event = await waitForEvent(sent.body.id, (e) => e.status === 'FANNED_OUT');
    expect(event).toMatchObject({ deliveryCount: 0, filteredCount: 1, deliveries: [] });
    expect(system.receiver.requests('e2e-filtered')).toHaveLength(0);
  });
});

describe('E2E-2 failure -> DEAD -> replay', () => {
  it('an always-failing destination goes DEAD after 4 attempts within the backoff ceilings; replay succeeds with the same webhook-id', async () => {
    const route = await createRoute(system, 'e2e-dead');
    system.receiver.setScenario('e2e-dead', { default: { status: 503 } });

    const sent = await sendWebhook(system.baseUrl, route.source, MATCHING);
    expect(sent.status).toBe(202);
    const eventId = sent.body.id;
    const event = await waitForEvent(eventId, (e) => e.deliveries.length === 1);
    const originalId = event.deliveries[0]!.id;

    // 2. Four attempts, each a retryable failure, then DEAD.
    const dead = await waitForDelivery(originalId, (d) => d.status === 'DEAD');
    expect(dead).toMatchObject({ deadReason: 'RETRIES_EXHAUSTED', attemptCount: 4 });
    expect(dead.attempts.map((a) => a.outcome)).toEqual(Array(4).fill('RETRYABLE_FAILURE'));
    expect(dead.attempts.map((a) => a.statusCode)).toEqual([503, 503, 503, 503]);

    // 3. The wait scheduled after each failed attempt never exceeds its ceiling. The stream
    //    carries each attempt's nextAttemptAt; the worker sets it right after the response, so
    //    nextAttemptAt - (start + duration) is the chosen delay plus a few ms of bookkeeping.
    //    The worker publishes each attempt after committing it, so the API can say DEAD a moment
    //    before the last message arrives: wait for it.
    const attempted = await waitFor(
      () => {
        const forDelivery = stream.messages
          .map(({ message }) => message)
          .filter((m) => m.type === 'delivery.attempted' && m.data.deliveryId === originalId);
        return forDelivery.length >= 4 ? forDelivery : null;
      },
      { timeoutMs: 5000, what: 'four delivery.attempted messages' },
    );
    expect(attempted).toHaveLength(4);
    for (let i = 0; i < 3; i += 1) {
      const attempt = dead.attempts[i]!;
      const message = attempted.find(
        (m) => m.type === 'delivery.attempted' && m.data.attemptNumber === attempt.attemptNumber,
      );
      if (message?.type !== 'delivery.attempted' || message.data.nextAttemptAt === null) {
        throw new Error(`No nextAttemptAt streamed for attempt ${attempt.attemptNumber}`);
      }
      const attemptEnd = new Date(attempt.startedAt).getTime() + attempt.durationMs;
      const scheduledWait = new Date(message.data.nextAttemptAt).getTime() - attemptEnd;
      expect(scheduledWait).toBeLessThanOrEqual(CEILINGS_MS[i]! + 50);
      // And the next attempt did not start before it was due.
      const nextStart = new Date(dead.attempts[i + 1]!.startedAt).getTime();
      expect(nextStart).toBeGreaterThanOrEqual(new Date(message.data.nextAttemptAt).getTime() - 5);
    }
    expect(system.receiver.requests('e2e-dead')).toHaveLength(4);

    // 4–6. Fix the receiver and replay: a new delivery, trigger REPLAY, delivered.
    system.receiver.setScenario('e2e-dead', { default: { status: 200 } });
    const replayed = await system.call<Delivery>('POST', `/api/v1/deliveries/${originalId}/replay`);
    expect(replayed.status).toBe(202);
    expect(replayed.body).toMatchObject({ trigger: 'REPLAY', replayOfId: originalId });
    const replay = await waitForDelivery(replayed.body.id, (d) => d.status === 'SUCCEEDED');
    expect(replay.attempts).toHaveLength(1);

    // The original is history and stays as it was.
    const original = await system.call<DeliveryDetail>('GET', `/api/v1/deliveries/${originalId}`);
    expect(original.body).toMatchObject({ status: 'DEAD', attemptCount: 4 });
    expect(original.body.attempts).toHaveLength(4);

    // The replay carried the same webhook-id, so a deduplicating receiver can recognise it.
    const requests = system.receiver.requests('e2e-dead');
    expect(requests).toHaveLength(1); // setScenario cleared the record
    expect(requests[0]!.headers['webhook-id']).toBe(eventId);
  });

  it('replaying a delivery that is still RETRYING is a 409', async () => {
    const route = await createRoute(system, 'e2e-retrying');
    // First attempt fails; the second hangs for 3 s, so the delivery sits in RETRYING meanwhile.
    system.receiver.setScenario('e2e-retrying', {
      responses: [{ status: 503 }, { status: 200, delayMs: 3000 }],
      default: { status: 200 },
    });

    const sent = await sendWebhook(system.baseUrl, route.source, MATCHING);
    const event = await waitForEvent(sent.body.id, (e) => e.deliveries.length === 1);
    const deliveryId = event.deliveries[0]!.id;
    await waitForDelivery(deliveryId, (d) => d.status === 'RETRYING');

    const response = await system.call<{ error: { code: string } }>(
      'POST',
      `/api/v1/deliveries/${deliveryId}/replay`,
    );
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('CONFLICT');

    // Let it finish, so the worker is idle when the file ends.
    await waitForDelivery(deliveryId, (d) => d.status === 'SUCCEEDED');
  });
});
