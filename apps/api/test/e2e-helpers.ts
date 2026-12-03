// Helpers for the end-to-end and resilience tests (docs/TESTING.md#end-to-end-tests): the whole
// system as separate parts that talk over the network. The api listens on a real port, the
// worker runs as its own Node process, the mock receiver is a real HTTP server, and a TCP proxy
// in front of Redis can cut it off and bring it back without touching the shared container.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { resolve } from 'node:path';
import { createMockReceiver } from '@hdl/mock-receiver';
import type { MockReceiver } from '@hdl/mock-receiver';
import type {
  Connection,
  DestinationWithSecret,
  IngestResponse,
  SourceCreated,
  StreamMessage,
} from '@hdl/shared';
import { Webhook } from 'standardwebhooks';
import { createTenant, createTestApp } from './helpers.js';
import type { TestApiKey, TestApp, TestTenant } from './helpers.js';

const WORKER_DIR = resolve(import.meta.dirname, '../../worker');

/** Which program the worker process runs. */
export type WorkerEntry =
  /** The production entry point, src/main.ts. */
  | 'main'
  /** The same worker with stalled-job settings passed on the command line. */
  | 'crash-test';

export interface WorkerProcess {
  /** Every JSON log line the process wrote so far. */
  logs(): Array<Record<string, unknown>>;
  /** SIGKILL: the process dies at once, mid-request, as in a crash or an out-of-memory kill. */
  kill(): Promise<void>;
}

/**
 * Starts a worker as a separate Node process and resolves once it has logged "Worker started".
 * tsx runs the TypeScript sources, so no build of the worker is needed.
 *
 * LEARN: `child.kill('SIGKILL')` is forceful on Windows and Linux alike. A plain `child.kill()`
 * is forceful on Windows but a catchable SIGTERM on Linux, where the worker's shutdown hook would
 * run and the crash test would prove nothing. See docs/TESTING.md#resilience-tests-day-4
 */
export async function startWorkerProcess(
  env: Record<string, string>,
  options: { entry?: WorkerEntry; stalled?: Record<string, number> } = {},
): Promise<WorkerProcess> {
  const entry = options.entry ?? 'main';
  const script = entry === 'main' ? 'src/main.ts' : 'test/crash-test-worker.ts';
  const args = ['--import', 'tsx', script];
  if (entry === 'crash-test') args.push(JSON.stringify(options.stalled ?? {}));

  // cwd is the worker's folder: `--import tsx` and the worker's own imports resolve from there.
  const child: ChildProcess = spawn(process.execPath, args, {
    cwd: WORKER_DIR,
    env: { ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'info', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const lines: Array<Record<string, unknown>> = [];
  const stderr: string[] = [];
  let pending = '';
  const exited = new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()));

  const started = new Promise<void>((resolveStart, rejectStart) => {
    const timer = setTimeout(() => {
      rejectStart(new Error(`Worker did not start within 30 s. stderr:\n${stderr.join('')}`));
    }, 30_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      const complete = pending.split('\n');
      pending = complete.pop() ?? '';
      for (const line of complete) {
        if (line.trim() === '') continue;
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          lines.push(parsed);
          if (parsed.msg === 'Worker started') {
            clearTimeout(timer);
            resolveStart();
          }
        } catch {
          // Not a log line (for example a warning printed by Node itself).
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk.toString('utf8')));
    child.once('exit', (code) => {
      clearTimeout(timer);
      rejectStart(new Error(`Worker exited with code ${code}. stderr:\n${stderr.join('')}`));
    });
  });
  const kill = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  };
  try {
    await started;
  } catch (error) {
    // A worker that is slow to start would otherwise run on unseen, sweeping and delivering the
    // rows of the next test file, and outlive the test run.
    await kill();
    throw error;
  }

  return { logs: () => lines, kill };
}

export interface E2eSystem {
  /** The api, built in this process and listening on a free port. */
  t: TestApp;
  baseUrl: string;
  receiver: MockReceiver;
  tenant: TestTenant;
  key: TestApiKey;
  /** The variables shared by the api and the worker processes (same queue prefix, same Redis). */
  workerEnv: Record<string, string>;
  /** Calls the management API as the tenant. */
  call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }>;
  close(): Promise<void>;
}

/**
 * Starts the api and a mock receiver, and creates a tenant with an API key. That is the one
 * thing created directly in the database, as the seed script does: no endpoint creates tenants.
 * Everything else the tests need is created through the API.
 */
export async function startSystem(overrides: Record<string, string> = {}): Promise<E2eSystem> {
  const t = await createTestApp(overrides);
  let receiver: MockReceiver | undefined;
  let tenant: TestTenant | undefined;
  let baseUrl: string;
  let key: TestApiKey;
  try {
    await t.app.listen(0, '127.0.0.1');
    baseUrl = await t.app.getUrl();
    receiver = await createMockReceiver({ log: false }).listen(0);
    tenant = await createTenant(t.prisma, t.env);
    key = await tenant.addApiKey();
  } catch (error) {
    // The caller gets no system to close, so close what was started here.
    await receiver?.close();
    await tenant?.remove().catch(() => {});
    await t.close();
    throw error;
  }
  const startedReceiver = receiver;
  const startedTenant = tenant;

  async function call<T>(method: string, path: string, body?: unknown) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...key.headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text === '' ? null : JSON.parse(text)) as T };
  }

  return {
    t,
    baseUrl,
    receiver: startedReceiver,
    tenant: startedTenant,
    key,
    workerEnv: { ...overrides, BULLMQ_PREFIX: t.env.BULLMQ_PREFIX },
    call,
    async close() {
      await startedReceiver.close();
      await startedTenant.remove();
      await t.close();
    },
  };
}

