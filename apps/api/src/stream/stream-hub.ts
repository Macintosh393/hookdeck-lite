// The api's side of the live stream: one Redis subscriber connection shared by every SSE client,
// turned into one Observable per client. Pipeline position: the last stage, "stream".
// Decision: docs/adr/0011-live-stream.md. Sequence diagram 5 of docs/ARCHITECTURE.md.
import { Inject, Injectable } from '@nestjs/common';
import type {
  BeforeApplicationShutdown,
  MessageEvent,
  OnApplicationShutdown,
} from '@nestjs/common';
import { createApiSubscriberConnection, createStreamSubscriber, withTimeout } from '@hdl/core';
import type { Env, Logger, Redis, StreamSubscriber } from '@hdl/core';
import type { StreamMessage } from '@hdl/shared';
import {
  interval,
  map,
  merge,
  Observable,
  ReplaySubject,
  startWith,
  Subject,
  takeUntil,
} from 'rxjs';
import { ApiError } from '../common/api-error.js';
import { ENV, LOGGER } from '../tokens.js';

/** Injection token for the keep-alive period. createApp sets it; tests shorten it. */
export const STREAM_KEEPALIVE_MS = Symbol('STREAM_KEEPALIVE_MS');
export const DEFAULT_STREAM_KEEPALIVE_MS = 15_000;

/** How long a new client waits for Redis to confirm the SUBSCRIBE before getting a 503. */
const SUBSCRIBE_TIMEOUT_MS = 2000;

const unavailable = (): ApiError =>
  new ApiError(503, 'SERVICE_UNAVAILABLE', 'The live stream is temporarily unavailable.');

@Injectable()
export class StreamHub implements BeforeApplicationShutdown, OnApplicationShutdown {
  private readonly connection: Redis;
  private readonly subscriber: StreamSubscriber;
  /**
   * Emits once at shutdown: every open stream completes, so its HTTP response ends. A
   * ReplaySubject, so a stream subscribed after shutdown began still sees the signal: takeUntil
   * ignores a notifier that only completes, and that stream would hold the server open.
   */
  private readonly shuttingDown = new ReplaySubject<void>(1);
  private closing = false;

  constructor(
    @Inject(ENV) env: Env,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(STREAM_KEEPALIVE_MS) private readonly keepAliveMs: number,
  ) {
    // Its own connection: once a connection has run SUBSCRIBE, Redis accepts nothing else on it.
    this.connection = createApiSubscriberConnection(env.REDIS_URL, logger);
    this.subscriber = createStreamSubscriber(this.connection, logger);
  }

  /** How many SSE clients a tenant has on this instance. Tests use it. */
  listenerCount(tenantId: string): number {
    return this.subscriber.listenerCount(tenantId);
  }

  /**
   * Subscribes to the tenant's channel and returns the client's stream: every message of that
   * tenant, plus a keep-alive comment. Throws a 503 if Redis does not confirm in time, before
   * any SSE header is sent, so the client sees a normal JSON error. `signal` aborts when the
   * client disconnects; that is what releases the subscription.
   */
  async open(tenantId: string, signal: AbortSignal): Promise<Observable<MessageEvent>> {
    // The client retries with backoff and reaches another instance, or this one once restarted.
    if (this.closing) throw unavailable();
    const messages = new Subject<StreamMessage>();
    const pending = this.subscriber.subscribe(tenantId, (message) => messages.next(message));

    let stop: () => Promise<void>;
    try {
      stop = await withTimeout(pending, SUBSCRIBE_TIMEOUT_MS, 'stream subscribe');
    } catch (error) {
      // If Redis confirms later, release the listener then, or it would leak.
      void pending.then((late) => late()).catch(() => {});
      this.logger.warn(
        { tenantId, err: error instanceof Error ? error.message : String(error) },
        'Could not subscribe to the live stream',
      );
      throw unavailable();
    }

    // Reference counting lives in the subscriber: the last client of a tenant to leave
    // sends the UNSUBSCRIBE. Every way a stream can end (disconnect, shutdown, error) aborts
    // the signal, so this runs exactly once per client.
    const release = (): void => {
      messages.complete();
      void stop();
    };
    if (signal.aborted) release();
    else signal.addEventListener('abort', release, { once: true });

    return merge(
      messages.pipe(map((message): MessageEvent => ({ type: message.type, data: message }))),
      // LEARN: SSE keep-alive. Proxies and load balancers close a connection that has carried
      // no bytes for a while (often 30-100 s). A comment line (": ping") every 15 s is ignored
      // by SSE parsers but keeps bytes flowing. See docs/learning/reliability-patterns.md#server-sent-events
      interval(this.keepAliveMs).pipe(
        // The first ping goes out at once: NestJS sends the 200 and the headers with the first
        // message, and the browser's fetch() waits for the headers.
        startWith(0),
        map((): MessageEvent => ({ comment: 'ping' })),
      ),
    ).pipe(takeUntil(this.shuttingDown));
  }

  /** Ends every open stream before the HTTP server closes; it would wait for them otherwise. */
  beforeApplicationShutdown(): void {
    if (this.closing) return;
    this.closing = true;
    this.shuttingDown.next();
    this.shuttingDown.complete();
  }

  async onApplicationShutdown(): Promise<void> {
    // close() drops every listener at once; the UNSUBSCRIBE it sends is a courtesy, so it gets
    // a second at most. With Redis down, ioredis never settles a command that is waiting for a
    // reconnect, not even after disconnect() (found on Day 3), and shutdown would hang.
    await withTimeout(this.subscriber.close(), 1000, 'stream unsubscribe').catch(() => {});
    this.connection.disconnect();
  }
}
