// Unit tests for the pure helpers of the Day 3 management API: source slugs, metrics windows,
// and which body limit applies to a request. Behaviour against Postgres is in test/*.int.test.ts.
import { describe, expect, it } from 'vitest';
import { bodyLimitFor, MANAGEMENT_MAX_BODY_BYTES } from './common/limits.js';
import { windowEndingAt, WINDOW_SIZES } from './metrics/metrics.service.js';
import { makeSlug } from './sources/sources.service.js';

/** A "random" source that returns the same bytes every time. */
const fixedBytes = (value: number) => (size: number) => Buffer.alloc(size, value);

describe('makeSlug', () => {
  it('lowercases the name, turns other characters into dashes and adds a 6-character suffix', () => {
    expect(makeSlug('Stripe (test)', fixedBytes(0))).toBe('stripe-test-aaaaaa');
    expect(makeSlug('  GitHub / Push events!  ', fixedBytes(1))).toBe('github-push-events-bbbbbb');
  });

  it('falls back to "source" for a name with no usable characters', () => {
    expect(makeSlug('ÄÖÜ ???', fixedBytes(0))).toBe('source-aaaaaa');
  });

  it('always matches the SourceSlug pattern of openapi.yaml, even for long names', () => {
    for (const name of ['a', 'x'.repeat(100), 'a-'.repeat(50), 'Orders — EU / prod']) {
      expect(makeSlug(name)).toMatch(/^[a-z0-9-]{3,80}$/);
      expect(makeSlug(name)).not.toMatch(/--|^-/);
    }
  });

  it('gives a different suffix each time by default', () => {
    expect(makeSlug('same')).not.toBe(makeSlug('same'));
  });
});

describe('metrics windows', () => {
  const now = new Date('2026-11-12T13:00:00.000Z');

  it.each([
    ['1h', '2026-11-12T12:00:00.000Z', 60],
    ['24h', '2026-11-11T13:00:00.000Z', 1800],
    ['7d', '2026-11-05T13:00:00.000Z', 21_600],
  ] as const)('%s ends now, starts at %s, and has %i-second buckets', (window, from, bucket) => {
    expect(windowEndingAt(window, now)).toEqual({ from: new Date(from), to: now });
    expect(WINDOW_SIZES[window].bucketSeconds).toBe(bucket);
  });
});

describe('bodyLimitFor', () => {
  it('applies the 64 KiB management limit under /api/v1 and the ingestion limit elsewhere', () => {
    expect(bodyLimitFor('/api/v1/sources', 1_048_576)).toBe(MANAGEMENT_MAX_BODY_BYTES);
    expect(bodyLimitFor('/in/demo-orders', 1_048_576)).toBe(1_048_576);
  });
});
