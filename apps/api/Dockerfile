# Image of the api: ingestion, management REST API, SSE stream. Deployed on Render
# (docs/adr/0016-deployment.md) and run by `docker compose --profile full up`.
# Build context is the repository root:  docker build -f apps/api/Dockerfile .
#
# Two stages: "build" has pnpm, TypeScript, Prisma's generator and the sources; "run" has only the
# compiled JavaScript, the production dependencies, and what `prisma migrate deploy` needs, because
# Render runs the migrations as a pre-deploy command inside this image.

FROM node:24-alpine AS build
WORKDIR /repo
# corepack reads "packageManager" in package.json and provides exactly that pnpm version.
RUN corepack enable
COPY . .
# Install the api and the workspaces it depends on (the trailing "..."), dev dependencies included:
# building needs TypeScript, the Nest CLI and the Prisma generator.
RUN pnpm install --frozen-lockfile --filter "@hdl/api..."
# Turborepo builds the dependencies first and generates the Prisma client before compiling.
RUN pnpm turbo run build --filter=@hdl/api
# LEARN: `pnpm deploy` copies a package and its dependencies to a folder as real files, so it can be
# copied into the next stage (node_modules inside the workspace are symlinks into a shared store).
# See docs/adr/0023-container-images.md#decision
RUN pnpm --filter @hdl/api deploy --prod /out/api
# The migration tooling: the database package with its dev dependencies, which include the Prisma CLI.
RUN pnpm --filter @hdl/database deploy /out/database

# A one-shot target for `docker compose --profile full`: migrate, then seed the demo data. It
# reuses the build stage, which already has tsx, the compiled packages and the Prisma CLI.
# Never deployed. Build it with --target seed.
FROM build AS seed
CMD ["sh", "-c", "pnpm --filter @hdl/database run db:migrate && pnpm --filter @hdl/database run db:seed"]

# The default target (the last stage): what runs in production.
FROM node:24-alpine AS run
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/api/package.json ./package.json
COPY --from=build /out/api/node_modules ./node_modules
COPY --from=build /out/api/dist ./dist
# Migration tooling, used by the pre-deploy command:  npm --prefix /app/database run db:migrate
# `pnpm deploy` copies only the package's "files" (dist), so the schema, the migrations and the
# Prisma config are copied next to it by hand.
COPY --from=build /out/database /app/database
COPY --from=build /repo/packages/database/prisma /app/database/prisma
COPY --from=build /repo/packages/database/prisma7.config.ts /app/database/prisma7.config.ts
# The node image ships an unprivileged user called "node". Do not run as root.
USER node
EXPOSE 3001
# LEARN: exec form (a JSON array) makes Node itself PID 1, so it receives SIGTERM. PID 1 gets no
# default signal action, so it stops only because enableShutdownHooks() in create-app.ts handles
# SIGTERM. The shell form would make `sh -c` PID 1, which does not forward signals. See ADR-0023.
CMD ["node", "dist/main.js"]
