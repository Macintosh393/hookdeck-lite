'use client';
// The metrics page: totals, success rate and latency percentiles for a window, and completed
// deliveries over time. The numbers come from the SQL in docs/DATA-MODEL.md#dashboard-metrics-queries;
// the page only draws them. The chart is plain SVG: a bar per bucket, no chart library.
import { useState } from 'react';
import { METRICS_WINDOWS } from '@hdl/shared';
import type { MetricsTimeseries, MetricsWindow } from '@hdl/shared';
import { Card, ErrorNotice, inputClass, Loading, PageHeader } from '@/components/ui';
import { formatMs } from '@/lib/format';
import { useMetrics } from '@/lib/queries';

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** Every bucket of the window, with zeros where the api returned no point. */
function allBuckets(series: MetricsTimeseries) {
  const byStart = new Map(series.points.map((point) => [Date.parse(point.bucket), point]));
  const step = series.bucketSeconds * 1000;
  const from = Date.parse(series.window.from);
  const to = Date.parse(series.window.to);
  const buckets: Array<{ start: number; succeeded: number; dead: number }> = [];
  for (let start = from; start < to; start += step) {
    const point = byStart.get(start);
    buckets.push({ start, succeeded: point?.succeeded ?? 0, dead: point?.dead ?? 0 });
  }
  return buckets;
}

function DeliveriesChart({ series }: { series: MetricsTimeseries }) {
  const buckets = allBuckets(series);
  const max = Math.max(1, ...buckets.map((bucket) => bucket.succeeded + bucket.dead));
  const width = 720;
  const height = 180;
  const barWidth = width / buckets.length;
  const y = (count: number) => (count / max) * (height - 10);
  const label = (ms: number) =>
    new Date(ms).toLocaleString(undefined, {
      day: series.bucketSeconds >= 3600 ? 'numeric' : undefined,
      month: series.bucketSeconds >= 3600 ? 'short' : undefined,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });

  return (
    <div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-48 w-full"
        role="img"
        aria-label="Completed deliveries per time bucket"
        preserveAspectRatio="none"
      >
        <line x1={0} y1={height} x2={width} y2={height} stroke="#cbd5e1" />
        {buckets.map((bucket, index) => {
          const x = index * barWidth + barWidth * 0.1;
          const w = Math.max(1, barWidth * 0.8);
          const succeeded = y(bucket.succeeded);
          const dead = y(bucket.dead);
          return (
            <g key={bucket.start}>
              <title>
                {`${label(bucket.start)}: ${bucket.succeeded} succeeded, ${bucket.dead} dead`}
              </title>
              <rect x={x} y={height - succeeded} width={w} height={succeeded} fill="#10b981" />
              <rect x={x} y={height - succeeded - dead} width={w} height={dead} fill="#ef4444" />
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex justify-between text-xs text-slate-500">
        <span>{label(Date.parse(series.window.from))}</span>
        <span className="flex gap-3">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 bg-emerald-500" /> succeeded
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 bg-red-500" /> dead
          </span>
          <span>max {max} per bucket</span>
        </span>
        <span>{label(Date.parse(series.window.to))}</span>
      </div>
    </div>
  );
}

export default function MetricsPage() {
  const [timeWindow, setTimeWindow] = useState<MetricsWindow>('1h');
  const { summary, timeseries } = useMetrics(timeWindow);
  const data = summary.data;

  return (
    <div className="space-y-4">
      <PageHeader title="Metrics">
        <select
          aria-label="Time window"
          className={inputClass.replace('w-full', 'w-40')}
          value={timeWindow}
          onChange={(event) => setTimeWindow(event.target.value as MetricsWindow)}
        >
          {METRICS_WINDOWS.map((value) => (
            <option key={value} value={value}>
              Last {value}
            </option>
          ))}
        </select>
      </PageHeader>

      <ErrorNotice error={summary.error ?? timeseries.error} />
      {summary.isPending || !data ? (
        <Loading />
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="Events received" value={String(data.eventsReceived)} />
          <Tile
            label="Success rate"
            value={data.successRate === null ? '—' : `${(data.successRate * 100).toFixed(1)} %`}
            hint={`${data.deliveries.succeeded} succeeded, ${data.deliveries.dead} dead`}
          />
          <Tile
            label="Attempt latency p50 / p95"
            value={`${formatMs(data.attemptLatencyMs.p50)} / ${formatMs(data.attemptLatencyMs.p95)}`}
            hint="HTTP round trip of successful attempts"
          />
          <Tile
            label="End-to-end p50 / p95"
            value={`${formatMs(data.endToEndLatencyMs.p50)} / ${formatMs(data.endToEndLatencyMs.p95)}`}
            hint="Receipt to successful delivery, retries included"
          />
          <Tile label="Pending now" value={String(data.deliveries.pending)} />
          <Tile label="Retrying now" value={String(data.deliveries.retrying)} />
        </div>
      )}

      <Card title="Completed deliveries">
        {timeseries.isPending || !timeseries.data ? (
          <Loading />
        ) : (
          <DeliveriesChart series={timeseries.data} />
        )}
      </Card>
    </div>
  );
}
