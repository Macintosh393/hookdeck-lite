// Integration tests for GET /api/v1/stream, the live stream over Server-Sent Events, against the
// real Redis: SEC-AUTH-04 and SEC-AUTH-05 over HTTP, the keep-alive, one shared subscription
// per tenant, and NFR5 (an ingested event reaches the stream within 2 s).
// The api listens on a real port here, because inject() waits for the response to end and a
// stream never ends. Decision: docs/adr/0011-live-stream.md
import { publishStreamMessage, streamChannel } from '@hdl/core';
import type { Logger, Redis } from '@hdl/core';
import type { ErrorResponse, StreamMessage } from '@hdl/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StreamHub } from '../src/stream/stream-hub.js';
import { LOGGER, REDIS } from '../src/tokens.js';
import { closedPort, createTenant, createTestApp, eventually, signedRequest } from './helpers.js';
import type { TestApiKey, TestApp, TestSource, TestTenant } from './helpers.js';

const KEEPALIVE_MS = 200;

/** One SSE block: its `event:` and `data:` lines, or a comment. */
interface SseBlock {
  event?: string;
  data?: string;
  comment?: string;
}

/** A stream opened with fetch, the way the dashboard reads it, and everything it has received. */
interface OpenStream {
  response: Response;
  blocks: SseBlock[];
  messages(): StreamMessage[];
  close(): void;
}

function parseBlock(text: string): SseBlock {
  const block: SseBlock = {};
  for (const line of text.split('\n')) {
    if (line.startsWith(':')) block.comment = line.slice(1).trim();
    else if (line.startsWith('event: ')) block.event = line.slice('event: '.length);
    else if (line.startsWith('data: ')) block.data = line.slice('data: '.length);
  }
  return block;
}

