# hookdeck-lite

An open-source, self-hostable webhook gateway. Point your providers at it, and it verifies each webhook,
acknowledges it in milliseconds, then filters, routes, delivers, retries, and replays it to your endpoints.
A dashboard shows every event and delivery attempt live.

[![CI](https://github.com/Macintosh393/hookdeck-lite/actions/workflows/ci.yml/badge.svg)](https://github.com/Macintosh393/hookdeck-lite/actions/workflows/ci.yml)

Built in four days, docs first: a PRD, an architecture, 24 ADRs, and a security checklist were written
before the first line of code, and every acceptance criterion and checklist item has a test named after it.

## Features

- **Fast, durable ingestion.** `POST /in/{sourceSlug}` verifies the signature, stores the event in Postgres,
  and returns `202`. A sweeper recovers events if the queue was unreachable.
- **Signature verification.** Standard Webhooks, generic HMAC-SHA256 with a configurable header, or none.
- **Routing with filters.** One event fans out to every matching connection. Filters are a small JSON DSL.
- **Reliable delivery.** At-least-once, exponential backoff with full jitter, `Retry-After` support,
  and a stable `webhook-id` so receivers can deduplicate.
- **Dead letters and replay.** Exhausted deliveries become `DEAD`. Replay one, or all for a destination.
  Replay never rewrites history.
- **Signed outbound requests** following the Standard Webhooks spec.
- **SSRF protection** with DNS resolution checks and IP pinning.
- **Per-tenant rate limiting** with an atomic Redis Lua script.
- **Live dashboard** over Server-Sent Events: events, attempts timeline, metrics, replay, filter tester.

## Architecture

```mermaid
flowchart LR
  P["Webhook provider"] -->|"POST /in/{sourceSlug}"| API["api<br/>NestJS + Fastify"]
  API -->|"insert Event"| PG[("Postgres<br/>source of truth")]
  API -->|"enqueue fanout job"| R[("Redis<br/>BullMQ queues, rate limits, pub/sub")]
  R --> W["worker<br/>BullMQ processors + sweeper"]
  W -->|"Deliveries, attempts"| PG
  W -->|"signed POST"| D["Subscriber endpoints"]
  W -->|"publish lifecycle"| R
  R -->|"subscribe"| API
  API -->|"SSE /api/v1/stream"| WEB["web<br/>Next.js dashboard"]
  WEB -->|"REST /api/v1"| API
```

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quickstart

You need Node.js 24, Docker (Docker Desktop on Windows or macOS), and Git. pnpm comes through Corepack.
Every command works the same in PowerShell, bash, and zsh.

```
git clone https://github.com/Macintosh393/hookdeck-lite.git
cd hookdeck-lite
corepack enable                       # provides the pnpm version pinned in package.json
pnpm install
pnpm setup:env                        # creates .env with a fresh SECRETS_MASTER_KEY
docker compose up -d --wait           # Postgres, Redis, and the mock receiver on port 4000
pnpm db:migrate
pnpm db:seed                          # demo tenant, source, destination, connection, API key
pnpm dev                              # api :3001, worker, dashboard :3000. Leave it running
```

In a second terminal:

```
pnpm send-webhook                     # 202 {"id": "...", "status": "accepted"}
```

Open http://localhost:3000 and paste the API key printed by `pnpm db:seed` (`SEED_API_KEY` in `.env`).
The event is there, fanned out to the mock receiver, with its delivery attempt. Then try:

```
pnpm send-webhook --same-id           # 202 {"status": "duplicate"}: deduplicated by webhook-id
pnpm send-webhook --bad-signature     # 401 INVALID_SIGNATURE
pnpm send-webhook --type order.updated  # filtered if the connection has a filter on type
```

To watch a retry and a dead letter, make the receiver fail and send again:

```
# PowerShell
Invoke-RestMethod -Method Put -Uri http://localhost:4000/__control/buckets/demo -ContentType application/json -Body '{"default":{"status":503}}'
# bash / zsh
curl -X PUT http://localhost:4000/__control/buckets/demo -H 'content-type: application/json' -d '{"default":{"status":503}}'

pnpm send-webhook
```

The delivery goes `RETRYING`, then `DEAD`, live in the dashboard. Set the scenario back to `200`, open the
dead-letter view, and press Replay. (With the default settings the retries span hours; for a demo, copy
the demo backoff profile from [QUEUES.md](docs/QUEUES.md#worked-delay-table) into `.env`:
`BACKOFF_BASE_MS=1000`, `BACKOFF_CAP_MS=10000`, `DELIVERY_MAX_ATTEMPTS=5`.)

### Everything in containers

```
docker compose --profile full up -d --build
```

Builds the production images and runs migrations, the seed, the api on port 3001, and the worker, all in
containers, with the demo backoff profile. Stop `pnpm dev` first: both use port 3001. Run `pnpm db:seed` on
the host before going back to `pnpm dev`, because the container seed points the demo destination at the
`mock-receiver` container.

## Performance

Ingestion ACK latency (NFR1: p95 < 20 ms), measured with `pnpm loadtest` under the
[NFR1 conditions](docs/PRD.md#nfr1-measurement-conditions): the api running natively with
`NODE_ENV=production` and `LOG_LEVEL=warn`, Postgres and Redis in Docker Desktop, the worker delivering
to the mock receiver at the same time, 10 connections, a 5 s warm-up, then 30 s measured. Every request
is a 1 KiB JSON body with a fresh `webhook-id` and a valid Standard Webhooks signature, so each one is
verified, rate limited, inserted into Postgres, and enqueued before the `202`.

| Date | p50 | p95 | p99 | Requests/s | Non-2xx | Machine |
|---|---|---|---|---|---|---|
| 2026-12-03 | 12.87 ms | **18.08 ms** | 26.33 ms | 736 | 0 | AMD Ryzen 5 5600H (12 logical cores), 14 GiB RAM, Windows 11 Home 10.0.26300, Node 24.22.1 |

**NFR1 passes, with little margin.** A first run the same night gave p95 18.62 ms. The p95 is exact,
computed by the script from every response time; autocannon itself reports p90 and p97.5 (here 20 ms)
but not p95. Raw output: [tools/loadtest/results](tools/loadtest/results/2026-12-03-windows-laptop.txt).

Where the time goes: each request does an HMAC check, a Redis Lua call (rate limit), a Postgres
`INSERT` with a synchronous commit, and a BullMQ `add`, in sequence. Postgres and Redis sit behind Docker
Desktop's virtual network on Windows, which adds a hop to both. Durability was not traded for speed:
no asynchronous commit, no skipped insert ([ADR-0004](docs/adr/0004-ingestion-durability.md)).

## Testing

| Command | What runs | Needs |
|---|---|---|
| `pnpm test` | 682 unit tests: filter engine, backoff, classification, HMAC, encryption, SSRF checks | Nothing |
| `pnpm test:integration` | 269 integration tests against real Postgres and Redis, then 7 end-to-end and resilience tests (plus the unit tests again, for coverage) | `docker compose up -d postgres redis` |

The end-to-end tests run the api and the worker as separate processes and drive them only over HTTP:
the happy path with a filter, and failure → `DEAD` → replay. The resilience tests kill the worker with
20 deliveries in flight (NFR2), cut Redis off while webhooks arrive (NFR4), and bound the retry schedule
(NFR3). Coverage thresholds are enforced in CI:

| Workspace | Lines | Branches | Target (lines / branches) |
|---|---|---|---|
| `packages/shared` | 100 % | 99.4 % | 95 / 90 |
| `packages/core` | 91.2 % | 89.6 % | 90 / 85 |
| `apps/worker` | 97.1 % | 89.8 % | 80 / 70 |
| `apps/api` | 96.8 % | 86.9 % | 75 / 65 |

Every `AC` id in the [PRD](docs/PRD.md) and every `SEC` id in the
[security checklist](docs/SECURITY.md#security-test-checklist) appears in a test name. Search for the id
to find its test. Strategy: [docs/TESTING.md](docs/TESTING.md).

## Deployment

[`render.yaml`](render.yaml) is a Render Blueprint for the api, the worker, Postgres, Key Value (with
`noeviction`), and the mock receiver as a public demo destination. The dashboard deploys to Vercel with
`apps/web` as the root directory and `NEXT_PUBLIC_API_URL` set to the api's URL.

| Option | Monthly cost | What you get |
|---|---|---|
| As committed | about $7 | Paid worker. Free api (sleeps after 15 idle minutes), free Postgres (deleted after 30 days), free Key Value (no persistence) |
| Paid api | about $14 | No cold starts; migrations as a pre-deploy step |
| Paid everything | about $30 | Also a persistent Postgres ($6) and Key Value ($10) |

Prices were read from render.com on 2026-12-03 ([ADR-0024](docs/adr/0024-render-blueprint.md)). After a
deploy, seed the demo tenant from your machine (`MOCK_RECEIVER_URL` set to the receiver's public URL) and
check it with `pnpm smoke-test --url <api url> --api-key <key>`.

## Documentation

## Repository layout

```
apps/api            NestJS on Fastify: ingestion, management REST API, SSE stream
apps/worker         Plain TypeScript + BullMQ: fan-out, delivery, sweeper
apps/web            Next.js dashboard
packages/shared     Browser-safe: types, Zod schemas, filter engine
packages/database   Prisma schema, migrations, seed, client
packages/core       Node-only: queues, backoff, HMAC, encryption, SSRF-safe HTTP client, rate limiter
tools/mock-receiver Configurable "chaos" endpoint for demos and tests
tools/loadtest      autocannon script for ingestion latency (NFR1)
scripts/            setup-env, send-webhook, smoke-test
render.yaml         Render Blueprint; apps/web/vercel.json for the dashboard
docs/               Specs, ADRs, learning material
prompts/            The prompts that drove the build
```

## How this was built

This project was AI-orchestrated. A human lead set the requirements, made the architectural decisions,
and reviewed every change. An AI agent wrote the documentation first, then the code, one day-sized
session at a time.

- Every decision is recorded as an ADR in [docs/adr/](docs/adr/), each with the alternatives that were rejected.
- The prompts that drove each session are kept in [prompts/](prompts/).
- The lead's notes on what each milestone taught are in [docs/LEARNING-LOG.md](docs/LEARNING-LOG.md).
- `// LEARN:` comments in the code mark every place a non-obvious concept is used and link to its explanation.

The process in numbers: four sessions, one per day, each started from the kickoff prompt in
[docs/PLAN.md](docs/PLAN.md) and ended with every check green and a learning-log entry. When the docs and
reality disagreed (a library API, a platform limit, a price), the session stopped to fix the doc or wrote an
ADR rather than quietly deviating. Twelve facts the docs session could not confirm were marked
`UNVERIFIED` and checked against the installed packages or the vendor's documentation
([PLAN.md](docs/PLAN.md#results)).

## License

[MIT](LICENSE)
