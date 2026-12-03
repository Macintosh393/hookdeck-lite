// Runs once before the end-to-end tests: creates the e2e database if it does not exist yet,
// applies the migrations to it, and empties it and its Redis index. Both belong to the e2e run
// alone (see e2e-env.ts), and its files run one at a time, so wiping them is safe.
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createApiProducerConnection, createLogger, waitForRedisReady } from '@hdl/core';
import { createPrismaClient } from '@hdl/database';
import { E2E_DATABASE_NAME, e2eUrls } from './e2e-env.js';

const NOT_REACHABLE = 'Postgres/Redis not reachable. Run: docker compose up -d postgres redis';

export default async function setup(): Promise<void> {
  const baseDatabaseUrl = process.env.DATABASE_URL;
  if (!baseDatabaseUrl || !process.env.REDIS_URL) {
    throw new Error('DATABASE_URL and REDIS_URL must be set (.env.test)');
  }
  const urls = e2eUrls(process.env);

  // CREATE DATABASE has no IF NOT EXISTS, so look first. Connect to the integration database
  // to do it: a server-level command needs a connection to some database.
  const admin = createPrismaClient(baseDatabaseUrl);
  try {
    // Only a failed connection means "not reachable". Any later error (for example a role
    // without CREATEDB) is reported as it is.
    await admin.$queryRaw`SELECT 1`.catch((error: unknown) => {
      throw new Error(NOT_REACHABLE, { cause: error });
    });
    const existing = await admin.$queryRaw<
      unknown[]
    >`SELECT 1 FROM pg_database WHERE datname = ${E2E_DATABASE_NAME}`;
    if (existing.length === 0)
      await admin.$executeRawUnsafe(`CREATE DATABASE ${E2E_DATABASE_NAME}`);
  } finally {
    await admin.$disconnect();
  }

  execSync('pnpm --filter @hdl/database exec prisma migrate deploy', {
    cwd: resolve(import.meta.dirname, '../../..'),
    env: { ...process.env, DATABASE_URL: urls.DATABASE_URL },
    stdio: 'pipe',
  });

  // Leftovers of an interrupted earlier run would be swept and delivered by the worker under
  // test. Deleting the tenants removes everything else (ON DELETE CASCADE).
  const prisma = createPrismaClient(urls.DATABASE_URL);
  try {
    await prisma.tenant.deleteMany();
  } finally {
    await prisma.$disconnect();
  }

  const redis = createApiProducerConnection(
    urls.REDIS_URL,
    createLogger({ level: 'silent', name: 'e2e-setup' }),
  );
  try {
    if (!(await waitForRedisReady(redis, 3000))) throw new Error(NOT_REACHABLE);
    await redis.flushdb(); // index 2 only: the e2e run's own
  } finally {
    redis.disconnect();
  }
}
