// Reads GET /api/v1/stream with fetch and a streaming reader. Pipeline position: the end of
// "stream", in the browser. Decision: docs/adr/0011-live-stream.md
import { STREAM_MESSAGE_TYPES } from '@hdl/shared';
import type { StreamMessage } from '@hdl/shared';
import { createParser } from 'eventsource-parser';
import { API_URL, ApiRequestError } from './api';

/**
 * The server pings every 15 s. Three missed pings mean the connection is dead even if the socket
 * has not noticed (a laptop that slept, a proxy that dropped it silently), so we reconnect.
 */
const SILENCE_LIMIT_MS = 45_000;

export interface StreamCallbacks {
  /** The response arrived with status 200: the stream is open. */
  onOpen(): void;
  onMessage(message: StreamMessage): void;
}

function isStreamMessage(value: unknown): value is StreamMessage {
  if (typeof value !== 'object' || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && (STREAM_MESSAGE_TYPES as readonly string[]).includes(type);
}

/**
 * Opens the stream and resolves when it ends (the server closed it, or it went silent). Rejects
 * with ApiRequestError on a non-200 answer, or with the abort error when `signal` aborts.
 */
export async function readStream(
  apiKey: string,
  signal: AbortSignal,
  callbacks: StreamCallbacks,
): Promise<void> {
  // LEARN: why fetch and not EventSource. The browser's EventSource cannot send headers, so it
  // cannot send `Authorization: Bearer <key>`; the key would have to go in the URL, where it ends
  // up in logs and history. fetch can send the header and hands us the body as a stream; we split
  // it into SSE messages with eventsource-parser. See docs/adr/0011-live-stream.md
  const silence = new AbortController();
  const response = await fetch(`${API_URL}/api/v1/stream`, {
    headers: { authorization: `Bearer ${apiKey}`, accept: 'text/event-stream' },
    signal: AbortSignal.any([signal, silence.signal]),
    cache: 'no-store',
  });
  if (!response.ok || response.body === null) {
    throw new ApiRequestError(
      response.status,
      'STREAM_ERROR',
      `Stream answered ${response.status}.`,
    );
  }
  callbacks.onOpen();

  const parser = createParser({
    onEvent(event) {
      try {
        const message: unknown = JSON.parse(event.data);
        if (isStreamMessage(message)) callbacks.onMessage(message);
      } catch {
        // A malformed message is skipped; the next refetch shows the truth anyway.
      }
    },
  });

  let timer = setTimeout(() => silence.abort(), SILENCE_LIMIT_MS);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      // Any bytes, a ping included, prove the connection is alive.
      clearTimeout(timer);
      timer = setTimeout(() => silence.abort(), SILENCE_LIMIT_MS);
      parser.feed(value);
    }
  } catch (error) {
    // Silence is an ordinary end: the caller reconnects. A real abort is passed on.
    if (silence.signal.aborted && !signal.aborted) return;
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}
