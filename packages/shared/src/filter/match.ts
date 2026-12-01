// "Does this stored request pass this connection's filter?", as one function that both the
// worker's fan-out and the dashboard's filter tester call. Sharing it is what makes the tester
// trustworthy: it cannot disagree with fan-out, because it runs the same code (Day 3 acceptance
// criterion). Pipeline position: fan-out, and the filter tester in the browser.
import { evaluateFilter } from './evaluate.js';
import { parseFilter } from './schema.js';
import type { FilterInput, FilterIssue } from './types.js';

/** An Event as it is stored: the body as text, headers and query as JSON objects. */
export interface StoredRequest {
  body: string;
  headers: unknown;
  query: unknown;
}

const asRecord = <T>(value: unknown): Record<string, T> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, T>)
    : {};

/**
 * The stored request in the shape the filter engine evaluates. Throws a SyntaxError when the
 * body is not JSON. Ingestion only stores valid JSON, so for a stored event that is a bug (the
 * worker lets the job fail); the tester shows it, because a pasted body can be anything.
 */
export function buildFilterInput(request: StoredRequest): FilterInput {
  return {
    body: JSON.parse(request.body) as unknown,
    headers: asRecord<string>(request.headers),
    query: asRecord<string | string[]>(request.query),
  };
}

export type FilterTestResult =
  { ok: true; matches: boolean } | { ok: false; issues: FilterIssue[] };

/**
 * Validates `filter` and evaluates it against `input`. A null or missing filter matches every
 * event, as on a connection without a filter. An invalid filter is reported, not evaluated.
 */
export function testFilter(filter: unknown, input: FilterInput): FilterTestResult {
  if (filter === null || filter === undefined) return { ok: true, matches: true };
  const parsed = parseFilter(filter);
  if (!parsed.ok) return { ok: false, issues: parsed.issues };
  return { ok: true, matches: evaluateFilter(parsed.filter, input) };
}
