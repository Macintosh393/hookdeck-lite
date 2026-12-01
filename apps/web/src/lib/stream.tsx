'use client';
// Keeps one live stream open for the whole dashboard and turns its messages into fresh data:
// each message invalidates the TanStack Query caches it affects, so the visible lists refetch.
// Each time it opens everything is refetched, because pub/sub does not replay what was missed.
// Decision: docs/adr/0011-live-stream.md
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { StreamMessage } from '@hdl/shared';
import { ApiRequestError } from './api';
import { useAuth } from './auth';
import { readStream } from './sse-client';

export type StreamStatus = 'connecting' | 'open' | 'reconnecting';

/** How many messages the live activity view keeps. */
const RECENT_LIMIT = 200;
/** Messages arriving within this window cause one refetch, not one per message. */
const INVALIDATE_BATCH_MS = 150;

interface StreamState {
  status: StreamStatus;
  /** Newest first. */
  recent: Array<StreamMessage & { receivedAt: number; seq: number }>;
}

const StreamContext = createContext<StreamState>({ status: 'connecting', recent: [] });

/** Reconnect delay: 1 s, 2 s, 4 s ... capped at 15 s, with jitter so tabs do not reconnect in step. */
function reconnectDelay(failures: number): number {
  const ceiling = Math.min(15_000, 1000 * 2 ** failures);
  return ceiling / 2 + Math.random() * (ceiling / 2);
}

/** The query keys a message makes stale. Keys are defined where the queries are (lib/queries.ts). */
function staleKeys(message: StreamMessage): string[][] {
  switch (message.type) {
    case 'event.received':
      return [['events'], ['metrics']];
    case 'event.fanned_out':
      return [['events'], ['event', message.data.eventId]];
    case 'delivery.created':
    case 'delivery.attempted':
      return [
        ['events'],
        ['event', message.data.eventId],
        ['deliveries'],
        ['delivery', message.data.deliveryId],
        ['metrics'],
      ];
  }
}

export function StreamProvider({ children }: { children: ReactNode }) {
  const { apiKey, signOut } = useAuth();
  const queryClient = useQueryClient();
  const [state, setState] = useState<StreamState>({ status: 'connecting', recent: [] });
  const pending = useRef(new Map<string, string[]>());
  const sequence = useRef(0);

  useEffect(() => {
    if (apiKey === null) return;
    const abort = new AbortController();
    let batchTimer: ReturnType<typeof setTimeout> | undefined;

    const flush = () => {
      batchTimer = undefined;
      const keys = [...pending.current.values()];
      pending.current.clear();
      for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
    };

    const onMessage = (message: StreamMessage) => {
      setState((previous) => ({
        ...previous,
        recent: [
          // seq: a stable React key for the live view.
          { ...message, receivedAt: Date.now(), seq: (sequence.current += 1) },
          ...previous.recent,
        ].slice(0, RECENT_LIMIT),
      }));
      for (const key of staleKeys(message)) pending.current.set(JSON.stringify(key), key);
      batchTimer ??= setTimeout(flush, INVALIDATE_BATCH_MS);
    };

    void (async () => {
      let failures = 0;
      while (!abort.signal.aborted) {
        try {
          await readStream(apiKey, abort.signal, {
            onOpen: () => {
              failures = 0;
              setState((previous) => ({ ...previous, status: 'open' }));
              // Messages sent before the stream was open are lost, on a reconnect and on the
              // first open alike (the page's first fetch can beat the subscription): refetch
              // whatever is on screen.
              void queryClient.invalidateQueries();
            },
            onMessage,
          });
        } catch (error) {
          if (abort.signal.aborted) return;
          // A revoked key will never work again; back to the key screen.
          if (error instanceof ApiRequestError && error.status === 401) {
            signOut();
            return;
          }
        }
        if (abort.signal.aborted) return;
        setState((previous) => ({ ...previous, status: 'reconnecting' }));
        await new Promise((resolve) => setTimeout(resolve, reconnectDelay(failures)));
        failures += 1;
      }
    })();

    return () => {
      abort.abort();
      if (batchTimer !== undefined) clearTimeout(batchTimer);
    };
  }, [apiKey, queryClient, signOut]);

  return <StreamContext.Provider value={state}>{children}</StreamContext.Provider>;
}

export function useStream(): StreamState {
  return useContext(StreamContext);
}
