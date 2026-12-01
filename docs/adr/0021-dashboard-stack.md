# ADR-0021: Dashboard stack: Next.js as a client-side app, TanStack Query, Tailwind, no chart library

- **Status**: Proposed
- **Date**: 2026-12-01
- **Deciders**: Day 3 session; the human lead has not confirmed it yet

## Context

[ADR-0002](0002-service-split.md) fixed Next.js (App Router) for `apps/web`, "used as a client-heavy
app". [PLAN.md](../PLAN.md#day-3--management-api-and-dashboard) named Tailwind and TanStack Query and
asked for "plain components, no state library beyond TanStack Query, no design system I have to learn".
[ADR-0011](0011-live-stream.md) chose `eventsource-parser` for the stream. None of these had a pinned
version, and a few smaller choices (charts, where the API key lives, how the live stream updates the
page) were open.

Constraints: `apps/web` may import only `@hdl/shared` ([ARCHITECTURE.md](../ARCHITECTURE.md#components));
the API key must reach the api as a header; payloads are attacker-controlled text.

## Decision

Versions (in the `catalog:` of `pnpm-workspace.yaml`, checked on the registry on 2026-12-01):
`next` 16.4, `react` / `react-dom` 19.3, `@tanstack/react-query` 5.108, `tailwindcss` and
`@tailwindcss/postcss` 4.3, `eventsource-parser` 4.1.

- **Every page is a client component.** The browser calls the api directly with the key from
  `sessionStorage` ([ADR-0013](0013-auth-scope-cut.md)). No Next.js route handler, server action or
  server-side fetch: the Next.js server only serves the bundle.
- **TanStack Query holds all server data.** One query per endpoint, keyed as in `src/lib/queries.ts`.
  No other state library; local form state is `useState`.
- **The live stream updates the page by invalidating queries, not by patching them.** One stream per
  tab (`src/lib/stream.tsx`). Each message marks the queries it affects as stale (batched over
  150 ms) and TanStack Query refetches the visible ones. Each time the stream opens (after a
  reconnect, and the first time, which a page's first fetch can beat) every query is refetched.
- **The filter tester runs the worker's code.** `buildFilterInput` and `testFilter` moved from
  `apps/worker` to `packages/shared/src/filter/match.ts`; fan-out and the tester both call them.
- **Charts are hand-written SVG.** The metrics page has one stacked bar chart; a chart library would
  be the biggest dependency in the app for about 60 lines of code.
- **Text only.** Payloads, headers and response bodies are rendered as React text. ESLint forbids
  `dangerouslySetInnerHTML` and imports of `@hdl/core` or `@hdl/database` in `apps/web`.
- `NEXT_PUBLIC_API_URL` is read at build time, from the environment or `apps/web/.env.local`
  (Next.js does not read the repository's root `.env`). The default is `http://localhost:3001`.

## Alternatives considered

| Option | Why not |
|---|---|
| Server components fetching from the api | The key would have to reach the Next.js server (a cookie and a proxy), which ADR-0013 rejected for this scope. It also splits the data flow across two runtimes |
| Patching the query cache from stream messages | Faster by one round trip, but every message type needs code that knows the shape of every list and detail it could affect. Invalidation is one table of keys, and a refetch can never disagree with the database |
| Recharts or Chart.js | Large dependencies, their own APIs to learn, and theming to fight, for one chart |
| A component library (shadcn/ui, MUI) | The lead asked for no design system. Tailwind utility classes on plain elements are readable without one |
| Zustand or Redux for stream state | One small context holds the stream status and the last 200 messages; nothing else is client state |
| Running the filter tester through an api endpoint | A new endpoint outside the contract, and a network round trip per keystroke. The shared engine is browser-safe by design |

## Consequences

- Every refetch after a burst of stream messages is a full list request. At demo scale this is
  invisible; with hundreds of events per second the 150 ms batch would need to grow, or the cache
  patched for `event.received` only.
- The key is in JavaScript-readable storage. Rendering everything as text is the main defence, and
  the lint rule keeps it that way.
- The dashboard has no unit tests ([TESTING.md](../TESTING.md#coverage-targets)): the logic it relies on
  (filters, schemas) is tested in `packages/shared`, and the pages are checked by the Day 3 demo.
- `next build` writes `next-env.d.ts`; it is ignored by git. `src/types/css.d.ts` lets `tsc` type-check
  a fresh clone without it.

## What I should be able to explain

**Q: How does a new event appear on the page without a reload?**
A: The worker or api publishes a message to Redis, the api forwards it over SSE, and the browser's
stream client invalidates the `['events']` query. TanStack Query refetches the list, and React
renders the new row. Measured on Day 3: about 1.8 s from starting the send script, under the 2 s target.

**Q: Why invalidate instead of inserting the message into the list?**
A: Messages are small notifications, not full rows, and they can be missed during a reconnect. A
refetch always shows what Postgres has; patching would need per-message, per-view code and could drift.

**Q: How do you know the filter tester gives the same answer as fan-out?**
A: It calls the same function. `testFilter` lives in `@hdl/shared`, the worker calls it in
`connectionMatches`, and a unit test runs every example of FILTER-RULES.md through it.
