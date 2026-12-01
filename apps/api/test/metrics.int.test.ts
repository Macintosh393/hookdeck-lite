// Integration tests for the metrics queries against the real Postgres: known rows in, exact
// counts, success rate, percentiles and buckets out (docs/TESTING.md#integration,
// docs/DATA-MODEL.md#dashboard-metrics-queries). The service is called with a fixed "now" so
// the windows and buckets are exact; one test goes through HTTP for the contract.
import type { ErrorResponse, MetricsSummary, MetricsTimeseries } from '@hdl/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MetricsService } from '../src/metrics/metrics.service.js';
import { createTenant, createTestApp } from './helpers.js';
import type { TestApiKey, TestApp, TestTenant } from './helpers.js';

const MINUTE = 60_000;

describe('metrics', () => {
  let t: TestApp;
  let tenant: TestTenant;
  let other: TestTenant;
  let key: TestApiKey;
  let metrics: MetricsService;
  // Whole seconds, so window and bucket boundaries are round numbers.
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const hourStart = ago(60 * MINUTE); // `from` of the 1h window

  beforeAll(async () => {
    t = await createTestApp();
    metrics = t.app.get(MetricsService);
    tenant = await createTenant(t.prisma, t.env);
    other = await createTenant(t.prisma, t.env);
    key = await tenant.addApiKey();
    const source = await tenant.addSource();
    const destination = await tenant.addDestination(source);

    // Three events in the last hour, one two days ago (inside 7d only).
    const received = ago(10 * MINUTE);
    const events = await Promise.all(
      [0, 1, 2].map(() => tenant.createEvent(source, { receivedAt: received })),
    );
    const oldEvent = await tenant.createEvent(source, { receivedAt: ago(2 * 24 * 60 * MINUTE) });
    const [e1, e2, e3] = events as [(typeof events)[0], (typeof events)[0], (typeof events)[0]];

    // Completed in the last hour: 3 SUCCEEDED from fan-out, 1 SUCCEEDED replay, 1 DEAD.
    // End-to-end latencies of the fan-out ones: 1 s, 2 s, 3 s after receipt.
    const at = (base: Date, ms: number) => new Date(base.getTime() + ms);
    const succeeded = await Promise.all(
      [e1, e2, e3].map((event, index) =>
        tenant.createDelivery(event, destination, {
          status: 'SUCCEEDED',
          completedAt: at(received, (index + 1) * 1000),
        }),
      ),
    );
    await tenant.createDelivery(e1, destination, {
      status: 'SUCCEEDED',
      trigger: 'REPLAY',
      replayOfId: succeeded[0]?.id ?? null,
      // Far later than receipt: would dominate p95 if replays were not left out.
      completedAt: at(received, 9 * MINUTE),
    });
    await tenant.createDelivery(e2, destination, {
      status: 'DEAD',
      deadReason: 'RETRIES_EXHAUSTED',
      completedAt: at(hourStart, 5 * MINUTE + 10_000),
    });
    // Open work: 1 PENDING, 2 RETRYING (counted whatever their age).
    await tenant.createDelivery(e3, destination, { status: 'PENDING' });
    await tenant.createDelivery(e3, destination, { status: 'RETRYING' });
    await tenant.createDelivery(oldEvent, destination, { status: 'RETRYING' });
    // Completed two days ago: outside the 1h and 24h windows.
    await tenant.createDelivery(oldEvent, destination, {
      status: 'DEAD',
      deadReason: 'PERMANENT_FAILURE',
      completedAt: ago(2 * 24 * 60 * MINUTE),
    });

    // Successful attempts in the window: 10, 20, 30, 40 ms. A failed one and an old one must
    // not count.
    const [d1] = succeeded;
    if (!d1) throw new Error('setup');
    for (const [attemptNumber, durationMs] of [
      [1, 10],
      [2, 20],
      [3, 30],
      [4, 40],
    ] as const) {
      await tenant.addAttempt(d1, attemptNumber, {
        outcome: 'SUCCESS',
        statusCode: 200,
        errorCode: null,
        durationMs,
        startedAt: ago(5 * MINUTE),
      });
    }
    await tenant.addAttempt(d1, 5, {
      outcome: 'RETRYABLE_FAILURE',
      durationMs: 1000,
      startedAt: ago(5 * MINUTE),
    });
    await tenant.addAttempt(d1, 6, {
      outcome: 'SUCCESS',
      durationMs: 5000,
      startedAt: ago(2 * 24 * 60 * MINUTE),
    });

    // Another tenant's busy hour must not show up anywhere.
    const otherSource = await other.addSource();
    const otherDestination = await other.addDestination(otherSource);
    const otherEvent = await other.createEvent(otherSource, { receivedAt: ago(MINUTE) });
    await other.createDelivery(otherEvent, otherDestination, {
      status: 'DEAD',
      completedAt: ago(MINUTE),
    });
    await other.createDelivery(otherEvent, otherDestination, { status: 'PENDING' });
  });

  afterAll(async () => {
    await tenant.remove();
    await other.remove();
    await t.close();
  });

  it('summary over 1h: exact counts, success rate and percentiles', async () => {
    const summary = await metrics.summary(tenant.id, '1h', now);

    expect(summary).toEqual({
      window: { from: hourStart.toISOString(), to: now.toISOString() },
      eventsReceived: 3,
      deliveries: { succeeded: 4, dead: 1, pending: 1, retrying: 2 },
      // 4 / (4 + 1)
      successRate: 0.8,
      // percentile_cont over 10, 20, 30, 40: p50 halfway between 20 and 30; p95 at position
      // 0.95 * 3 = 2.85, so 30 + 0.85 * 10.
      attemptLatencyMs: { p50: 25, p95: 38.5 },
      // Fan-out deliveries only: 1000, 2000, 3000 ms. p95 at 0.95 * 2 = 1.9 -> 2000 + 0.9 * 1000.
      endToEndLatencyMs: { p50: 2000, p95: 2900 },
    });
  });

  it('summary over 7d also counts what happened two days ago', async () => {
    const summary = await metrics.summary(tenant.id, '7d', now);
    expect(summary.eventsReceived).toBe(4);
    expect(summary.deliveries).toEqual({ succeeded: 4, dead: 2, pending: 1, retrying: 2 });
    expect(summary.successRate).toBe(0.6667);
  });

  it('an empty window gives zero counts and null rates instead of failing', async () => {
    const empty = await createTenant(t.prisma, t.env);
    try {
      const summary = await metrics.summary(empty.id, '24h', now);
      expect(summary).toMatchObject({
        eventsReceived: 0,
        deliveries: { succeeded: 0, dead: 0, pending: 0, retrying: 0 },
        successRate: null,
        attemptLatencyMs: { p50: null, p95: null },
        endToEndLatencyMs: { p50: null, p95: null },
      });
      expect((await metrics.timeseries(empty.id, '24h', now)).points).toEqual([]);
    } finally {
      await empty.remove();
    }
  });

  it('timeseries over 1h: one-minute buckets aligned to the window start, only buckets with data', async () => {
    const series = await metrics.timeseries(tenant.id, '1h', now);
    const bucket = (minutesAfterStart: number) =>
      new Date(hourStart.getTime() + minutesAfterStart * MINUTE).toISOString();

    expect(series.bucketSeconds).toBe(60);
    expect(series.window).toEqual({ from: hourStart.toISOString(), to: now.toISOString() });
    expect(series.points).toEqual([
      { bucket: bucket(5), succeeded: 0, dead: 1 }, // the DEAD one, 5 min 10 s after the start
      { bucket: bucket(50), succeeded: 3, dead: 0 }, // received 10 min ago + 1 to 3 s
      { bucket: bucket(59), succeeded: 1, dead: 0 }, // the replay, 9 min after receipt
    ]);
  });

  it('timeseries bucket width follows the window: 30 min for 24h, 6 h for 7d', async () => {
    expect((await metrics.timeseries(tenant.id, '24h', now)).bucketSeconds).toBe(1800);
    const week = await metrics.timeseries(tenant.id, '7d', now);
    expect(week.bucketSeconds).toBe(21_600);
    const total = week.points.reduce((sum, point) => sum + point.succeeded + point.dead, 0);
    expect(total).toBe(6);
  });

  it('GET /api/v1/metrics/summary and /timeseries default to 24h and validate the window', async () => {
    const summary = await t.app.inject({
      method: 'GET',
      url: '/api/v1/metrics/summary',
      headers: key.headers,
    });
    expect(summary.statusCode).toBe(200);
    const body = summary.json<MetricsSummary>();
    expect(Date.parse(body.window.to) - Date.parse(body.window.from)).toBe(24 * 60 * MINUTE);
    expect(body.deliveries).toEqual({ succeeded: 4, dead: 1, pending: 1, retrying: 2 });

    const series = await t.app.inject({
      method: 'GET',
      url: '/api/v1/metrics/timeseries?window=1h',
      headers: key.headers,
    });
    expect(series.statusCode).toBe(200);
    expect(series.json<MetricsTimeseries>().bucketSeconds).toBe(60);

    const invalid = await t.app.inject({
      method: 'GET',
      url: '/api/v1/metrics/summary?window=2d',
      headers: key.headers,
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json<ErrorResponse>().error.details?.[0]?.path).toBe('window');
  });
});
