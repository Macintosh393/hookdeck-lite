'use client';
// Connections: "events of this source go to this destination, if they pass this filter".
// Create one, enable or disable it, edit its filter (JSON, checked by the same parser the api
// and fan-out use), delete it. Deleting a connection keeps its deliveries.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Connection } from '@hdl/shared';
import {
  Button,
  Card,
  ErrorNotice,
  inputClass,
  labelClass,
  Loading,
  PageHeader,
  StatusBadge,
} from '@/components/ui';
import { useApi } from '@/lib/auth';
import { filterToText as filterText, readFilterText } from '@/lib/filter-text';
import { useConnections, useDestinations, useNames, useSources } from '@/lib/queries';

function ConnectionRow({ connection }: { connection: Connection }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const names = useNames();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(filterText(connection.filter));
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['connections'] });

  const toggle = useMutation({
    mutationFn: () => api.updateConnection(connection.id, { enabled: !connection.enabled }),
    onSuccess: refresh,
  });
  const saveFilter = useMutation({
    mutationFn: () => api.updateConnection(connection.id, { filter: readFilterText(text) }),
    onSuccess: () => {
      refresh();
      setEditing(false);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteConnection(connection.id),
    onSuccess: refresh,
  });

  return (
    <tr className="border-b border-slate-100 align-top">
      <td className="px-3 py-2">
        <p className="font-medium">{connection.name}</p>
        <p className="text-xs text-slate-500">
          {names.source(connection.sourceId)} → {names.destination(connection.destinationId)}
        </p>
        <ErrorNotice error={toggle.error ?? remove.error} />
      </td>
      <td className="px-3 py-2">
        {editing ? (
          <div className="space-y-2">
            <textarea
              aria-label="Filter JSON"
              className={`${inputClass} h-40 font-mono text-xs`}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Empty: every event matches"
            />
            <ErrorNotice error={saveFilter.error} />
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => saveFilter.mutate()}
                disabled={saveFilter.isPending}
              >
                Save filter
              </Button>
              <Button
                onClick={() => {
                  setEditing(false);
                  setText(filterText(connection.filter));
                  saveFilter.reset();
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <pre className="max-w-md font-mono text-xs whitespace-pre-wrap text-slate-700">
              {connection.filter === null
                ? 'No filter: every event'
                : JSON.stringify(connection.filter)}
            </pre>
            <div className="flex gap-3 text-xs">
              <button
                type="button"
                className="text-sky-700 hover:underline"
                onClick={() => {
                  // Start from the filter as it is now, not as it was when the row first rendered.
                  setText(filterText(connection.filter));
                  setEditing(true);
                }}
              >
                Edit filter
              </button>
              <Link
                href={`/filter-tester?connectionId=${connection.id}`}
                className="text-sky-700 hover:underline"
              >
                Test filter
              </Link>
            </div>
          </div>
        )}
      </td>
      <td className="px-3 py-2">
        <StatusBadge status={connection.enabled ? 'ENABLED' : 'DISABLED'} />
      </td>
      <td className="px-3 py-2 text-right whitespace-nowrap">
        <Button onClick={() => toggle.mutate()} disabled={toggle.isPending}>
          {connection.enabled ? 'Disable' : 'Enable'}
        </Button>{' '}
        <Button
          variant="danger"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(`Delete "${connection.name}"? Its past deliveries are kept.`)) {
              remove.mutate();
            }
          }}
        >
          Delete
        </Button>
      </td>
    </tr>
  );
}

export default function ConnectionsPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const connections = useConnections();
  const sources = useSources();
  const destinations = useDestinations();
  const [name, setName] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [destinationId, setDestinationId] = useState('');
  const [text, setText] = useState('');

  const create = useMutation({
    mutationFn: () =>
      api.createConnection({ name, sourceId, destinationId, filter: readFilterText(text) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      setName('');
      setText('');
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Connections" />
      <Card title="New connection">
        <form onSubmit={submit} className="grid gap-3 md:grid-cols-3">
          <div>
            <label className={labelClass} htmlFor="connection-name">
              Name
            </label>
            <input
              id="connection-name"
              className={inputClass}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="connection-source">
              Source
            </label>
            <select
              id="connection-source"
              className={inputClass}
              value={sourceId}
              onChange={(event) => setSourceId(event.target.value)}
            >
              <option value="">Choose…</option>
              {sources.data?.data.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="connection-destination">
              Destination
            </label>
            <select
              id="connection-destination"
              className={inputClass}
              value={destinationId}
              onChange={(event) => setDestinationId(event.target.value)}
            >
              <option value="">Choose…</option>
              {destinations.data?.data.map((destination) => (
                <option key={destination.id} value={destination.id}>
                  {destination.name}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <label className={labelClass} htmlFor="connection-filter">
              Filter (JSON, optional; see docs/FILTER-RULES.md)
            </label>
            <textarea
              id="connection-filter"
              className={`${inputClass} h-28 font-mono text-xs`}
              placeholder={'{ "body": { "type": "order.created" } }'}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
          <div className="md:col-span-3">
            <ErrorNotice error={create.error} />
          </div>
          <div>
            <Button
              type="submit"
              variant="primary"
              disabled={create.isPending || sourceId === '' || destinationId === ''}
            >
              Create connection
            </Button>
          </div>
        </form>
      </Card>
      <ErrorNotice error={connections.error} />
      {connections.isPending ? (
        <Loading />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">Connection</th>
                <th className="px-3 py-2">Filter</th>
                <th className="px-3 py-2">State</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {connections.data?.data.map((connection) => (
                <ConnectionRow key={connection.id} connection={connection} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
