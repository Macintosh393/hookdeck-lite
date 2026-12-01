'use client';
// The events list: newest first, filtered by source and status, "load more" with the cursor.
// New events appear without a reload: the live stream invalidates ['events'] and the list
// refetches (lib/stream.tsx). Rows that were not there when the page opened are highlighted.
import Link from 'next/link';
import { useRef, useState } from 'react';
import { EVENT_STATUSES } from '@hdl/shared';
import type { EventStatus } from '@hdl/shared';
import { Button, ErrorNotice, inputClass, Loading, PageHeader, StatusBadge } from '@/components/ui';
import { formatBytes, formatTime, shortId } from '@/lib/format';
import { useEventsList, useNames, useSources } from '@/lib/queries';

export default function EventsPage() {
  const [sourceId, setSourceId] = useState('');
  const [status, setStatus] = useState<EventStatus | ''>('');
  const sources = useSources();
  const names = useNames();
  const events = useEventsList({
    sourceId: sourceId || undefined,
    status: status || undefined,
  });

  // The newest id on screen when this filter's list first loaded. Ids are UUID v7, so a greater
  // id is a newer event: one that arrived live. Older rows from "Load more" are not highlighted.
  const filterKey = `${sourceId}|${status}`;
  const firstLoad = useRef<{ filterKey: string; newestId: string } | null>(null);
  const rows = events.data?.pages.flatMap((page) => page.data) ?? [];
  if (events.data && firstLoad.current?.filterKey !== filterKey) {
    firstLoad.current = { filterKey, newestId: rows[0]?.id ?? '' };
  }
  const arrivedLive = (id: string) => firstLoad.current !== null && id > firstLoad.current.newestId;

  return (
    <div>
      <PageHeader title="Events">
        <div className="flex gap-2">
          <select
            aria-label="Filter by source"
            className={inputClass}
            value={sourceId}
            onChange={(event) => setSourceId(event.target.value)}
          >
            <option value="">All sources</option>
            {sources.data?.data.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by status"
            className={inputClass}
            value={status}
            onChange={(event) => setStatus(event.target.value as EventStatus | '')}
          >
            <option value="">All statuses</option>
            {EVENT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
      </PageHeader>

      <ErrorNotice error={events.error} />
      {events.isPending ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-500">
          No events yet. Send one with <code className="font-mono">pnpm send-webhook</code>.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">Received</th>
                <th className="px-3 py-2">Event</th>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Deliveries</th>
                <th className="px-3 py-2">Filtered</th>
                <th className="px-3 py-2">Size</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((event) => (
                <tr
                  key={event.id}
                  className={`border-b border-slate-100 hover:bg-slate-50 ${arrivedLive(event.id) ? 'bg-sky-50' : ''}`}
                >
                  <td className="px-3 py-2 whitespace-nowrap">{formatTime(event.receivedAt)}</td>
                  <td className="px-3 py-2 font-mono text-xs">
                    <Link href={`/events/${event.id}`} className="text-sky-700 hover:underline">
                      {shortId(event.id)}
                    </Link>
                    {event.externalEventId && (
                      <span className="ml-2 text-slate-400">{event.externalEventId}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">{names.source(event.sourceId)}</td>
                  <td className="px-3 py-2">
                    <StatusBadge status={event.status} />
                  </td>
                  <td className="px-3 py-2">{event.deliveryCount}</td>
                  <td className="px-3 py-2">{event.filteredCount}</td>
                  <td className="px-3 py-2 text-slate-500">{formatBytes(event.bodyBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {events.hasNextPage && (
        <div className="mt-3">
          <Button onClick={() => void events.fetchNextPage()} disabled={events.isFetchingNextPage}>
            {events.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </div>
  );
}
