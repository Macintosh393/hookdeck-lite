# Learning log

One entry per milestone, appended at the end of each day's session
([the rule](../CLAUDE.md#the-learning-log-rule)). The purpose is that the lead can explain what was built
and why, without re-reading the code. Newest entry last.

## Entry template

```markdown
## YYYY-MM-DD — Milestone name (Day N)

### What was built
Three to six bullets. Name the files or modules, so they can be found.

### Concepts it relied on
Three to five concepts. One sentence each on how *this* code uses it, with a link to the learning doc.

### Gotchas found during implementation
What did not work as the docs or intuition suggested, and what the fix was. Include resolved
`UNVERIFIED` items (id, what was found). If a doc was wrong, say which, and that it was corrected.

### Questions I should be able to answer
Three to six interview-style questions about this milestone. Answers in one or two sentences.

### Deviations and follow-ups
Anything cut, skipped, or left unverified. ADRs written. Empty if none.
```

## Example entry

This entry shows the expected format and level of detail. It describes the documentation session, so it
is also the first real entry.

## 2026-11-12 — Documentation set (Day 1, part 1)

### What was built

- The full spec in `docs/`: PRD, architecture with six sequence diagrams and a failure-mode table, data
  model with a draft Prisma schema, queue spec, security spec with a test checklist, filter DSL spec,
  OpenAPI 3.1 contract, testing strategy, and the 4-day plan.
- Seventeen ADRs in `docs/adr/`, one per fixed decision plus toolchain pins.
- Four learning docs and a glossary in `docs/learning/`.
- `CLAUDE.md`, the working agreement for implementation sessions, and a README skeleton.

### Concepts it relied on

- **Outbox-lite.** The Event row doubles as the outbox record; a sweeper is the relay for leftovers.
  [reliability-patterns](learning/reliability-patterns.md#outbox-lite)
- **`jobId` idempotency.** Using the Event or Delivery id as the BullMQ job id makes every enqueue safe
  to repeat, which is what lets the sweeper be simple. [bullmq-101](learning/bullmq-101.md#job-ids)
- **At-least-once plus a stable id.** We may send twice; the `webhook-id` lets receivers ignore repeats.
  [webhooks-101](learning/webhooks-101.md#delivery-guarantees)
- **Full jitter.** Random delays between zero and an exponential ceiling prevent synchronized retries.
  [reliability-patterns](learning/reliability-patterns.md#backoff-and-jitter)
- **IP pinning.** Validate the resolved address inside the connection's own DNS lookup, so there is no
  second lookup to rebind. [ssrf](learning/ssrf-and-network-security.md#ip-pinning)

### Gotchas found during implementation

- **"Latest" was not safe.** `npm view prisma version` returned a Prisma 8 release candidate, and
  TypeScript 7.0 ships without the compiler API that the NestJS 12 toolchain needs. Versions are pinned
  in ADR-0017.
- **BullMQ 6 changed the install.** `ioredis` is now a peer dependency. Most tutorials still show v5.
- **`EventSource` cannot send an `Authorization` header.** The dashboard reads the SSE stream with `fetch`.
- **Fastify's CORS default omits `PATCH` and `DELETE`.** Methods must be listed explicitly.
- **`SIGTERM` is never delivered to Node on Windows.** Shutdown code handles `SIGINT` too.
- **BullMQ's built-in exponential backoff has a `jitter` option** but cannot see `Retry-After`, so the
  custom strategy is still needed.
- **Render has no free background worker**, and its free Postgres is deleted after 30 days.

### Questions I should be able to answer

- **Why insert into Postgres before enqueueing in Redis?** A `202` is a promise the event will not be
  lost. Postgres is durable; Redis can lose recent writes. If the enqueue fails, the sweeper repairs it.
- **Why does the processor compute the backoff delay instead of BullMQ?** It knows about `Retry-After`
  and must store `nextAttemptAt` exactly. It passes the delay to BullMQ through the error it throws.
- **Why is `DEAD` written by the processor and not by a `failed` event handler?** So the terminal status
  commits in the same transaction as the last attempt. A handler that runs afterwards could be lost in a crash.
- **Why does replay create a new Delivery?** To keep history immutable and metrics for past periods stable.
- **What is still unverified?** Twelve items, listed in `docs/PLAN.md`, each assigned to a day.

### Deviations and follow-ups

- ADR-0017 (toolchain pins) is `Proposed`: Node 24 and TypeScript 6 need the lead's confirmation.
- Nine open questions for the lead are in `docs/PLAN.md`.
- No fixed decision was reversed. Four were refined; see "Fixed decisions that were challenged" in the plan.

## 2026-11-12 — Scaffold, data, filter engine, ingestion (Day 1, part 2)

### What was built

- **The monorepo** (pnpm 12 + Turborepo): one version catalog in `pnpm-workspace.yaml`, a shared
  `tsconfig.base.json`, an ESLint flat config that enforces the package boundaries, and docker-compose
  with Postgres, Redis (`noeviction`) and the mock receiver.
- **`packages/database`**: the Prisma 7 schema and first migration, a client factory on the `pg` adapter,
  `isUniqueViolation()`, and an idempotent seed (`prisma/seed.ts`).
- **`packages/shared`**: API types, Zod schemas, and the filter engine (`src/filter/`), 168 tests.
- **`packages/core`**: `env.ts` (Zod-validated configuration), `logger.ts` (pino with redaction),
  `redis.ts` (four connection roles), `queues/` (names, payloads, factories, `enqueueFanout`),
  `crypto/hmac.ts` (sign and verify for both modes), `crypto/secret-encryption.ts` (AES-256-GCM
  envelopes), `crypto/api-key.ts`, `rate-limit/` (the Lua script and its wrapper), `stream/publisher.ts`.
- **`apps/api`**: `create-app.ts` (bootstrap shared by `main.ts` and the tests), one exception filter,
  `/health` and `/ready`, and `POST /in/:sourceSlug` (`ingest/ingest.controller.ts` for HTTP,
  `ingest/ingest.service.ts` for the pipeline, `ingest/source-cache.ts`,
  `infrastructure/fanout-producer.ts`).
- **Tools**: `tools/mock-receiver` (minimal, with its Dockerfile) and `scripts/send-webhook.ts`.

### Concepts it relied on

- **Fast ACK with a durable commit point.** The request verifies, rate-limits, INSERTs the Event, and
  only then touches Redis. A `202` therefore always means "in Postgres"; the enqueue is best effort.
  [webhooks-101](learning/webhooks-101.md#fast-ack), [outbox-lite](learning/reliability-patterns.md#outbox-lite)
- **Raw-body HMAC with a timing-safe compare.** The signature is checked over `request.rawBody`, the
  untouched bytes, and candidates are compared with `crypto.timingSafeEqual` after a length check.
  [raw body](learning/webhooks-101.md#raw-body), [timing-safe comparison](learning/webhooks-101.md#timing-safe-comparison)
- **Deduplication by a unique index.** There is no "SELECT, then INSERT". The INSERT either succeeds or
  hits the unique index on `(sourceId, externalEventId)`, and that error becomes `202 duplicate`. Ten
  concurrent copies of one webhook produce one row. [idempotency](learning/webhooks-101.md#idempotency)
- **`jobId` idempotency.** The fan-out job's id is the Event id, so the api (and later the sweeper) can
  add it without checking first. [job IDs](learning/bullmq-101.md#job-ids)
- **Lua atomicity.** The rate limiter reads two counters, decides, and increments inside one script, so
  50 concurrent requests against a limit of 10 let exactly 10 through.
  [Lua scripts](learning/bullmq-101.md#lua-scripts), [rate limiting](learning/reliability-patterns.md#rate-limiting-algorithms)
- **AES-GCM with AAD.** A fresh 12-byte nonce per encryption, a 16-byte auth tag, and
  `"{tenantId}:{purpose}"` as additional authenticated data, so a ciphertext moved to another row does
  not decrypt. [encrypting secrets at rest](learning/ssrf-and-network-security.md#encrypting-secrets-at-rest)

### Gotchas found during implementation

Unverified items (the table is also in [PLAN.md](PLAN.md#results)):

- **U1.** pnpm 12 uses `allowBuilds:` (package → true/false) in `pnpm-workspace.yaml`. `strictDepBuilds`
  is on by default, so an unreviewed build script fails the install with `ERR_PNPM_IGNORED_BUILDS`.
  Allowed: `@prisma/engines`, `prisma`, `esbuild`. Denied: `msgpackr-extract` (the JS fallback is used).
- **U2.** No SWC plugin. Vitest 5.1 on Vite 8 emits decorator metadata from `emitDecoratorMetadata`.
  Guard: `apps/api/src/di-metadata.test.ts`.
- **U3.** `nestjs-pino@5.3.1` declares NestJS 12 support and boots. It was still dropped, see below.
- **U4.** `prisma init` 7.10.1 writes `prisma7.config.ts`; the client is generated as TypeScript and
  imported from `./generated/prisma/client.js`.
- **U5.** `postgres:17-alpine`, `redis:8-alpine` and `node:24-alpine` all pull.
- **U6.** BullMQ 6 works on ioredis 6.0.0. Guard: `packages/core/test/bullmq-ioredis.int.test.ts`.
- **U7.** The latest TypeScript 6 is 6.0.3, pinned `~6.0.3` (typescript-eslint 8.72 supports `<6.1.0`).

Found on the way:

- **A BullMQ Queue created while Redis is down never recovers.** The constructor sends one `INFO`
  command. On the api's fail-fast connection that command is rejected at once, the Queue's init promise
  stays rejected, and every later `add()` hangs, even after Redis is back. Found by starting the api
  with Redis stopped. Fix: `FanoutProducer` creates the Queue only when the connection is `ready`.
  A test starts the api against a closed port, then opens a TCP proxy to the real Redis on that port.
  `docs/QUEUES.md` was extended.
- **`queue.add()` waits for the connection to be ready** unless `skipWaitingForReady: true` is set.
  Without it a Redis outage turns into a hanging `202`. Three settings are needed together:
  `enableOfflineQueue: false`, `maxRetriesPerRequest: 1`, `skipWaitingForReady: true`.
- **A Queue re-emits its connection's `error` events**, and an `error` event without a listener crashes
  Node. The factories in `core` attach one.
- **`nestjs-pino` was dropped for Fastify's built-in logger.** It keeps one process-wide `pino-http`
  instance (so several apps in one test process share the first app's logger), its request middleware
  did not fire in our setup, and NestJS middleware runs after Fastify's body parser, so a request that
  fails parsing had no request id. Fastify's own `genReqId` runs before everything and its logger never
  prints headers. `apps/api/src/common/nest-logger.ts` routes NestJS's own lines through pino.
  ADR-0015 allowed either option; its note was updated.
- **Fastify's `requestIdLogLabel` option is deprecated** in 5.12 in favour of
  `logController: new LogController({ requestIdLogLabel })`.
- **Fastify parser errors reach the NestJS exception filter** as `HttpException` with the original
  error as `cause` (checked by request). No separate Fastify error handler is needed.
- **Fastify has built-in parsers for `text/plain` and form bodies**, so "wrong content type" is only a
  Fastify `415` for types it does not know. The controller checks the content type too.
- **Fastify's JSON parser rejects a body with a `__proto__` key** (also through NestJS's `rawBody`
  parser; checked by request). It returns `400`. Left as is and written into `SECURITY.md` as a known limitation.
- **`TextDecoder` drops a leading byte-order mark by default.** `ignoreBOM: true` keeps it, which the
  byte-for-byte promise for `Event.body` needs.
- **An undecryptable source secret was first reported as `503`** because one `catch` covered both the
  database call and the decryption. Now only a Postgres failure is `503`; a bad stored secret is `500`.
- **pnpm 12 has a release-age gate.** Versions under about a day old are refused, so the lockfile has
  `bullmq 6.7.4`, `turbo 2.11.10`, `prettier 3.9.10`. `QUEUES.md` and `bullmq-101.md` now say 6.7.x.
- **Zod silently drops a `__proto__` key** while parsing, so `parseFilter` checks forbidden path
  segments on the raw input first.
- **Shell heredocs and backticks inside `node -e "..."` break in Git Bash on this machine.** Files are
  created with the editor tools; multi-line patches go through a script file.
- **`pnpm dev` and the mock-receiver container both wanted port 4000.** The receiver's watch script is
  now `start:watch`, outside `pnpm dev`; the container is the default.
- **Docs corrected:** `DATA-MODEL.md` said the Prisma config imports `dotenv/config`; it uses
  `process.loadEnvFile()`. `ARCHITECTURE.md` got the footnote for ADR-0018.

### Questions I should be able to answer

- **What exactly makes a `202` safe to send?** The Event row is committed in Postgres. Nothing after
  that point (enqueue, publish) can fail the request, and the sweeper repairs a missing job.
- **Why is the rate limit checked after the signature?** So that anyone who knows a source URL cannot
  spend the tenant's quota with forged requests. Rejected requests are not counted either.
- **Why can two concurrent duplicates not both be stored?** The unique index decides inside Postgres.
  A check in application code would have a gap between the check and the insert.
- **Why does the api's Redis connection have no offline queue?** With it, a command issued during an
  outage waits for Redis, and the webhook provider waits with it. Failing fast keeps the `202` fast;
  the rate limiter then fails open and the job is left to the sweeper.
- **What does the AAD add to the encryption?** It binds a ciphertext to its tenant and purpose. A
  database write that copies a secret into another tenant's row produces something that will not decrypt.
- **Why is `/health` separate from `/ready`?** A Redis outage must fail readiness only. If liveness
  failed too, the platform would restart an api that is still accepting webhooks correctly.

### Deviations and follow-ups

- ADR written: [ADR-0018](adr/0018-seed-script-imports-core.md), the seed script may import `@hdl/core`.
- Logging uses Fastify's built-in logger instead of `nestjs-pino` (allowed by ADR-0015; no new ADR).
- `packages/core` coverage is not enforced yet: its 90 % threshold is a Day 2 criterion.
- AC6.2 (a bad filter is rejected with `400` at connection create/update) is covered at the schema
  level in `shared`; the HTTP endpoint that returns the `400` is Day 3.
- AC16.1 is tested for sources created by the test factory and the seed. Creating a source or
  destination through the API (SEC-ENC-06) is Day 3.
- During a Redis outage an accepted event stays `RECEIVED` with no job until the Day 2 sweeper exists.
- The mock receiver has no control API yet (Day 2).

## 2026-11-13 — Worker pipeline, security, replay (Day 2)

### What was built

- **`packages/core`, the rest**: `delivery/backoff.ts` (`computeBackoffDelay`, random source injected),
  `delivery/retry-after.ts`, `delivery/classify.ts`, `ssrf/address-check.ts` (the CIDR tables),
  `ssrf/resolve-target.ts` (rules 1–4 and the allowlist), `ssrf/safe-http-client.ts` (undici with a
  pinned `lookup`), `stream/subscriber.ts`, and `enqueueDelivery` / `enqueueDeliveries`.
- **`tools/mock-receiver`, full version**: scenarios per bucket, the control API, and the query
  parameters (`status`, `delayMs`, `retryAfter`, `hang`, `redirectTo`, `bodyBytes`).
- **`apps/worker`** (plain TypeScript on BullMQ): `worker-app.ts` (connections, both Workers, the
  backoff strategy, shutdown), `fanout/fanout.processor.ts`, `delivery/delivery.processor.ts`,
  `delivery/outbound-request.ts` (the signed headers), `failed-listeners.ts`, `sweeper.ts`, `main.ts`
  (signals only).
- **`apps/api`, management part one**: `auth/api-key.guard.ts` and `GET /api/v1/whoami`;
  `events/` and `deliveries/` (lists with cursor pagination, details, attempts);
  `deliveries/replay.service.ts` (single and bulk replay); `infrastructure/lazy-queue.ts` shared by
  the fanout and delivery producers; `common/pagination.ts`, `validation.ts`, `serializers.ts`.
- **Tests**: 647 unit and 223 integration tests in total. Every `SEC-*` id (53) and every Day 2
  acceptance criterion (30) is in at least one test name.

### Concepts it relied on

- **At-least-once delivery.** The request is sent before the attempt is recorded. A crash in between
  re-runs the job and the destination gets the event twice, with the same `webhook-id`. The shutdown
  test shows exactly that duplicate. [delivery guarantees](learning/webhooks-101.md#delivery-guarantees)
- **Compare-and-set status updates.** Fan-out flips `RECEIVED → FANNED_OUT` with the old status in the
  `WHERE`; every Delivery update has `status IN (PENDING, RETRYING)`. A second run, the failed listener
  and the sweeper can all race the processor and exactly one of them writes.
  [Delivery status](DATA-MODEL.md#delivery-status)
- **Backoff with full jitter, computed by the processor.** The delay is random in `[0, ceiling)`, with
  `Retry-After` as a capped floor for `429` and `503`. The processor stores it as `nextAttemptAt` and
  hands it to BullMQ inside `RetryableDeliveryError`.
  [backoff and jitter](learning/reliability-patterns.md#backoff-and-jitter), [retries](learning/bullmq-101.md#retries)
- **Stalled jobs and the two backstops.** A job whose worker died is re-run. One that cannot finish at
  all ends in BullMQ's failed set without the processor running, so the `failed` listener and the
  sweeper mark the Delivery `DEAD`. [stalled jobs](learning/bullmq-101.md#stalled-jobs)
- **The sweeper as a reconciler.** It compares Postgres ("should be in progress") with Redis ("has a
  job") and repairs the difference. `jobId` deduplication makes it safe to run blindly.
  [outbox-lite](learning/reliability-patterns.md#outbox-lite), [job IDs](learning/bullmq-101.md#job-ids)
- **IP pinning.** The hostname is resolved once, every address is checked, and the socket's `lookup`
  answers with the checked address, so DNS cannot change its answer between check and connect.
  [IP pinning](learning/ssrf-and-network-security.md#ip-pinning)

### Gotchas found during implementation

Unverified items (the table is also in [PLAN.md](PLAN.md#results)):

- **U8.** The worker's `failed` listener fires after every failed attempt. An `UnrecoverableError`
  fires it once with `attemptsMade` still below `attempts`, so the listener checks the error type too.
- **U9.** An `add` with the `jobId` of a completed or failed job is ignored until that job is removed.
- **U10.** `new Agent({ connect: { lookup } })` works in undici 8.12, including the `all: true` form.

Found on the way:

- **Pinning the first DNS answer broke `localhost` on Windows.** `localhost` resolves to `::1` first,
  the mock receiver listens on `127.0.0.1`, so every attempt was refused and the delivery went `DEAD`.
  The same would happen to any destination with A and AAAA records from a network without IPv6. Every
  address is still checked; the first IPv4 one is pinned. [ADR-0019](adr/0019-pin-ipv4-first.md).
- **`http://2130706433/` is `127.0.0.1` for the allowlist too.** The URL parser normalises the decimal
  form before our check, so with `127.0.0.1` on the test allowlist that URL is allowed. Correct, but it
  means SSRF tests must run with an empty allowlist, as production does.
- **BullMQ 6.7 fails an over-the-limit stalled job in two steps.** The stalled check flags the job and
  returns it to the queue; the worker that takes it next fails it with
  `job stalled more than allowable limit`. Also, `worker.pause()` stops that worker's stalled check.
  `QUEUES.md` and `bullmq-101.md` were corrected.
- **`worker.close(true)` after `close()` forces nothing.** It returns the first call's promise. When the
  25 s timeout wins, shutdown disconnects the Workers' Redis connection instead, so the locks expire.
  `QUEUES.md` and `bullmq-101.md` were corrected.
- **A clean shutdown logged "Redis connection closed; reconnecting".** ioredis emits `close` for an
  intentional `quit()` as well. The connection factory now stays quiet when the status is `end`.
- **A test raced the log.** The processor logs after it has committed and published, so the row said
  `SUCCEEDED` before the log line existed. It failed once in three full runs. Tests that read logs
  wait for the line.
- **Tests share one database, so an unscoped sweep delivers other files' rows.** `sweepOnce` takes an
  optional `tenantId`. The worker never sets it; tests always do.
- **Two clicks on "replay all" would send everything twice.** Both calls read the same `DEAD` rows
  before either inserted. Bulk replay now locks the destination row (`SELECT … FOR UPDATE`) inside its
  transaction; the second call waits and then finds nothing left. A test fires three calls at once.
- **A path id that is not a UUID would reach Postgres and come back as a `500`.** The controllers
  answer `404` before the query.
- **`Buffer.from(text, 'base64url')` never throws.** It skips invalid characters, so a cursor is
  accepted only if it decodes to a UUID and encodes back to the same text.

### Questions I should be able to answer

- **Why is Postgres the attempt counter and not `job.attemptsMade`?** A stall re-runs a job without
  increasing BullMQ's counter, and a Redis wipe resets it. `Delivery.attemptCount` survives both, so
  the attempt number, the `x-hdl-attempt` header and "retries exhausted" all come from the row.
- **What happens if the worker dies right after the HTTP request?** Nothing is recorded, the lock
  expires, the job is re-run as stalled, and the destination gets a duplicate with the same
  `webhook-id`. That is what at-least-once means; the receiver deduplicates on the id.
- **How can the processor, the failed listener and the sweeper all write a final status safely?**
  Each update carries `WHERE status IN ('PENDING','RETRYING')`. The first one wins; the others match
  no row and stop. A terminal Delivery is never written again.
- **How does the system recover from a Redis outage?** Ingestion keeps answering `202` because the
  Event is in Postgres. Every 15 s the sweeper looks for Events and Deliveries that should have a job
  and do not, and adds one. Measured in the demo: three webhooks delivered 42.5 s after Redis returned.
- **Why does replay create a new Delivery instead of resetting the old one?** History stays true (the
  row that says "DEAD after 5 attempts" keeps saying it), past metrics do not change, and the new job
  id is new, so BullMQ's "this job id already exists" rule cannot swallow the replay.
- **Why is the outbound timestamp the send time and not the event time?** Receivers reject timestamps
  older than about five minutes, and a retry can come hours after the event. The `webhook-id` stays
  the same on every attempt; the timestamp and signature are new each time.

### Deviations and follow-ups

- ADR written: [ADR-0019](adr/0019-pin-ipv4-first.md), status `Proposed`. It changes which checked
  address is pinned and needs the lead's confirmation.
- Checklist items whose HTTP endpoint is Day 3 are tested one level down today, and say so in the test
  name: `SEC-SSRF-11` and AC9.1 (`validateDestinationUrl`, not the `422`), `SEC-ENC-06` (rows written
  as the seed writes them, not through `POST /api/v1/destinations`), `SEC-AUTH-04` (every `/api/v1`
  route that exists; the stream route does not exist yet), `SEC-AUTH-05` (the subscriber, not the SSE
  endpoint). Day 3 adds the endpoint-level tests.
- `SEC-LIM-04` is two tests, one per process (worker and api). One test over a full
  ingest → deliver cycle needs both processes and belongs to the Day 4 end-to-end tests.
- "`Ctrl+C` during a delivery finishes the attempt" is tested through the exported `shutdown()`
  that the signal handler calls. A real `Ctrl+C` keypress in a terminal was not automated.
- The Day 2 demo checkpoint was run against the built api and worker with the demo backoff profile:
  all six steps passed.
- Coverage: `core` 91 % lines (unit tests, threshold enforced), `worker` 97 % lines (integration).
  Thresholds for `worker` and `api` are enforced on Day 4.
- A `POST` to a replay endpoint with `Content-Type: application/json` and an empty body is answered
  `400` by Fastify's parser. Send no content type, or `{}`.

## 2026-12-01 — Management API and dashboard (Day 3)

### What was built

- **`apps/api`, the rest of the contract**: `sources/`, `destinations/` and `connections/` (CRUD;
  rotate-secret; create-time SSRF check with `422`; secrets encrypted and shown once), `metrics/`
  (summary and time series with the `DATA-MODEL.md` SQL through `$queryRaw`), `stream/` (`GET
  /api/v1/stream` with `@Sse()`: one shared Redis subscriber, a ping every 15 s, `503` when Redis does
  not confirm the subscription). `/api/v1` routes get a 64 KiB body limit (`common/limits.ts`).
- **`packages/shared/src/filter/match.ts`**: `buildFilterInput` and `testFilter`, moved out of the
  worker so fan-out and the dashboard's filter tester run the same function.
- **`apps/web`**: Next.js 16 as a client-side app with TanStack Query and Tailwind. `lib/api.ts` (typed
  client), `lib/auth.tsx` (key screen, `sessionStorage`), `lib/sse-client.ts` and `lib/stream.tsx`
  (fetch-based SSE, reconnect, invalidation), and the pages: events, event detail with the attempts
  timeline, live activity, dead letter with replay and replay-all, metrics, sources, destinations,
  connections, filter tester.
- **Tests**: `crud.int.test.ts`, `metrics.int.test.ts` (exact rate, percentiles and buckets from known
  rows), `stream.int.test.ts` (SEC-AUTH-04 and SEC-AUTH-05 over HTTP, NFR5, shared subscription),
  tenant isolation for every CRUD route in `auth.int.test.ts`. 679 unit and 267 integration tests.
- **Docs**: [ADR-0020](adr/0020-generated-source-secret-shown-once.md),
  [ADR-0021](adr/0021-dashboard-stack.md), `openapi.yaml` (`SourceCreated`, the stream's `id:` lines
  and `503`), `SECURITY.md` (how input is validated). `send-webhook` gained `--type` and `--amount`.

### Concepts it relied on

- **Server-Sent Events and keep-alive.** One long HTTP response in `text/event-stream` format; the
  server writes `event:`/`data:` blocks as things happen and a `: ping` comment every 15 s so proxies
  do not close an idle connection. [Server-Sent Events](learning/reliability-patterns.md#server-sent-events)
- **Reading SSE with `fetch`.** `EventSource` cannot send an `Authorization` header, so the dashboard
  reads the body as a stream and splits it with `eventsource-parser`. Reconnect, backoff and the
  "refetch everything after a reconnect" rule are ours to write. [ADR-0011](adr/0011-live-stream.md)
- **Reference-counted pub/sub.** One Redis connection subscribes to `hdl:stream:{tenantId}` when a
  tenant's first browser tab connects and unsubscribes when its last one leaves; the tenant comes
  from the API key, so a tab can only hear its own tenant. [Redis pub/sub](learning/bullmq-101.md#redis-pubsub)
- **Cache invalidation as the live-update mechanism.** A stream message does not carry the new data;
  it marks TanStack Query keys stale, and the visible queries refetch from Postgres.
  [ADR-0021](adr/0021-dashboard-stack.md)
- **Ordered-set aggregates.** `percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs")` sorts the
  group and interpolates, so p95 of 10, 20, 30, 40 ms is 38.5 ms, not one of the values.
  [metrics queries](DATA-MODEL.md#dashboard-metrics-queries)

### Gotchas found during implementation

- **NestJS 12 `@Sse()` works on Fastify, CORS headers included.** It copies the reply's headers
  (CORS, `x-request-id`) onto the raw response, supports comment-only messages for the ping, and hands
  an async handler an `AbortSignal` (`@SseSignal()`) that fires on every way the stream ends. It also
  adds an `id:` line to each message; `openapi.yaml` now says so.
- **The headers go out with the first message.** `fetch()` waits for them, so the stream sends one
  ping immediately instead of after 15 s.
- **ioredis 6 never settles a command that waits for a reconnect, even after `disconnect()`.** With
  Redis down, `disconnect()` during the reconnect wait clears the timer but leaves the status at
  `reconnecting` and the queued `UNSUBSCRIBE` pending forever, so `app.close()` hung. Shutdown now
  gives the unsubscribe one second.
- **A server that generates a secret must show it.** `openapi.yaml` said a generated source secret is
  never returned, which made it unusable. It is now returned once ([ADR-0020](adr/0020-generated-source-secret-shown-once.md)).
  A non-`whsec_` secret for `standard-webhooks` used to be accepted and fail every webhook with `500`;
  it is now a `400`.
- **`null` in a Prisma `Json?` column needs `Prisma.DbNull`.** A plain `null` does not type-check,
  because Prisma cannot tell SQL `NULL` from the JSON value `null`.
- **`$queryRaw` returns `bigint` for `count(*)` and `Decimal` for `numeric`.** The queries cast with
  `::int` and `::float8` so the response has plain numbers.
- **The body limit is per route.** Fastify's `onRoute` hook sets `bodyLimit` on `/api/v1` routes as
  NestJS registers them, so the hook must be added before `app.init()`.
- **Next.js reads `.env` from `apps/web`, not from the repository root**, and pages may export only
  what Next.js expects (a helper exported from a page breaks the build), so shared helpers live in `src/lib`.

### Questions I should be able to answer

- **Why does the browser read the stream with `fetch` instead of `EventSource`?** `EventSource` cannot
  send headers, and putting the API key in the URL leaks it into logs and history. `fetch` sends the
  header and gives us the body as a stream.
- **What happens to stream messages while a tab is reconnecting?** They are lost: pub/sub keeps
  nothing. On reconnect the dashboard refetches every query, and Postgres has the truth.
- **How is one tenant kept from hearing another's stream?** The channel name contains the tenant id
  and the tenant id comes from the API key, never from the request. A test opens two tenants' streams
  and checks each sees only its own messages.
- **Why is the success rate computed over completed deliveries only?** `PENDING` and `RETRYING`
  deliveries have no outcome yet; counting them would make the rate drop during every retry storm.
- **Why does a connection create check that the source and destination belong to the caller?**
  Otherwise a tenant could route its events to another tenant's destination by guessing an id.
- **What does the `422` on a destination URL protect, if the worker checks again anyway?** It
  catches mistakes early. The worker's check is the one that matters, because DNS can change.

### Deviations and follow-ups

- Nothing from the cut list was cut.
- Verified in a real browser against the running api, worker and mock receiver, with the demo backoff
  profile: key screen; a new event appeared in the list 1.8 s after starting `pnpm send-webhook`
  (script start-up included); attempts timeline; failing receiver → `RETRYING` → `DEAD` → Replay →
  new delivery `SUCCEEDED`; destination and connection created in the UI; an invalid filter shown
  inline with paths; the filter tester's "match" on a stored event; matching (250) and non-matching
  (50) webhooks delivered and filtered; metrics page; dead-letter replay-all (0 created, both
  already replayed); live view; reconnect after restarting the api.
- Not verified in the browser: rotate-secret, delete buttons, and the filter tester's "paste" mode.
  The endpoints behind them have integration tests.
- The dashboard has no automated tests, as TESTING.md assigns (coverage target: none).
- ADR-0020 and ADR-0021 are `Proposed`.

## 2026-12-03 — Tests, numbers, images, CI and deployment config (Day 4)

### What was built

- **End-to-end tests** (`apps/api/test/pipeline.e2e.test.ts`): E2E-1 (signed webhook → filter match →
  byte-identical delivery with `webhook-id` = event id and a valid signature → three lifecycle messages on
  the stream within 2 s, NFR5; plus the filtered case) and E2E-2 (always-failing receiver → four attempts
  inside the schedule ceilings → `DEAD` → replay with the same `webhook-id`; replaying a `RETRYING`
  delivery is a `409`). The api runs in process; the worker runs as a real child process.
- **Resilience tests** (`resilience.e2e.test.ts`): NFR2 (`SIGKILL` the worker with 20 deliveries in
  flight, a new worker finishes all 20), NFR3 (retry schedule bounded), NFR4 (Redis cut off through a TCP
  proxy while webhooks arrive: all `202`, all delivered after it comes back). Each was checked to fail
  with the behaviour it protects switched off.
- **Coverage thresholds** for api (lines 75 / branches 65) and worker (80 / 70), on top of the existing
  core and shared ones. Measured: api 96.8 / 86.9, worker 97.1 / 90.4.
- **`pnpm loadtest`** (`tools/loadtest`, autocannon): NFR1 measured at p95 **18.08 ms** (p50 12.87,
  p99 26.33, 736 req/s, 0 non-2xx) on the lead's laptop. Numbers and machine in the README.
- **Images and compose**: multi-stage `Dockerfile`s for api (with a `seed` target) and worker built with
  `pnpm deploy --prod`, non-root, exec-form `CMD`; `docker compose --profile full up` runs migrate, seed,
  api and worker in containers ([ADR-0023](adr/0023-container-images.md)).
- **CI** (`.github/workflows/ci.yml`): checks, integration with Postgres and Redis service containers,
  and image builds. Green on the PR.
- **Deployment config, not deployed**: `render.yaml` for the $7 option, `apps/web/vercel.json`,
  `pnpm smoke-test` ([ADR-0024](adr/0024-render-blueprint.md)).
- **README** (quickstart, numbers, testing, deployment, costs), MIT `LICENSE`,
  [ADR-0022](adr/0022-e2e-tests-own-database.md) for the e2e isolation.
- **Fix**: the dev worker runs with `node --watch` instead of `tsx watch`, which hung on Windows.

### Concepts it relied on

- **Stalled jobs are the crash recovery.** A killed worker stops renewing its job locks; after
  `lockDuration` BullMQ's stalled-job check moves the jobs back to waiting and another worker runs them.
  The test shortens the lock to 4 s so it finishes in seconds. [Stalled jobs](learning/bullmq-101.md#stalled-jobs)
- **At-least-once means the crash test allows duplicates.** A job killed mid-request may already have
  reached the receiver, so NFR2 asserts every delivery `SUCCEEDED`, not that each arrived exactly once.
  [ADR-0005](adr/0005-at-least-once-delivery.md)
- **Simulating an outage without touching shared infrastructure.** A small TCP proxy sits between the
  api and Redis; `cut()` destroys its sockets and refuses new ones, which looks like Redis going away,
  while the developer's own Redis keeps running. `SIGKILL` is used for the crash because it is forceful
  on both Windows and Linux. [ADR-0022](adr/0022-e2e-tests-own-database.md)
- **Exact percentiles from raw samples.** Nearest-rank p95 over every response time, instead of a
  histogram bucket. A 20 ms target with a p95 of 18 ms leaves no room for a rounded estimate.
- **`pnpm deploy`** copies one workspace and its production dependencies into a folder with real files
  instead of symlinks, which is what a small runtime image needs. [ADR-0023](adr/0023-container-images.md)

### Gotchas found during implementation

- **autocannon 9 does not report p95** (U11): it has p90 and p97.5. The script records each response
  time from the `response` event and computes the exact p95 itself.
- **`pnpm deploy` copies only the package's `files`** (here `dist/`), so Prisma's schema, migrations and
  config had to be copied into the api image by hand.
- **Render runs `preDeployCommand` only on paid services.** In the $7 option the api is free, so its
  container runs the migrations before starting Node.
- **The real worker's sweeper scans every tenant.** Running it against the integration database would
  re-enqueue other tests' events, so the e2e tests have their own database and Redis index.
- **`tsx watch` hung the worker under `pnpm dev` on Windows**: 0 % CPU, no Redis connection, no log
  line. It only happened when stdin was an inherited pipe, as under Turborepo. `node --watch` with
  `--import tsx` does not have the problem. Found by following the README in a fresh clone.
- **A YAML anchor must be defined before it is used.** The shared `x-app-environment` block moved to the
  top of `docker-compose.yml`.
- **`docker compose up -d` returns before Postgres accepts connections.** The quickstart uses `--wait`,
  so `pnpm db:migrate` does not race the container start.
- **Git Bash rewrites `/app/...` arguments into Windows paths** when calling `docker run`;
  `MSYS_NO_PATHCONV=1` turns that off. PowerShell is not affected.
- **`next dev` writes `apps/web/AGENTS.md`**; it is now ignored by git.

### Questions I should be able to answer

- **How does the crash test prove nothing is lost?** It kills the worker with `SIGKILL` (no shutdown
  hook runs) while 20 deliveries are in flight, starts a new worker, and waits until all 20 are
  `SUCCEEDED`. With stalled-job recovery switched off, the test fails.
- **Why does the outage test use a proxy instead of stopping Redis?** Stopping the container would break
  every other test and the developer's own stack, and `docker` commands differ between local and CI. A
  proxy can cut and restore one connection path in milliseconds, the same way on every platform.
- **What did you measure for NFR1, and how?** p95 18.08 ms at 10 connections for 30 s after a 5 s warm-up,
  1 KiB signed bodies, api running natively, Postgres and Redis in Docker. Durability was not relaxed.
- **Why do the e2e tests use their own database?** The worker is a real process, and its sweeper looks at
  all tenants. Sharing a database with the integration tests would let it pick up their events.
- **How are migrations run in production?** On a paid api, as Render's pre-deploy command. On the free
  api of the $7 option, in the container's start command before Node starts; a failed migration keeps
  the old version serving.
- **What does the demo cost?** About $7 a month (paid worker only), $14 with a paid api, $30 with paid
  Postgres and Key Value. Prices read from render.com on 2026-12-03.

### Deviations and follow-ups

- **Not deployed.** Deployment needs the lead's Render and Vercel accounts and a budget decision (open
  question 1). `render.yaml` has not been validated by Render; the Vercel build ran locally only. SSE on
  Render (ADR-0011) is still unverified.
- No screenshots or GIF in the README.
- The docs-vs-code check found two acceptance criteria without a test named after them; AC2.4 (timing-safe
  compare) and AC15.3 (log fields) now are, and the AC15.3 test also checks that pipeline logs carry
  `tenantId` and `eventId`. AC14.x is checked by the demo, as the plan says. Stale `UNVERIFIED` notes in
  ADR-0011, ADR-0016 and ADR-0017 are annotated with what was found.
- ADR-0022, ADR-0023 and ADR-0024 are `Proposed`.
