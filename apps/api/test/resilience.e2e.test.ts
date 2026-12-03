// Resilience tests for the non-functional requirements (docs/PRD.md#non-functional-requirements,
// docs/TESTING.md#resilience-tests-day-4): the system keeps its promises when a part fails.
// NFR2: the worker is killed mid-delivery. NFR3: the retry schedule stays within its bound.
// NFR4: Redis is unreachable while webhooks arrive.
// Each describe builds its own api, worker process and tenant, and tears them down.
import type { DeliveryDetail, EventDetail } from '@hdl/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRoute,
  sendWebhook,
  startSystem,
  startTcpProxy,
  startWorkerProcess,
  waitFor,
} from './e2e-helpers.js';
import type { E2eSystem, TcpProxy, WorkerProcess } from './e2e-helpers.js';

const BODY = '{"type":"order.created","data":{"id":"ord_1","amount":250}}';

let system: E2eSystem | undefined;
let workers: WorkerProcess[] = [];
let proxy: TcpProxy | undefined;

afterEach(async () => {
  for (const worker of workers) await worker.kill();
  workers = [];
  await system?.close();
  system = undefined;
  await proxy?.close();
  proxy = undefined;
});

/** Every delivery of the tenant, from the database (the API pages them; this is simpler). */
function deliveriesOf(s: E2eSystem) {
  return s.t.prisma.delivery.findMany({ where: { tenantId: s.tenant.id } });
}

describe('NFR2 the worker is killed mid-delivery', () => {
  it('NFR2 every accepted event still reaches SUCCEEDED, with at most duplicate sends', async () => {
    system = await startSystem();
    // Short lock settings so the orphaned jobs are re-run in seconds. In production the lock is
    // 30 s, so the same recovery takes up to a minute (docs/QUEUES.md#stalled-jobs).
    const stalled = { lockDuration: 4000, stalledInterval: 1000, maxStalledCount: 1 };
    const first = await startWorkerProcess(system.workerEnv, { entry: 'crash-test', stalled });
    workers.push(first);
    const route = await createRoute(system, 'nfr2');
    // Every answer takes 2 s, so requests are certainly in flight when the worker dies.
    system.receiver.setScenario('nfr2', { default: { status: 200, delayMs: 2000 } });

    const webhookIds = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const sent = await sendWebhook(system.baseUrl, route.source, BODY);
      expect(sent.status).toBe(202);
      webhookIds.add(sent.body.id);
    }

    // Wait until all 20 deliveries exist and the receiver is holding requests open, then kill.
    const s = system;
    await waitFor(async () => (await deliveriesOf(s)).length === 20, { what: '20 deliveries' });
    await waitFor(() => s.receiver.requests('nfr2').length >= 10, { what: 'requests in flight' });
    await first.kill();

    const atKill = await deliveriesOf(system);
    const unfinished = atKill.filter((d) => d.status !== 'SUCCEEDED');
    // If everything had finished already, this test would prove nothing.
    expect(unfinished.length).toBeGreaterThan(0);

    // A new worker takes over the orphaned jobs once their locks expire.
    workers.push(await startWorkerProcess(system.workerEnv, { entry: 'crash-test', stalled }));

    const finished = await waitFor(
      async () => {
        const rows = await deliveriesOf(s);
        return rows.every((d) => d.status === 'SUCCEEDED') ? rows : null;
      },
      { timeoutMs: 40_000, intervalMs: 250, what: 'every delivery SUCCEEDED' },
    );
    expect(finished).toHaveLength(20);

    // Every event reached the receiver at least once. Duplicates are allowed (at-least-once)
    // and expected here: a request that was sent but not recorded is sent again.
    const seen = system.receiver.requests('nfr2').map((r) => r.headers['webhook-id']);
    for (const id of webhookIds) expect(seen).toContain(id);
    expect(seen.length).toBeGreaterThanOrEqual(20);
  });
});

