'use client';
// The dead-letter view: every DEAD delivery, newest first, optionally for one destination.
// Replay one, or replay every DEAD delivery of a destination that was not replayed yet.
// A replay is a new delivery; the DEAD row stays as it was (docs/adr/0007-dead-letter-and-replay.md).
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import type { BulkReplayResponse } from '@hdl/shared';
import { ReplayButton } from '@/components/delivery';
import { Button, ErrorNotice, inputClass, Loading, PageHeader } from '@/components/ui';
import { useApi } from '@/lib/auth';
import { formatTime, shortId } from '@/lib/format';
import { useDeliveriesList, useDestinations, useNames } from '@/lib/queries';

/** Bulk replay does 1000 per call; stop after this many calls and let the user press again. */
const MAX_BULK_CALLS = 10;

export default function DeadLetterPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const names = useNames();
  const destinations = useDestinations();
  const [destinationId, setDestinationId] = useState('');
  const dead = useDeliveriesList({ status: 'DEAD', destinationId: destinationId || undefined });
  const rows = dead.data?.pages.flatMap((page) => page.data) ?? [];

  const replayAll = useMutation({
    mutationFn: async (): Promise<BulkReplayResponse> => {
      // The endpoint replays up to 1000 per call and says whether more are left.
      let total = 0;
      for (let call = 0; call < MAX_BULK_CALLS; call++) {
        const result = await api.replayDead(destinationId);
        total += result.replayedCount;
        if (!result.hasMore) return { replayedCount: total, hasMore: false };
      }
      return { replayedCount: total, hasMore: true };
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['deliveries'] }),
  });

  return (
    <div>
      <PageHeader title="Dead letter">
        <div className="flex items-center gap-2">
          <select
            aria-label="Filter by destination"
            className={inputClass}
            value={destinationId}
            onChange={(event) => {
              setDestinationId(event.target.value);
              replayAll.reset();
            }}
          >
            <option value="">All destinations</option>
            {destinations.data?.data.map((destination) => (
              <option key={destination.id} value={destination.id}>
                {destination.name}
              </option>
            ))}
          </select>
          <Button
            variant="primary"
            className="whitespace-nowrap"
            disabled={destinationId === '' || replayAll.isPending}
            title={destinationId === '' ? 'Pick a destination first' : undefined}
            onClick={() => {
              if (
                window.confirm(`Replay every DEAD delivery to ${names.destination(destinationId)}?`)
              ) {
                replayAll.mutate();
              }
            }}
          >
            {replayAll.isPending ? 'Replaying…' : 'Replay all for this destination'}
          </Button>
        </div>
      </PageHeader>

      {replayAll.isSuccess && (
        <p className="mb-3 rounded border border-emerald-200 bg-emerald-50 p-2 text-sm text-emerald-800">
          {replayAll.data.replayedCount} replays created
          {replayAll.data.hasMore && '; more are left, press again'}. Deliveries that were already
          replayed are skipped.
        </p>
      )}
      <ErrorNotice error={replayAll.error} />
      <ErrorNotice error={dead.error} />

      {dead.isPending ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-500">No DEAD deliveries.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">Died</th>
                <th className="px-3 py-2">Delivery</th>
                <th className="px-3 py-2">Event</th>
                <th className="px-3 py-2">Destination</th>
                <th className="px-3 py-2">Reason</th>
                <th className="px-3 py-2">Last result</th>
                <th className="px-3 py-2">Attempts</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((delivery) => (
                <tr key={delivery.id} className="border-b border-slate-100 align-top">
                  <td className="px-3 py-2 whitespace-nowrap">
                    {formatTime(delivery.completedAt)}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {shortId(delivery.id)}
                    {delivery.trigger === 'REPLAY' && (
                      <span className="ml-1 text-violet-700">replay</span>
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">
                    <Link
                      href={`/events/${delivery.eventId}`}
                      className="text-sky-700 hover:underline"
                    >
                      {shortId(delivery.eventId)}
                    </Link>
                  </td>
                  <td className="px-3 py-2">{names.destination(delivery.destinationId)}</td>
                  <td className="px-3 py-2 font-mono text-xs">{delivery.deadReason}</td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {delivery.lastStatusCode ?? delivery.lastErrorCode ?? '—'}
                  </td>
                  <td className="px-3 py-2">
                    {delivery.attemptCount}/{delivery.maxAttempts}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <ReplayButton delivery={delivery} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dead.hasNextPage && (
        <div className="mt-3">
          <Button onClick={() => void dead.fetchNextPage()} disabled={dead.isFetchingNextPage}>
            Load more
          </Button>
        </div>
      )}
    </div>
  );
}
