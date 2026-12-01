// Unit tests for the source cache's invalidation: a load that was running when a source changed
// must not put the old row back for 30 s. Ingestion end to end: test/ingest.int.test.ts.
import { createLogger } from '@hdl/core';
import type { PrismaClient } from '@hdl/database';
import { describe, expect, it } from 'vitest';
import { SourceCache } from './source-cache.js';

const SLUG = 'demo-abc123';

const row = (enabled: boolean) => ({
  id: 'source-1',
  tenantId: 'tenant-1',
  slug: SLUG,
  enabled,
  verificationMode: 'none',
  verificationConfig: {},
  secretEnc: null,
  dedupeHeader: null,
  tenant: { ingestRateLimit: 600 },
});

/** A Prisma stand-in whose findUnique answers only when the test says so. */
function fakePrisma() {
  const waiting: Array<(value: unknown) => void> = [];
  let calls = 0;
  const prisma = {
    source: {
      findUnique: () => {
        calls += 1;
        return new Promise((resolve) => waiting.push(resolve));
      },
    },
  } as unknown as PrismaClient;
  return {
    prisma,
    calls: () => calls,
    answer: (value: unknown) => waiting.shift()?.(value),
  };
}

describe('SourceCache', () => {
  const logger = createLogger({ level: 'silent', name: 'test' });

  it('does not cache a row that was read before invalidate()', async () => {
    const db = fakePrisma();
    const cache = new SourceCache(db.prisma, Buffer.alloc(32), logger);

    // A webhook starts loading the source; meanwhile PATCH disables it and invalidates.
    const stale = cache.get(SLUG);
    cache.invalidate(SLUG);
    db.answer(row(true));
    // That request uses what it read...
    expect((await stale)?.enabled).toBe(true);

    // ...but the next one reads the row again instead of trusting it for 30 s.
    const next = cache.get(SLUG);
    db.answer(row(false));
    expect((await next)?.enabled).toBe(false);
    expect(db.calls()).toBe(2);
  });

  it('serves a row read after the last change from memory', async () => {
    const db = fakePrisma();
    const cache = new SourceCache(db.prisma, Buffer.alloc(32), logger);

    const first = cache.get(SLUG);
    db.answer(row(true));
    await first;

    expect((await cache.get(SLUG))?.enabled).toBe(true);
    expect(db.calls()).toBe(1);
  });
});