describe('NFR3 the retry schedule is bounded', () => {
  it('NFR3 first to last attempt takes less than the sum of the backoff ceilings plus attempt time', async () => {
    system = await startSystem();
    workers.push(await startWorkerProcess(system.workerEnv));
    const route = await createRoute(system, 'nfr3');
    system.receiver.setScenario('nfr3', { default: { status: 500 } });

    const sent = await sendWebhook(system.baseUrl, route.source, BODY);
    const s = system;
    const event = await waitFor(async () => {
      const { body } = await s.call<EventDetail>('GET', `/api/v1/events/${sent.body.id}`);
      return body.deliveries.length === 1 ? body : null;
    });
    const dead = await waitFor(async () => {
      const { body } = await s.call<DeliveryDetail>(
        'GET',
        `/api/v1/deliveries/${event.deliveries[0]!.id}`,
      );
      return body.status === 'DEAD' ? body : null;
    });

    // The integration profile (.env.test): base 20 ms, cap 200 ms, 4 attempts. The waits after
    // attempts 1, 2 and 3 are at most 20, 40 and 80 ms. Each retry also costs a few database
    // writes and a BullMQ hand-off, which the formula does not count, hence the per-retry
    // allowance. With the default profile the same formula gives the 3 h 6 min of NFR3.
    const ceilingsMs = 20 + 40 + 80;
    const attemptTimeMs = dead.attempts.reduce((sum, a) => sum + a.durationMs, 0);
    const overheadPerRetryMs = 150;
    const first = new Date(dead.attempts[0]!.startedAt).getTime();
    const last = dead.attempts.at(-1)!;
    const elapsed = new Date(last.startedAt).getTime() + last.durationMs - first;

    expect(dead.attempts).toHaveLength(4);
    expect(elapsed).toBeLessThan(ceilingsMs + attemptTimeMs + 3 * overheadPerRetryMs);
  });
});

describe('NFR4 Redis is unreachable during ingestion', () => {
  it('NFR4 webhooks sent while Redis is down are all accepted, then delivered once it is back', async () => {
    // The api and the worker reach Redis through a proxy that the test can cut. Stopping the
    // Redis container instead would break every other test that is using it.
    const redisUrl = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379/2');
    proxy = await startTcpProxy({
      host: redisUrl.hostname,
      port: Number(redisUrl.port || 6379),
    });
    // The same URL with only the address changed, so a password, the index and options survive.
    const proxiedUrl = new URL(redisUrl);
    proxiedUrl.hostname = '127.0.0.1';
    proxiedUrl.port = String(proxy.port);
    const sweeper = { SWEEPER_INTERVAL_MS: 1000, SWEEPER_STUCK_AFTER_MS: 2000 };
    const overrides = {
      REDIS_URL: proxiedUrl.toString(),
      SWEEPER_INTERVAL_MS: String(sweeper.SWEEPER_INTERVAL_MS),
      SWEEPER_STUCK_AFTER_MS: String(sweeper.SWEEPER_STUCK_AFTER_MS),
    };
    system = await startSystem(overrides);
    workers.push(await startWorkerProcess(system.workerEnv));
    const route = await createRoute(system, 'nfr4');

    await proxy.cut();

    const eventIds: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const sent = await sendWebhook(system.baseUrl, route.source, BODY);
      expect(sent.status).toBe(202);
      eventIds.push(sent.body.id);
    }
    // Stored in Postgres, but no job exists for them.
    const stored = await system.t.prisma.event.findMany({ where: { id: { in: eventIds } } });
    expect(stored.map((e) => e.status)).toEqual(Array(10).fill('RECEIVED'));

    await proxy.restore();
    const restoredAt = Date.now();

    // The sweeper finds them once they are older than SWEEPER_STUCK_AFTER_MS, on its next tick.
    // The margin covers the clients' reconnect back-off (up to 2 s) and the deliveries.
    const s = system;
    await waitFor(
      async () => {
        const rows = await deliveriesOf(s);
        return rows.length === 10 && rows.every((d) => d.status === 'SUCCEEDED');
      },
      { timeoutMs: 30_000, intervalMs: 250, what: 'all 10 delivered' },
    );
    const tookMs = Date.now() - restoredAt;
    expect(tookMs).toBeLessThan(
      sweeper.SWEEPER_STUCK_AFTER_MS + sweeper.SWEEPER_INTERVAL_MS + 10_000,
    );

    const seen = new Set(system.receiver.requests('nfr4').map((r) => r.headers['webhook-id']));
    for (const id of eventIds) expect(seen.has(id)).toBe(true);
  });
});