describe('GET /api/v1/stream', () => {
  let t: TestApp;
  let baseUrl: string;
  let redis: Redis;
  let hub: StreamHub;
  let tenantA: TestTenant;
  let tenantB: TestTenant;
  let keyA: TestApiKey;
  let keyB: TestApiKey;
  let sourceA: TestSource;
  const open: OpenStream[] = [];

  beforeAll(async () => {
    t = await createTestApp({}, { streamKeepAliveMs: KEEPALIVE_MS });
    await t.app.listen(0, '127.0.0.1');
    baseUrl = await t.app.getUrl();
    redis = t.app.get<Redis>(REDIS);
    hub = t.app.get(StreamHub);
    tenantA = await createTenant(t.prisma, t.env);
    tenantB = await createTenant(t.prisma, t.env);
    keyA = await tenantA.addApiKey();
    keyB = await tenantB.addApiKey();
    sourceA = await tenantA.addSource();
  });

  afterAll(async () => {
    for (const stream of open) stream.close();
    await tenantA.remove();
    await tenantB.remove();
    await t.close();
  });

  async function openStream(headers: Record<string, string>): Promise<OpenStream> {
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/v1/stream`, {
      headers,
      signal: controller.signal,
    });
    const blocks: SseBlock[] = [];
    const stream: OpenStream = {
      response,
      blocks,
      messages: () =>
        blocks
          .filter((block) => block.data !== undefined)
          .map((block) => JSON.parse(block.data ?? '') as StreamMessage),
      close: () => controller.abort(),
    };
    open.push(stream);

    if (response.ok && response.body) {
      // Read in the background, splitting the text on the blank line that ends each block.
      void (async () => {
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) return;
            buffer += value;
            let end: number;
            while ((end = buffer.indexOf('\n\n')) !== -1) {
              const text = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              if (text.trim() !== '') blocks.push(parseBlock(text));
            }
          }
        } catch {
          // Aborted by close().
        }
      })();
    }
    return stream;
  }

  const message = (eventId: string): StreamMessage => ({
    type: 'event.received',
    at: new Date().toISOString(),
    data: { eventId, sourceId: sourceA.id },
  });

  it('SEC-AUTH-04 without a key: 401 in the JSON error shape, and no stream opens', async () => {
    const response = await fetch(`${baseUrl}/api/v1/stream`);
    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toContain('application/json');
    const body = (await response.json()) as ErrorResponse;
    expect(body.error.code).toBe('UNAUTHORIZED');
  });

  it('opens a text/event-stream with a ping at once and one every keep-alive period', async () => {
    const stream = await openStream({ ...keyA.headers, origin: 'http://localhost:3000' });

    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('content-type')).toBe('text/event-stream');
    expect(stream.response.headers.get('cache-control')).toContain('no-cache');
    // The dashboard runs on another origin: the stream needs the CORS header like any route.
    expect(stream.response.headers.get('access-control-allow-origin')).toBe(
      'http://localhost:3000',
    );
    expect(stream.response.headers.get('x-request-id')).toBeTruthy();

    await eventually(() => stream.blocks.filter((block) => block.comment === 'ping').length >= 3, {
      timeoutMs: 3000,
    });
    stream.close();
  });

  it('delivers a published message as `event: <type>` with the StreamMessage as data', async () => {
    const stream = await openStream(keyA.headers);
    await eventually(() => hub.listenerCount(tenantA.id) > 0);

    const sent = message('019a7b2e-6c1f-7a3b-9d4e-000000000001');
    expect(await publishStreamMessage(redis, t.app.get<Logger>(LOGGER), tenantA.id, sent)).toBe(
      true,
    );

    await eventually(() => stream.blocks.some((block) => block.event === 'event.received'));
    const block = stream.blocks.find((candidate) => candidate.event === 'event.received');
    expect(JSON.parse(block?.data ?? '')).toEqual(sent);
    stream.close();
  });

  it('SEC-AUTH-05 a stream for tenant A never receives tenant B’s messages', async () => {
    const streamA = await openStream(keyA.headers);
    const streamB = await openStream(keyB.headers);
    await eventually(() => hub.listenerCount(tenantA.id) > 0 && hub.listenerCount(tenantB.id) > 0);

    const forB = message('019a7b2e-6c1f-7a3b-9d4e-00000000000b');
    const forA = message('019a7b2e-6c1f-7a3b-9d4e-00000000000a');
    await redis.publish(streamChannel(tenantB.id), JSON.stringify(forB));
    await redis.publish(streamChannel(tenantA.id), JSON.stringify(forA));

    // A's own message arrived, and B's (published first) did not.
    await eventually(() =>
      streamA
        .messages()
        .some(
          (m) => m.at === forA.at && 'eventId' in m.data && m.data.eventId === forA.data.eventId,
        ),
    );
    await eventually(() => streamB.messages().length > 0);
    const idsOf = (stream: OpenStream) =>
      stream.messages().map((m) => ('eventId' in m.data ? m.data.eventId : null));
    expect(idsOf(streamA)).not.toContain(forB.data.eventId);
    expect(idsOf(streamB)).toContain(forB.data.eventId);
    expect(idsOf(streamB)).not.toContain(forA.data.eventId);
    streamA.close();
    streamB.close();
  });

  it('NFR5 an ingested event reaches the tenant’s stream within 2 seconds', async () => {
    const stream = await openStream(keyA.headers);
    await eventually(() => hub.listenerCount(tenantA.id) > 0);

    const request = signedRequest(sourceA);
    const sentAt = Date.now();
    const ingest = await fetch(`${baseUrl}${request.url}`, {
      method: 'POST',
      headers: request.headers,
      body: request.payload,
    });
    expect(ingest.status).toBe(202);
    const { id } = (await ingest.json()) as { id: string };

    await eventually(
      () => stream.messages().some((m) => m.type === 'event.received' && m.data.eventId === id),
      { timeoutMs: 2000 },
    );
    expect(Date.now() - sentAt).toBeLessThan(2000);
    stream.close();
  });

  it('two clients of one tenant share one Redis subscription; the last to leave unsubscribes', async () => {
    const tenant = await createTenant(t.prisma, t.env);
    const key = await tenant.addApiKey();
    const subscribers = async () => {
      const [, count] = (await redis.call('PUBSUB', 'NUMSUB', streamChannel(tenant.id))) as [
        string,
        number,
      ];
      return Number(count);
    };
    try {
      const first = await openStream(key.headers);
      const second = await openStream(key.headers);
      await eventually(() => hub.listenerCount(tenant.id) === 2);
      // One SUBSCRIBE for the channel, however many browser tabs are open.
      expect(await subscribers()).toBe(1);

      first.close();
      await eventually(() => hub.listenerCount(tenant.id) === 1);
      expect(await subscribers()).toBe(1);

      second.close();
      await eventually(() => hub.listenerCount(tenant.id) === 0);
      await eventually(async () => (await subscribers()) === 0);
    } finally {
      await tenant.remove();
    }
  });

  it('answers 503 SERVICE_UNAVAILABLE, before any SSE header, when Redis is down', async () => {
    const port = await closedPort();
    const down = await createTestApp(
      { REDIS_URL: `redis://127.0.0.1:${port}` },
      { redisReadyTimeoutMs: 50 },
    );
    const tenant = await createTenant(down.prisma, down.env);
    try {
      const key = await tenant.addApiKey();
      const response = await down.app.inject({
        method: 'GET',
        url: '/api/v1/stream',
        headers: key.headers,
      });
      expect(response.statusCode).toBe(503);
      expect(response.headers['content-type']).toContain('application/json');
      expect(response.json<ErrorResponse>().error.code).toBe('SERVICE_UNAVAILABLE');
    } finally {
      await tenant.remove();
      await down.close();
    }
  });

  it('shutdown ends an open stream, and a stream asked for during shutdown gets a 503', async () => {
    const closing = await createTestApp({}, { streamKeepAliveMs: KEEPALIVE_MS });
    try {
      await closing.app.listen(0, '127.0.0.1');
      const closingHub = closing.app.get(StreamHub);
      const response = await fetch(`${await closing.app.getUrl()}/api/v1/stream`, {
        headers: keyA.headers,
      });
      expect(response.status).toBe(200);
      // Resolves only when the server ends the response.
      const ended = response.text();
      await eventually(() => closingHub.listenerCount(tenantA.id) > 0);

      closingHub.beforeApplicationShutdown();
      await expect(ended).resolves.toContain(': ping');
      // A client that arrives now must not get a stream that would hold the server open.
      await expect(closingHub.open(tenantA.id, new AbortController().signal)).rejects.toMatchObject(
        { status: 503, code: 'SERVICE_UNAVAILABLE' },
      );
    } finally {
      // Would hang on a stream left open.
      await closing.close();
    }
  });
});
