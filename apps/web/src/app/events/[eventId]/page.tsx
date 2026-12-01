'use client';
// One event: the request as it was stored (headers, query, body as text) and every delivery
// with its attempts timeline. New attempts appear live (the stream invalidates this event).
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { DeliveryPanel } from '@/components/delivery';
import { Card, CodeBlock, ErrorNotice, KeyValueTable, Loading, StatusBadge } from '@/components/ui';
import { formatBytes, formatTime, prettyJson } from '@/lib/format';
import { useEvent, useNames } from '@/lib/queries';

export default function EventDetailPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const event = useEvent(eventId);
  const names = useNames();
  const [raw, setRaw] = useState(false);

  if (event.isPending) return <Loading />;
  if (event.error) return <ErrorNotice error={event.error} />;
  const data = event.data;

  return (
    <div className="space-y-4">
      <div>
        <Link href="/events" className="text-sm text-sky-700 hover:underline">
          ← Events
        </Link>
        <h1 className="mt-1 flex flex-wrap items-center gap-3 text-xl font-semibold">
          <span className="font-mono text-base">{data.id}</span>
          <StatusBadge status={data.status} />
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          {names.source(data.sourceId)} · received {formatTime(data.receivedAt)} ·{' '}
          {formatBytes(data.bodyBytes)} · {data.deliveryCount} deliveries, {data.filteredCount}{' '}
          filtered out
          {data.externalEventId && ` · external id ${data.externalEventId}`}
        </p>
        {data.failureReason && (
          <p className="mt-1 text-sm text-red-700">Fan-out failed: {data.failureReason}</p>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Headers">
          <KeyValueTable values={data.headers} />
        </Card>
        <Card title="Query">
          <KeyValueTable values={data.query} />
        </Card>
      </div>

      <Card
        title="Body"
        actions={
          <button
            type="button"
            className="text-xs text-sky-700 hover:underline"
            onClick={() => setRaw(!raw)}
          >
            {raw ? 'Formatted' : 'Exactly as received'}
          </button>
        }
      >
        <CodeBlock text={raw ? data.body : prettyJson(data.body)} />
      </Card>

      <div>
        <h2 className="mb-2 text-sm font-semibold text-slate-800">Deliveries</h2>
        {data.deliveries.length === 0 ? (
          <p className="text-sm text-slate-500">
            {data.status === 'RECEIVED'
              ? 'Not fanned out yet.'
              : 'No connection matched this event.'}
          </p>
        ) : (
          <div className="space-y-3">
            {data.deliveries.map((delivery) => (
              <DeliveryPanel key={delivery.id} delivery={delivery} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
