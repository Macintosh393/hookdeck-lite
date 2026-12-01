// Unit tests for the pure part of fan-out: deciding whether a connection matches. Building the
// filter input is tested in packages/shared (filter/match.test.ts). The processor is tested in
// test/fanout.int.test.ts.
import { createLogger } from '@hdl/core';
import { buildFilterInput } from '@hdl/shared';
import { describe, expect, it } from 'vitest';
import { connectionMatches } from './fanout.processor.js';

const log = createLogger({ level: 'silent', name: 'test' });

const event = {
  body: '{"type":"order.created","data":{"amount":250}}',
  headers: { 'x-environment': 'production' },
  query: { region: 'eu', tag: ['a', 'b'] },
};

describe('connectionMatches', () => {
  const input = buildFilterInput(event);

  it('AC5.1 a connection without a filter matches every event', () => {
    expect(connectionMatches({ id: 'c1', filter: null }, input, log)).toBe(true);
    expect(connectionMatches({ id: 'c1', filter: undefined }, input, log)).toBe(true);
  });

  it('evaluates the filter against body, headers and query', () => {
    const matches = (filter: unknown) => connectionMatches({ id: 'c1', filter }, input, log);

    expect(matches({ body: { type: 'order.created' } })).toBe(true);
    expect(matches({ body: { type: 'order.refunded' } })).toBe(false);
    expect(matches({ body: { 'data.amount': { $gte: 100 } } })).toBe(true);
    expect(matches({ headers: { 'x-environment': 'production' }, query: { region: 'eu' } })).toBe(
      true,
    );
    expect(matches({ headers: { 'x-environment': 'staging' } })).toBe(false);
  });

  it('AC6.3 a stored filter that does not validate is no match and never throws', () => {
    for (const filter of [{ body: { type: { $regex: '.*' } } }, 'not an object', 42, []]) {
      expect(connectionMatches({ id: 'c1', filter }, input, log)).toBe(false);
    }
  });
});
