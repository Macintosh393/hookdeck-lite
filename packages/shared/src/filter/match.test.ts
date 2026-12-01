// Unit tests for match.ts: rebuilding the filter input from a stored request, and testFilter,
// the one function both fan-out and the dashboard's filter tester use.
import { describe, expect, it } from 'vitest';
import { buildFilterInput, testFilter } from './match.js';

const stored = {
  body: '{"type":"order.created","data":{"amount":250}}',
  headers: { 'x-environment': 'production' },
  query: { region: 'eu', tag: ['a', 'b'] },
};

describe('buildFilterInput', () => {
  it('parses the body and passes headers and query through', () => {
    expect(buildFilterInput(stored)).toEqual({
      body: { type: 'order.created', data: { amount: 250 } },
      headers: { 'x-environment': 'production' },
      query: { region: 'eu', tag: ['a', 'b'] },
    });
  });

  it('treats headers or query that are not objects as empty', () => {
    // The columns are jsonb; anything could have been written into them by hand.
    for (const broken of [null, 'text', 42, ['x']]) {
      const input = buildFilterInput({ body: '{}', headers: broken, query: broken });
      expect(input.headers).toEqual({});
      expect(input.query).toEqual({});
    }
  });

  it('accepts any JSON value as a body, not only objects', () => {
    expect(buildFilterInput({ ...stored, body: '[1,2]' }).body).toEqual([1, 2]);
    expect(buildFilterInput({ ...stored, body: 'null' }).body).toBeNull();
  });

  it('throws a SyntaxError for a body that is not JSON', () => {
    expect(() => buildFilterInput({ ...stored, body: 'not json' })).toThrow(SyntaxError);
  });
});

describe('testFilter', () => {
  const input = buildFilterInput(stored);

  it('AC5.1 a null or missing filter matches every event', () => {
    expect(testFilter(null, input)).toEqual({ ok: true, matches: true });
    expect(testFilter(undefined, input)).toEqual({ ok: true, matches: true });
  });

  it('evaluates a valid filter against body, headers and query', () => {
    expect(testFilter({ body: { type: 'order.created' } }, input)).toEqual({
      ok: true,
      matches: true,
    });
    expect(testFilter({ headers: { 'x-environment': 'staging' } }, input)).toEqual({
      ok: true,
      matches: false,
    });
    expect(testFilter({ query: { tag: { $contains: 'b' } } }, input)).toEqual({
      ok: true,
      matches: true,
    });
  });

  it('reports the issues of an invalid filter instead of evaluating it', () => {
    const result = testFilter({ body: { 'data.amount': { $regex: '.*' } } }, input);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues[0]?.path).toContain('data.amount');
  });
});
