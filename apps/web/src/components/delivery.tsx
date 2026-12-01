'use client';
// One delivery with its attempts timeline, and the replay button. Used by the event detail page.
// Each attempt shows what was sent (headers) and what came back (status, headers, body), as text.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Delivery, DeliveryAttempt } from '@hdl/shared';
import { useApi } from '@/lib/auth';
import { formatMs, formatTime, prettyJson, shortId } from '@/lib/format';
import { useDelivery, useNames } from '@/lib/queries';
import { Button, CodeBlock, ErrorNotice, KeyValueTable, Loading, StatusBadge } from './ui';

/** Replays a DEAD or SUCCEEDED delivery: a new delivery with trigger REPLAY (docs/adr/0007). */
export function ReplayButton({ delivery }: { delivery: Delivery }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const replay = useMutation({
    mutationFn: () => api.replayDelivery(delivery.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['event', delivery.eventId] });
      void queryClient.invalidateQueries({ queryKey: ['deliveries'] });
    },
  });
  if (delivery.status !== 'DEAD' && delivery.status !== 'SUCCEEDED') return null;
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button
        variant={delivery.status === 'DEAD' ? 'primary' : 'secondary'}
        onClick={() => replay.mutate()}
        disabled={replay.isPending}
      >
        {replay.isPending ? 'Replaying…' : 'Replay'}
      </Button>
      {replay.isSuccess && (
        <span className="text-xs text-emerald-700">Replay {shortId(replay.data.id)} created</span>
      )}
      <ErrorNotice error={replay.error} />
    </span>
  );
}

function AttemptRow({ attempt }: { attempt: DeliveryAttempt }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="relative border-l-2 border-slate-200 pb-4 pl-4 last:pb-0">
      <span
        className={`absolute top-1.5 -left-[5px] h-2 w-2 rounded-full ${
          attempt.outcome === 'SUCCESS'
            ? 'bg-emerald-500'
            : attempt.outcome === 'RETRYABLE_FAILURE'
              ? 'bg-amber-500'
              : 'bg-red-500'
        }`}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">Attempt {attempt.attemptNumber}</span>
        <StatusBadge status={attempt.outcome} />
        <span className="font-mono">{attempt.statusCode ?? '—'}</span>
        {attempt.errorCode && <span className="font-mono text-red-700">{attempt.errorCode}</span>}
        <span className="text-slate-500">{formatTime(attempt.startedAt)}</span>
        <span className="text-slate-500">{formatMs(attempt.durationMs)}</span>
        {attempt.retryAfterMs !== null && (
          <span className="text-slate-500">Retry-After {formatMs(attempt.retryAfterMs)}</span>
        )}
        <button
          type="button"
          className="text-xs text-sky-700 hover:underline"
          onClick={() => setOpen(!open)}
        >
          {open ? 'Hide details' : 'Details'}
        </button>
      </div>
      {attempt.errorMessage && (
        <p className="mt-1 text-sm text-slate-600">{attempt.errorMessage}</p>
      )}
      {open && (
        <div className="mt-2 grid gap-3 md:grid-cols-2">
          <div>
            <h4 className="mb-1 text-xs font-semibold text-slate-500">
              Request headers{attempt.resolvedIp ? ` (sent to ${attempt.resolvedIp})` : ''}
            </h4>
            <KeyValueTable values={attempt.requestHeaders} />
          </div>
          <div>
            <h4 className="mb-1 text-xs font-semibold text-slate-500">Response headers</h4>
            <KeyValueTable values={attempt.responseHeaders} />
          </div>
          <div className="md:col-span-2">
            <h4 className="mb-1 text-xs font-semibold text-slate-500">
              Response body{attempt.responseBodyTruncated ? ' (truncated)' : ''}
            </h4>
            {attempt.responseBody === null ? (
              <p className="text-sm text-slate-500">No response.</p>
            ) : (
              <CodeBlock text={prettyJson(attempt.responseBody)} />
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export function DeliveryPanel({ delivery }: { delivery: Delivery }) {
  const detail = useDelivery(delivery.id);
  const names = useNames();
  // The detail carries the attempts. Until it has loaded, show the row the event came with.
  const current = detail.data ?? delivery;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono text-xs text-slate-500">{shortId(current.id)}</span>
            <span className="font-medium">→ {names.destination(current.destinationId)}</span>
            <StatusBadge status={current.status} />
            {current.trigger === 'REPLAY' && <StatusBadge status="REPLAY" />}
          </div>
          <p className="text-xs text-slate-500">
            {current.attemptCount} of {current.maxAttempts} attempts
            {current.nextAttemptAt && ` · next ${formatTime(current.nextAttemptAt)}`}
            {current.deadReason && ` · ${current.deadReason}`}
            {current.replayOfId && ` · replay of ${shortId(current.replayOfId)}`}
          </p>
        </div>
        <ReplayButton delivery={current} />
      </div>
      <ErrorNotice error={detail.error} />
      {detail.isPending ? (
        <Loading />
      ) : detail.data && detail.data.attempts.length > 0 ? (
        <ol>
          {detail.data.attempts.map((attempt) => (
            <AttemptRow key={attempt.id} attempt={attempt} />
          ))}
        </ol>
      ) : (
        <p className="text-sm text-slate-500">No attempt yet.</p>
      )}
    </div>
  );
}