export interface Route {
  source: SourceCreated & { secret: string };
  destination: DestinationWithSecret;
  connection: Connection;
}

/**
 * Creates, through the API, a standard-webhooks source with a server-generated secret, a
 * destination at a mock-receiver bucket, and a connection between them.
 */
export async function createRoute(
  system: E2eSystem,
  bucket: string,
  filter?: unknown,
): Promise<Route> {
  const source = await system.call<SourceCreated>('POST', '/api/v1/sources', {
    name: `e2e-${bucket}`,
    verificationMode: 'standard-webhooks',
  });
  const destination = await system.call<DestinationWithSecret>('POST', '/api/v1/destinations', {
    name: `e2e-${bucket}`,
    url: system.receiver.urlFor(bucket),
  });
  if (source.status !== 201 || destination.status !== 201 || !source.body.secret) {
    throw new Error(`Setup failed: source ${source.status}, destination ${destination.status}`);
  }
  const connection = await system.call<Connection>('POST', '/api/v1/connections', {
    name: `e2e-${bucket}`,
    sourceId: source.body.id,
    destinationId: destination.body.id,
    ...(filter === undefined ? {} : { filter }),
  });
  if (connection.status !== 201) throw new Error(`Setup failed: connection ${connection.status}`);
  return {
    source: { ...source.body, secret: source.body.secret },
    destination: destination.body,
    connection: connection.body,
  };
}

/**
 * Posts a webhook to the public ingestion endpoint, signed the way a provider would sign it:
 * with the official standardwebhooks package, not with our own code.
 */
export async function sendWebhook(
  baseUrl: string,
  source: { slug: string; secret: string },
  body: string,
): Promise<{ status: number; body: IngestResponse; webhookId: string }> {
  const webhookId = `msg_${randomUUID()}`;
  const now = new Date();
  const signature = new Webhook(source.secret).sign(webhookId, now, body);
  const response = await fetch(`${baseUrl}/in/${source.slug}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': webhookId,
      'webhook-timestamp': String(Math.floor(now.getTime() / 1000)),
      'webhook-signature': signature,
    },
    body,
  });
  return { status: response.status, body: (await response.json()) as IngestResponse, webhookId };
}

export interface ReceivedMessage {
  message: StreamMessage;
  /** When this process read it off the stream (epoch ms). */
  receivedAt: number;
}

export interface LiveStream {
  messages: ReceivedMessage[];
  close(): void;
}

/**
 * Opens GET /api/v1/stream with fetch, as the dashboard does, and collects every message.
 * Resolves once the response headers have arrived, so the subscription is in place.
 */
export async function openLiveStream(system: E2eSystem): Promise<LiveStream> {
  const controller = new AbortController();
  const response = await fetch(`${system.baseUrl}/api/v1/stream`, {
    headers: system.key.headers,
    signal: controller.signal,
  });
  if (response.status !== 200 || !response.body) throw new Error(`Stream: ${response.status}`);

  const messages: ReceivedMessage[] = [];
  const decoder = new TextDecoder();
  let buffer = '';
  void (async () => {
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          const data = block.split('\n').find((line) => line.startsWith('data: '));
          if (data) {
            messages.push({
              message: JSON.parse(data.slice('data: '.length)) as StreamMessage,
              receivedAt: Date.now(),
            });
          }
        }
      }
    } catch {
      // Aborted by close().
    }
  })();

  return { messages, close: () => controller.abort() };
}

export interface TcpProxy {
  /** The port the proxy listens on. Clients connect here instead of to the real server. */
  port: number;
  /** Drops every connection and stops listening: to its clients the server is gone. */
  cut(): Promise<void>;
  /** Listens again on the same port, so clients that retry reconnect by themselves. */
  restore(): Promise<void>;
  close(): Promise<void>;
}

/**
 * A TCP proxy to `target`. Used to simulate a Redis outage for one api and one worker without
 * stopping the Redis container that the other test files are using.
 *
 * LEARN: to a client, "Redis died" means its socket closed and new connects are refused. Closing
 * every proxied socket and the listener produces exactly that, for these clients only.
 * See docs/adr/0022-e2e-tests-own-database.md#decision
 */
export async function startTcpProxy(target: { host: string; port: number }): Promise<TcpProxy> {
  const sockets = new Set<Socket>();
  let server: Server | null = null;
  let port = 0;

  const listen = () =>
    new Promise<void>((resolveListen, rejectListen) => {
      const next = createServer((client) => {
        const upstream = connect(target.port, target.host);
        for (const socket of [client, upstream]) {
          sockets.add(socket);
          socket.on('close', () => sockets.delete(socket));
          socket.on('error', () => {
            client.destroy();
            upstream.destroy();
          });
        }
        client.pipe(upstream).pipe(client);
      });
      next.once('error', rejectListen);
      next.listen(port, '127.0.0.1', () => {
        const address = next.address();
        port = typeof address === 'object' && address !== null ? address.port : port;
        server = next;
        resolveListen();
      });
    });

  const stop = async () => {
    const current = server;
    server = null;
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    if (current) await new Promise<void>((resolveClose) => current.close(() => resolveClose()));
  };

  await listen();
  return {
    get port() {
      return port;
    },
    cut: stop,
    restore: listen,
    close: stop,
  };
}

/** Polls until `check` returns a value, instead of sleeping for a fixed time. */
export async function waitFor<T>(
  check: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  { timeoutMs = 15_000, intervalMs = 50, what = 'condition' } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`${what} not met within ${timeoutMs} ms`);
    await new Promise((resolveWait) => setTimeout(resolveWait, intervalMs));
  }
}
