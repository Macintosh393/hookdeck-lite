'use client';
// The filter-rule tester: write a filter, pick a stored event or paste a request, and see
// "match" or "no match" at once. It runs testFilter from @hdl/shared in the browser, the same
// function fan-out runs in the worker, so the answer here is the answer fan-out would give.
// Spec: docs/FILTER-RULES.md
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { buildFilterInput, testFilter } from '@hdl/shared';
import type { FilterInput } from '@hdl/shared';
import { Card, ErrorNotice, inputClass, labelClass, PageHeader } from '@/components/ui';
import { ApiRequestError } from '@/lib/api';
import { useApi } from '@/lib/auth';
import { filterToText, readFilterText } from '@/lib/filter-text';
import { formatTime, shortId } from '@/lib/format';
import { useConnections, useNames } from '@/lib/queries';

type Outcome =
  | { kind: 'match' }
  | { kind: 'no-match' }
  | { kind: 'error'; error: unknown }
  | { kind: 'waiting'; reason: string };

/** A JSON object typed into a box, for pasted headers or query. Empty means {}. */
function readObject(text: string, label: string): Record<string, unknown> {
  if (text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiRequestError(400, 'VALIDATION_ERROR', `${label} is not valid JSON.`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApiRequestError(400, 'VALIDATION_ERROR', `${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

/** Stored headers are lowercased at ingestion; pasted ones are lowercased the same way. */
const lowercaseKeys = (record: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(record).map(([name, value]) => [name.toLowerCase(), value]));

function FilterTester() {
  const api = useApi();
  const names = useNames();
  const searchParams = useSearchParams();
  const connections = useConnections();
  const [filterText, setFilterText] = useState('{\n  "body": { "type": "order.created" }\n}');
  const [mode, setMode] = useState<'stored' | 'paste'>('stored');
  const [eventId, setEventId] = useState('');
  const [body, setBody] = useState('{\n  "type": "order.created",\n  "data": { "amount": 250 }\n}');
  const [headers, setHeaders] = useState('{ "content-type": "application/json" }');
  const [query, setQuery] = useState('{}');

  // ?connectionId=... (from the connections page) loads that connection's filter once. The ref
  // remembers it was applied, so picking another connection in the dropdown afterwards sticks.
  const connectionId = searchParams.get('connectionId');
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const appliedFromUrl = useRef<string | null>(null);
  useEffect(() => {
    if (connectionId === null || appliedFromUrl.current === connectionId) return;
    const connection = connections.data?.data.find((candidate) => candidate.id === connectionId);
    if (!connection) return;
    appliedFromUrl.current = connectionId;
    setFilterText(filterToText(connection.filter));
    setLoadedFrom(connection.id);
  }, [connections.data, connectionId]);

  const recentEvents = useQuery({
    queryKey: ['events', 'tester'],
    queryFn: () => api.listEvents({}, undefined, 25),
  });
  const storedEvent = useQuery({
    queryKey: ['event', eventId],
    queryFn: () => api.getEvent(eventId),
    enabled: mode === 'stored' && eventId !== '',
  });

  // Recomputed on every keystroke: parse the filter, build the input, evaluate.
  const outcome = useMemo<Outcome>(() => {
    let filter: unknown;
    try {
      filter = readFilterText(filterText);
    } catch (error) {
      return { kind: 'error', error };
    }

    let input: FilterInput;
    try {
      if (mode === 'stored') {
        if (!storedEvent.data) return { kind: 'waiting', reason: 'Pick a stored event.' };
        input = buildFilterInput(storedEvent.data);
      } else {
        input = buildFilterInput({
          body,
          headers: lowercaseKeys(readObject(headers, 'Headers')),
          query: readObject(query, 'Query'),
        });
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        return {
          kind: 'error',
          error: new ApiRequestError(400, 'VALIDATION_ERROR', 'The body is not valid JSON.'),
        };
      }
      return { kind: 'error', error };
    }

    const result = testFilter(filter, input);
    if (!result.ok) {
      return {
        kind: 'error',
        error: new ApiRequestError(
          400,
          'VALIDATION_ERROR',
          'The filter is not valid.',
          result.issues,
        ),
      };
    }
    return { kind: result.matches ? 'match' : 'no-match' };
  }, [filterText, mode, storedEvent.data, body, headers, query]);

  return (
    <div className="space-y-4">
      <PageHeader title="Filter tester" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Filter">
          <label className={labelClass} htmlFor="tester-connection">
            Load the filter of a connection
          </label>
          <select
            id="tester-connection"
            className={`${inputClass} mb-3`}
            value={loadedFrom ?? ''}
            onChange={(event) => {
              const connection = connections.data?.data.find((c) => c.id === event.target.value);
              setLoadedFrom(event.target.value || null);
              if (connection) setFilterText(filterToText(connection.filter));
            }}
          >
            <option value="">—</option>
            {connections.data?.data.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.name} ({names.source(connection.sourceId)} →{' '}
                {names.destination(connection.destinationId)})
              </option>
            ))}
          </select>
          <textarea
            aria-label="Filter JSON"
            className={`${inputClass} h-72 font-mono text-xs`}
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            placeholder="Empty: every event matches"
            spellCheck={false}
          />
        </Card>

        <Card
          title="Request"
          actions={
            <div className="flex gap-3 text-sm">
              {(['stored', 'paste'] as const).map((value) => (
                <label key={value} className="flex items-center gap-1">
                  <input
                    type="radio"
                    name="tester-mode"
                    checked={mode === value}
                    onChange={() => setMode(value)}
                  />
                  {value === 'stored' ? 'Stored event' : 'Paste'}
                </label>
              ))}
            </div>
          }
        >
          {mode === 'stored' ? (
            <div className="space-y-2">
              <select
                aria-label="Stored event"
                className={inputClass}
                value={eventId}
                onChange={(event) => setEventId(event.target.value)}
              >
                <option value="">Choose one of the latest events…</option>
                {recentEvents.data?.data.map((event) => (
                  <option key={event.id} value={event.id}>
                    {formatTime(event.receivedAt)} · {shortId(event.id)} ·{' '}
                    {names.source(event.sourceId)}
                  </option>
                ))}
              </select>
              <ErrorNotice error={storedEvent.error} />
              {storedEvent.data && <pre className="code-block">{storedEvent.data.body}</pre>}
            </div>
          ) : (
            <div className="space-y-2">
              <label className={labelClass} htmlFor="tester-body">
                Body (JSON)
              </label>
              <textarea
                id="tester-body"
                className={`${inputClass} h-36 font-mono text-xs`}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                spellCheck={false}
              />
              <label className={labelClass} htmlFor="tester-headers">
                Headers (JSON object)
              </label>
              <textarea
                id="tester-headers"
                className={`${inputClass} h-16 font-mono text-xs`}
                value={headers}
                onChange={(event) => setHeaders(event.target.value)}
                spellCheck={false}
              />
              <label className={labelClass} htmlFor="tester-query">
                Query (JSON object)
              </label>
              <textarea
                id="tester-query"
                className={`${inputClass} h-12 font-mono text-xs`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                spellCheck={false}
              />
            </div>
          )}
        </Card>
      </div>

      <Card title="Result">
        {outcome.kind === 'match' && (
          <p className="text-lg font-semibold text-emerald-700">
            Match: this event would be delivered.
          </p>
        )}
        {outcome.kind === 'no-match' && (
          <p className="text-lg font-semibold text-slate-700">
            No match: fan-out would count this event as filtered.
          </p>
        )}
        {outcome.kind === 'waiting' && <p className="text-sm text-slate-500">{outcome.reason}</p>}
        {outcome.kind === 'error' && <ErrorNotice error={outcome.error} />}
      </Card>
    </div>
  );
}

export default function FilterTesterPage() {
  // useSearchParams needs a Suspense boundary so Next.js can prerender the rest of the page.
  return (
    <Suspense>
      <FilterTester />
    </Suspense>
  );
}
