// The dashboard's numbers: totals, success rate, latency percentiles, and completed deliveries
// over time, for a window ending now. The SQL is the one in docs/DATA-MODEL.md#dashboard-metrics-queries.
// $queryRaw with a tagged template sends every ${value} as a bound parameter, never as SQL text,
// so none of these can be injected into. Every query carries the caller's tenantId (AC12.2).
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@hdl/database';
import type { MetricsSummary, MetricsTimeseries, MetricsWindow } from '@hdl/shared';
import { PRISMA } from '../tokens.js';

/** Window length and chart bucket width, in seconds (openapi.yaml, getMetricsTimeseries). */
export const WINDOW_SIZES: Record<MetricsWindow, { seconds: number; bucketSeconds: number }> = {
  '1h': { seconds: 3600, bucketSeconds: 60 },
  '24h': { seconds: 86_400, bucketSeconds: 1800 },
  '7d': { seconds: 604_800, bucketSeconds: 21_600 },
};

interface TimeWindow {
  from: Date;
  to: Date;
}

export function windowEndingAt(window: MetricsWindow, now: Date): TimeWindow {
  return { from: new Date(now.getTime() - WINDOW_SIZES[window].seconds * 1000), to: now };
}

@Injectable()
export class MetricsService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async summary(
    tenantId: string,
    window: MetricsWindow,
    now: Date = new Date(),
  ): Promise<MetricsSummary> {
    const { from, to } = windowEndingAt(window, now);

    // The five queries are independent, so they run at the same time on the pool.
    const [completed, open, events, attempts, endToEnd] = await Promise.all([
      // Deliveries that finished in the window. Only SUCCEEDED and DEAD set completedAt.
      // `::int` and `::float8` turn Postgres bigint and numeric into plain JS numbers.
      this.prisma.$queryRaw<Array<{ succeeded: number; dead: number; successRate: number | null }>>`
        SELECT
          (count(*) FILTER (WHERE "status" = 'SUCCEEDED'))::int AS "succeeded",
          (count(*) FILTER (WHERE "status" = 'DEAD'))::int      AS "dead",
          round(
            count(*) FILTER (WHERE "status" = 'SUCCEEDED')::numeric / nullif(count(*), 0), 4
          )::float8                                             AS "successRate"
        FROM "Delivery"
        WHERE "tenantId" = ${tenantId}::uuid
          AND "completedAt" >= ${from} AND "completedAt" < ${to}`,
      // Open work is a count right now, not a windowed one.
      this.prisma.$queryRaw<Array<{ status: 'PENDING' | 'RETRYING'; count: number }>>`
        SELECT "status", count(*)::int AS "count"
        FROM "Delivery"
        WHERE "tenantId" = ${tenantId}::uuid AND "status" IN ('PENDING', 'RETRYING')
        GROUP BY "status"`,
      this.prisma.$queryRaw<Array<{ eventsReceived: number }>>`
        SELECT count(*)::int AS "eventsReceived"
        FROM "Event"
        WHERE "tenantId" = ${tenantId}::uuid
          AND "receivedAt" >= ${from} AND "receivedAt" < ${to}`,
      // LEARN: percentile_cont is an "ordered-set aggregate": it sorts the group by the
      // WITHIN GROUP expression and interpolates the value at the fraction. p95 = 95 % of
      // successful attempts were at least this fast. See docs/DATA-MODEL.md#attempt-latency-percentiles
      this.prisma.$queryRaw<Array<{ p50: number | null; p95: number | null }>>`
        SELECT
          percentile_cont(0.5)  WITHIN GROUP (ORDER BY "durationMs") AS "p50",
          percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs") AS "p95"
        FROM "DeliveryAttempt"
        WHERE "tenantId" = ${tenantId}::uuid
          AND "startedAt" >= ${from} AND "startedAt" < ${to}
          AND "outcome" = 'SUCCESS'`,
      // Receipt to successful delivery: queueing and retries included. Replays are left out,
      // because their "receipt" can be days before someone pressed the button.
      this.prisma.$queryRaw<Array<{ p50: number | null; p95: number | null }>>`
        SELECT
          percentile_cont(0.5)  WITHIN GROUP (
            ORDER BY extract(epoch FROM d."completedAt" - e."receivedAt") * 1000) AS "p50",
          percentile_cont(0.95) WITHIN GROUP (
            ORDER BY extract(epoch FROM d."completedAt" - e."receivedAt") * 1000) AS "p95"
        FROM "Delivery" d
        JOIN "Event" e ON e."id" = d."eventId"
        WHERE d."tenantId" = ${tenantId}::uuid
          AND d."status" = 'SUCCEEDED'
          AND d."trigger" = 'EVENT'
          AND d."completedAt" >= ${from} AND d."completedAt" < ${to}`,
    ]);

    const countOf = (status: 'PENDING' | 'RETRYING'): number =>
      open.find((row) => row.status === status)?.count ?? 0;

    return {
      window: { from: from.toISOString(), to: to.toISOString() },
      eventsReceived: events[0]?.eventsReceived ?? 0,
      deliveries: {
        succeeded: completed[0]?.succeeded ?? 0,
        dead: completed[0]?.dead ?? 0,
        pending: countOf('PENDING'),
        retrying: countOf('RETRYING'),
      },
      successRate: completed[0]?.successRate ?? null,
      // percentile_cont gives null for an empty group, which the API passes on.
      attemptLatencyMs: {
        p50: attempts[0]?.p50 ?? null,
        p95: attempts[0]?.p95 ?? null,
      },
      endToEndLatencyMs: {
        p50: endToEnd[0]?.p50 ?? null,
        p95: endToEnd[0]?.p95 ?? null,
      },
    };
  }

  async timeseries(
    tenantId: string,
    window: MetricsWindow,
    now: Date = new Date(),
  ): Promise<MetricsTimeseries> {
    const { from, to } = windowEndingAt(window, now);
    const { bucketSeconds } = WINDOW_SIZES[window];

    // date_bin(width, ts, origin) puts each row in the bucket that starts at origin + n * width.
    // The origin is the window's start, so buckets line up with it. Postgres 14 or later.
    const rows = await this.prisma.$queryRaw<
      Array<{ bucket: Date; succeeded: number; dead: number }>
    >`
      SELECT
        date_bin(${`${bucketSeconds} seconds`}::interval, "completedAt", ${from}) AS "bucket",
        (count(*) FILTER (WHERE "status" = 'SUCCEEDED'))::int                    AS "succeeded",
        (count(*) FILTER (WHERE "status" = 'DEAD'))::int                         AS "dead"
      FROM "Delivery"
      WHERE "tenantId" = ${tenantId}::uuid
        AND "completedAt" >= ${from} AND "completedAt" < ${to}
      GROUP BY 1
      ORDER BY 1`;

    return {
      window: { from: from.toISOString(), to: to.toISOString() },
      bucketSeconds,
      points: rows.map((row) => ({
        bucket: row.bucket.toISOString(),
        succeeded: row.succeeded,
        dead: row.dead,
      })),
    };
  }
}
