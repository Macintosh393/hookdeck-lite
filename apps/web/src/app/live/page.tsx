'use client';
// The live activity view: every stream message as it arrives, newest first. It shows what the
// SSE connection delivers, nothing fetched. Messages from before the page opened are not here,
// because pub/sub keeps nothing (docs/adr/0011-live-stream.md).
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { StreamMessage } from '@hdl/shared';
import { PageHeader, StatusBadge } from '@/components/ui';
import { formatAgo, formatMs, shortId } from '@/lib/format';
import { useNames } from '@/lib/queries';
import { useStream } from '@/lib/stream';

function Describe({ message }: { message: StreamMessage }) {
  const names = useNames();
  const eventLink = (eventId: string) => (
    <Link href={`/events/${eventId}`} className="font-mono text-sky-700 hover:underline">
      {shortId(eventId)}
    </Link>
  );
  switch (message.type) {
    case 'event.received':
      return (
        <>
          Event {eventLink(message.data.eventId)} received from{' '}
          {names.source(message.data.sourceId)}
        </>
      );
    case 'event.fanned_out':
      return (
        <>
          Event {eventLink(message.data.eventId)} fanned out: {message.data.deliveryCount}{' '}
          deliveries, {message.data.filteredCount} filtered
        </>
      );
    case 'delivery.created':
      return (
        <>
          Delivery <span className="font-mono">{shortId(message.data.deliveryId)}</span> of{' '}
          {eventLink(message.data.eventId)} to {names.destination(message.data.destinationId)}{' '}
          created{message.data.trigger === 'REPLAY' && <> (replay)</>}
        </>
      );
    case 'delivery.attempted':
      return (
        <span className="inline-flex flex-wrap items-center gap-x-2">
          Attempt {message.data.attemptNumber} of{' '}
          <span className="font-mono">{shortId(message.data.deliveryId)}</span> (
          {eventLink(message.data.eventId)}) to {names.destination(message.data.destinationId)}:
          <span className="font-mono">{message.data.statusCode ?? message.data.errorCode}</span>
          in {formatMs(message.data.durationMs)}
          <StatusBadge status={message.data.status} />
        </span>
      );
  }
}

export default function LivePage() {
  const { status, recent } = useStream();
  // Re-render every few seconds so "3 s ago" keeps counting.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div>
      <PageHeader title="Live activity">
        <span className="text-sm text-slate-500">
          Stream {status === 'open' ? 'connected' : status}
        </span>
      </PageHeader>
      {recent.length === 0 ? (
        <p className="text-sm text-slate-500">
          Waiting for activity. Send a webhook with{' '}
          <code className="font-mono">pnpm send-webhook</code>.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {recent.map((message) => (
            <li key={message.seq} className="flex items-start gap-3 px-3 py-2 text-sm">
              <span className="w-28 shrink-0 font-mono text-xs text-slate-500">{message.type}</span>
              <span className="flex-1">
                <Describe message={message} />
              </span>
              <span className="shrink-0 text-xs text-slate-400">
                {formatAgo(message.receivedAt, now)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
