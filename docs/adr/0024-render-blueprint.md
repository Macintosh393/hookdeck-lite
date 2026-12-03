# ADR-0024: Render Blueprint details, verified prices, and migrations on a free api

- **Status**: Proposed
- **Date**: 2026-12-03
- **Deciders**: Day 4 implementation session (for the human lead to confirm; cost is open question 1)

## Context

[ADR-0016](0016-deployment.md) chose Render and left prices and some platform behaviour `UNVERIFIED`. They
were read from render.com on 2026-12-03 (pricing, Blueprint spec, free tier, Key Value, deploys,
compute plans):

| Item | Fact |
|---|---|
| Web service or background worker, cheapest paid | `0.5c-512mb` (legacy name `starter`), $7/month |
| Background worker on the free plan | Not available |
| Free web service | Sleeps after 15 minutes without inbound traffic, about one minute to wake. 750 instance hours a month per workspace |
| `preDeployCommand` | **Paid web services, private services and workers only.** Not on a free web service |
| Postgres, free | 1 GB, deleted 30 days after creation plus a 14-day grace period, no backups |
| Postgres, cheapest paid | `0.1c-256mb`, $6/month |
| Postgres version | Default for new databases is 18. `postgresMajorVersion` sets it and cannot change later |
| Key Value | Valkey 8. Free: 25 MB, no persistence. Cheapest paid: `256mb`, $10/month. `maxmemoryPolicy: noeviction` supported; `ipAllowList` required |
| Shutdown | `SIGTERM`, then `SIGKILL` after `maxShutdownDelaySeconds` (default 30, up to 300) |
| Long responses | Not documented under /docs. A Render help article states responses may take up to 100 minutes; WebSockets have no maximum duration. SSE is not mentioned |

The budget options of ADR-0016 hold: about **$7**, **$14** or **$30** a month. But ADR-0016 runs the
migrations as the api's pre-deploy command, and in the $7 option the api is free, where pre-deploy
commands do not exist.

## Decision

- `render.yaml` describes the **$7 option** (the plan's default): paid worker; free api, Postgres, Key
  Value and mock receiver; region Frankfurt.
- On the free api, migrations run in the container's start command before Node starts:
  `sh -c "npm --prefix /app/database run db:migrate && exec node dist/main.js"`. The `preDeployCommand`
  line is in the file, commented out. Moving to the $14 option means setting the api's plan to
  `0.5c-512mb`, deleting `dockerCommand`, and uncommenting `preDeployCommand`.
- Postgres is pinned to major version 17, what development and CI run.
- `SECRETS_MASTER_KEY` and `CORS_ORIGINS` are `sync: false`: entered once in the dashboard, never in the
  repository. The key must be identical on the api and the worker, so `generateValue` (one value per
  service) is not used.
- `SSRF_ALLOWLIST` is not set anywhere in production. The worker uses the demo backoff profile so a failing
  demo delivery goes `DEAD` in seconds. The api gets the profile's `DELIVERY_MAX_ATTEMPTS` too, because it
  sets `maxAttempts` on the deliveries a replay creates.
- The dashboard is a Vercel project with root directory `apps/web`; `apps/web/vercel.json` builds it with
  Turborepo so `@hdl/shared` is compiled first. `NEXT_PUBLIC_API_URL` is set in the Vercel project.
- `pnpm smoke-test --url <api> --api-key <key>` checks a deployment: probes, API key, one webhook to
  `SUCCEEDED`. It waits up to 90 s for a sleeping free api to wake.

## Alternatives considered

| Option | Why not |
|---|---|
| Pay for the api ($14) to keep `preDeployCommand` | The better setup, and one edit away. Not chosen by default because the lead's budget question is open |
| Run migrations from the worker's pre-deploy command | The worker image has no migration tooling; adding it costs about 380 MB on a second image |
| Run migrations by hand from a laptop | Needs the database exposed to the internet and is easy to forget |
| `generateValue: true` for `SECRETS_MASTER_KEY` | Generates a different value per service; the worker could not decrypt what the api encrypted |

## Consequences

- On the free api, a failed migration stops the new container before it listens. Render then keeps the
  previous version serving, because the new one never passes its health check. A migration that is
  incompatible with the running code is still possible in that window, as with any pre-deploy step.
- If the api is ever scaled beyond one instance, start-time migrations would race. Scaling needs a paid
  plan, which is also when `preDeployCommand` becomes available: switch then.
- The free Postgres is deleted after 30 days. The demo needs either a paid database ($6) or re-creating it.
- Free Key Value keeps no data across restarts. The sweeper rebuilds lost jobs from Postgres
  ([ADR-0004](0004-ingestion-durability.md)), with possible duplicate deliveries.

## What I should be able to explain

**Q: Why do migrations run at container start on Render instead of as a pre-deploy step?**
A: Render only offers pre-deploy commands on paid services, and the $7 setup keeps the api free. With a
single instance nothing can race, and a failed migration keeps the old version live. On a paid api it
moves to `preDeployCommand`, a one-line change.

**Q: What does the cheapest public demo cost, and what does it give up?**
A: About $7 a month: only the worker is paid. The api sleeps after 15 idle minutes, the database expires
after 30 days, and Key Value loses its data on restart.
