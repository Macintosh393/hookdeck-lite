# ADR-0022: End-to-end tests run the real worker process against a database of their own

- **Status**: Proposed
- **Date**: 2026-12-03
- **Deciders**: Day 4 implementation session (for the human lead to confirm)

## Context

The end-to-end and resilience tests ([TESTING.md](../TESTING.md#end-to-end-tests)) must exercise the api
and the worker together. Two of them, the crash test (NFR2) and the Redis outage (NFR4), only mean
something if the worker is a separate process that can be killed or cut off.

The integration tests isolate by tenant and by BullMQ prefix in the shared `hookdeck_test` database, and
their in-process workers scope the sweeper to one tenant (`sweepTenantId`). A worker started from
`src/main.ts` has no such option: its sweeper scans every tenant. Started against `hookdeck_test`, it would
pick up rows the integration tests leave in `RECEIVED`, `PENDING` or `RETRYING` and deliver them from its
own queue prefix, changing what those tests assert on.

[ADR-0014](0014-testing-strategy.md) assumed the outage test would stop the shared Redis container and run
alone. That would break every other test file running at the time.

## Decision

- The e2e and resilience tests live in `apps/api/test/*.e2e.test.ts` and form a second Vitest project of
  the api's integration config, run by the same `pnpm test:integration`.
- The api is built in the test process and listens on a free port. The worker runs as a child process
  with `node --import tsx` from `apps/worker`: `src/main.ts` for most tests, and
  `test/crash-test-worker.ts` (the same `startWorker` with a 4 s lock) for the crash test.
- The project uses a database and a Redis index of its own, `hookdeck_e2e` and index 2, derived from the
  integration URLs. Its global setup creates the database if it is missing, migrates it, deletes every
  tenant, and flushes the index.
- Its files run one at a time (`fileParallelism: false`), after the integration project (`groupOrder: 1`).
- A Redis outage is simulated with a TCP proxy between the processes and Redis, which the test cuts and
  restores. The Redis container is never stopped.

## Alternatives considered

| Option | Why not |
|---|---|
| Add a tenant-scope setting for the sweeper, read from the environment | A production setting whose only purpose is tests, and the e2e worker would no longer be the production configuration |
| Run the worker inside the test process, as the integration tests do | Cannot be killed mid-request; a crash test needs a process boundary |
| Run e2e after all integration tests of every workspace (a separate Turborepo task) | Still shares `hookdeck_test` with leftover rows, and serialises CI for no isolation gain |
| `docker compose stop redis` for NFR4 | Breaks the other test files, differs between local and CI (service containers cannot be stopped from a step), and needs Docker access from the test |
| Testcontainers for the e2e run | Rejected in ADR-0014 for startup cost on Windows; still applies |

## Consequences

- The e2e tests prove the production entry point starts, connects, and runs the sweeper unscoped.
- One more database exists on the developer's Postgres. It is created on first run, so no change to the
  compose init script is needed, and CI needs no extra variables.
- The e2e run adds about 35 seconds to `pnpm test:integration`, because its files run serially.
- Coverage is not collected from the child worker process. The worker's coverage comes from its own
  integration tests.

## What I should be able to explain

**Q: Why does the e2e run need its own database when everything else shares one?**
A: Every other test scopes itself to its tenant. The real worker's sweeper does not: it repairs stuck
work for every tenant, which is what it must do in production. In a shared database it would deliver
other tests' rows.

**Q: How do you simulate Redis going down without stopping Redis?**
A: The api and the worker connect through a small TCP proxy in the test. Cutting it destroys every
connection and stops listening, which is what a client sees when Redis dies. Restoring it lets ioredis
reconnect by itself.
