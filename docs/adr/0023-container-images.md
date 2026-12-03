# ADR-0023: Container images built with `pnpm deploy`, migrations inside the api image

- **Status**: Proposed
- **Date**: 2026-12-03
- **Deciders**: Day 4 implementation session (for the human lead to confirm)

## Context

[ADR-0016](0016-deployment.md) deploys the api and the worker as Docker images on Render, with the
migrations as the api's pre-deploy command. Render runs a pre-deploy command inside the service's own
image, so whatever runs `prisma migrate deploy` must be in the api image.

In a pnpm workspace, `node_modules` are symlinks into a shared store, and the apps import the workspace
packages (`@hdl/core`, `@hdl/database`, `@hdl/shared`) from their compiled `dist`. An image needs real
files, only one app's dependencies, and no dev tooling.

The Prisma CLI is a dev dependency of `@hdl/database` and brings a large dependency tree (Studio, an
embedded Postgres for `prisma dev`, the schema engine): about 380 MB installed.

The demo seed needs to point its destinations at wherever the worker can reach the mock receiver:
`localhost` on the host, the service name in compose, a public URL in the deployment.

## Decision

- `apps/api/Dockerfile` and `apps/worker/Dockerfile`, build context the repository root, two stages:
  - **build**: `node:24-alpine`, `corepack enable`, `pnpm install --frozen-lockfile --filter "<app>..."`,
    `pnpm turbo run build --filter=<app>`, then `pnpm --filter <app> deploy --prod /out`.
  - **run**: `node:24-alpine`, `NODE_ENV=production`, the deployed folder only, `USER node`, exec-form
    `CMD ["node", "dist/main.js"]`.
- The api image also contains `/app/database`: `@hdl/database` deployed **with** its dev dependencies (the
  Prisma CLI), plus `prisma/` and `prisma7.config.ts`. The pre-deploy command is
  `npm --prefix /app/database run db:migrate`.
- The api Dockerfile has a third target, `seed`, built from the build stage, that migrates and seeds.
  Only the compose `full` profile uses it; it is never deployed.
- A new optional variable, `MOCK_RECEIVER_URL`, tells the seed where the demo destinations point. Unset,
  it is `http://localhost:<MOCK_RECEIVER_PORT>` as before.
- `docker compose --profile full up -d --build` runs seed, api, worker, Postgres, Redis and the mock
  receiver, with the demo backoff profile and `SSRF_ALLOWLIST=mock-receiver`. The api gets the allowlist
  and `DELIVERY_MAX_ATTEMPTS` as well as the worker, because it checks destination URLs and creates
  replays.

## Alternatives considered

| Option | Why not |
|---|---|
| A separate migration image or job | Render's pre-deploy command runs in the service's image; a second image would need a second service or a manual step on each deploy |
| Run migrations when the api starts | Two api instances would race, and every restart runs the migration again, so one that fails stops the api from starting instead of failing only the deploy. Not chosen where a pre-deploy command exists. The free api of the $7 option has none and runs one instance, so it does this anyway ([ADR-0024](0024-render-blueprint.md)) |
| Make `prisma` a production dependency of `@hdl/database` | It would land in the worker image too, which never migrates |
| `npm install prisma@7.10.1` in the run stage | Bypasses the lockfile; the version could drift from the one the client was generated with |
| `turbo prune --docker` | Better layer caching for dependency installs, at the cost of a more complex Dockerfile. Worth it if CI builds images often; it does not today |
| `node:24-slim` (Debian) | Larger base; Alpine works with Prisma 7, whose client has no native query engine, and the schema engine ships a musl build |

## Consequences

- The api image is about 930 MB, of which about 380 MB is migration tooling. The worker image is about
  390 MB. Image size affects deploy time, not runtime.
- Each image rebuilds every workspace's dependencies when any source file changes, because the whole
  repository is copied before installing. Acceptable for a deploy a day.
- Running the compose `full` profile re-points the demo destination at `mock-receiver:4000`. Run
  `pnpm db:seed` on the host again before going back to `pnpm dev`.

## What I should be able to explain

**Q: Why is the Prisma CLI in the production api image?**
A: Render runs the pre-deploy command inside the api's image, and migrating before the new version
takes traffic is what makes a schema change safe. The cost is image size, not runtime.

**Q: What does `pnpm deploy` do that copying the folder would not?**
A: In a workspace, `node_modules` are symlinks into a store outside the package, and the workspace
packages are links to sibling folders. `pnpm deploy` writes one package with all its dependencies as
real files, including the built workspace packages, so it can be copied into a clean image.
