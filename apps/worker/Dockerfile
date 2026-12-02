# Image of the worker: fan-out, delivery with retries, sweeper. Deployed on Render as a background
# worker (docs/adr/0016-deployment.md) and run by `docker compose --profile full up`.
# Build context is the repository root:  docker build -f apps/worker/Dockerfile .
#
# Two stages: "build" has pnpm, TypeScript, Prisma's generator and the sources; "run" has only the
# compiled JavaScript and the production dependencies.

FROM node:24-alpine AS build
WORKDIR /repo
# corepack reads "packageManager" in package.json and provides exactly that pnpm version.
RUN corepack enable
COPY . .
# The worker and the workspaces it depends on (the trailing "..."), dev dependencies included.
RUN pnpm install --frozen-lockfile --filter "@hdl/worker..."
# Turborepo builds the dependencies first and generates the Prisma client before compiling.
RUN pnpm turbo run build --filter=@hdl/worker
# Real files instead of workspace symlinks, so the next stage can copy them.
RUN pnpm --filter @hdl/worker deploy --prod /out

FROM node:24-alpine AS run
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
# The node image ships an unprivileged user called "node". Do not run as root.
USER node
# Exec form: Node receives SIGTERM directly, stops taking jobs, and lets active deliveries finish
# (up to 25 s, under Render's 30 s kill deadline). See docs/QUEUES.md#graceful-shutdown
CMD ["node", "dist/main.js"]
