'use client';
// Sources: the inbound endpoints. Create (with the verification mode's settings), enable or
// disable, delete. Input is checked in the browser with the same Zod schema the api uses, so a
// mistake is shown before the request and named the same way the api would name it.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { sourceCreateSchema, validateInput, VERIFICATION_MODES } from '@hdl/shared';
import type { SourceCreated, Source, VerificationMode } from '@hdl/shared';
import {
  Button,
  Card,
  ErrorNotice,
  inputClass,
  labelClass,
  Loading,
  PageHeader,
  SecretOnce,
  StatusBadge,
} from '@/components/ui';
import { API_URL, ApiRequestError } from '@/lib/api';
import { useApi } from '@/lib/auth';
import { formatTime } from '@/lib/format';
import { useSources } from '@/lib/queries';

/** A validation failure in the browser, shown like an api 400. */
const invalid = (details: Array<{ path: string; message: string }>) =>
  new ApiRequestError(400, 'VALIDATION_ERROR', 'Please fix these fields.', details);

function CreateSourceForm({ onCreated }: { onCreated: (source: SourceCreated) => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [mode, setMode] = useState<VerificationMode>('standard-webhooks');
  const [secret, setSecret] = useState('');
  const [dedupeHeader, setDedupeHeader] = useState('');
  const [signatureHeader, setSignatureHeader] = useState('x-hub-signature-256');
  const [signaturePrefix, setSignaturePrefix] = useState('sha256=');
  const [signatureEncoding, setSignatureEncoding] = useState<'hex' | 'base64'>('hex');
  const [timestampHeader, setTimestampHeader] = useState('');

  const create = useMutation({
    mutationFn: async () => {
      const input = {
        name,
        verificationMode: mode,
        ...(mode === 'generic-hmac'
          ? {
              verificationConfig: {
                mode,
                signatureHeader,
                signatureEncoding,
                ...(signaturePrefix ? { signaturePrefix } : {}),
                ...(timestampHeader ? { timestampHeader } : {}),
              },
            }
          : {}),
        ...(secret && mode !== 'none' ? { secret } : {}),
        ...(dedupeHeader ? { dedupeHeader } : {}),
      };
      const checked = validateInput(sourceCreateSchema, input);
      if (!checked.ok) throw invalid(checked.details);
      return api.createSource(checked.value);
    },
    onSuccess: (source) => {
      void queryClient.invalidateQueries({ queryKey: ['sources'] });
      setName('');
      setSecret('');
      onCreated(source);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }

  return (
    <form onSubmit={submit} className="grid gap-3 md:grid-cols-2">
      <div>
        <label className={labelClass} htmlFor="source-name">
          Name
        </label>
        <input
          id="source-name"
          className={inputClass}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div>
        <label className={labelClass} htmlFor="source-mode">
          Verification mode
        </label>
        <select
          id="source-mode"
          className={inputClass}
          value={mode}
          onChange={(event) => setMode(event.target.value as VerificationMode)}
        >
          {VERIFICATION_MODES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      {mode === 'generic-hmac' && (
        <>
          <div>
            <label className={labelClass} htmlFor="signature-header">
              Signature header
            </label>
            <input
              id="signature-header"
              className={inputClass}
              value={signatureHeader}
              onChange={(event) => setSignatureHeader(event.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelClass} htmlFor="signature-prefix">
                Prefix
              </label>
              <input
                id="signature-prefix"
                className={inputClass}
                value={signaturePrefix}
                onChange={(event) => setSignaturePrefix(event.target.value)}
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="signature-encoding">
                Encoding
              </label>
              <select
                id="signature-encoding"
                className={inputClass}
                value={signatureEncoding}
                onChange={(event) => setSignatureEncoding(event.target.value as 'hex' | 'base64')}
              >
                <option value="hex">hex</option>
                <option value="base64">base64</option>
              </select>
            </div>
          </div>
          <div>
            <label className={labelClass} htmlFor="timestamp-header">
              Timestamp header (optional; without it there is no replay window)
            </label>
            <input
              id="timestamp-header"
              className={inputClass}
              value={timestampHeader}
              onChange={(event) => setTimestampHeader(event.target.value)}
            />
          </div>
        </>
      )}
      {mode !== 'none' && (
        <div>
          <label className={labelClass} htmlFor="source-secret">
            {mode === 'standard-webhooks'
              ? 'Secret (whsec_…; leave empty to generate one)'
              : 'Secret (from the provider)'}
          </label>
          <input
            id="source-secret"
            type="password"
            autoComplete="off"
            className={inputClass}
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
          />
        </div>
      )}
      <div>
        <label className={labelClass} htmlFor="dedupe-header">
          Dedupe header (default: webhook-id for standard-webhooks, none otherwise)
        </label>
        <input
          id="dedupe-header"
          className={inputClass}
          value={dedupeHeader}
          onChange={(event) => setDedupeHeader(event.target.value)}
        />
      </div>
      <div className="md:col-span-2">
        <ErrorNotice error={create.error} />
      </div>
      <div>
        <Button type="submit" variant="primary" disabled={create.isPending}>
          Create source
        </Button>
      </div>
    </form>
  );
}

function SourceRow({ source }: { source: Source }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['sources'] });
  const toggle = useMutation({
    mutationFn: () => api.updateSource(source.id, { enabled: !source.enabled }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteSource(source.id),
    // The delete cascades to connections, events and deliveries: every cached list may be stale.
    onSuccess: () => void queryClient.invalidateQueries(),
  });

  return (
    <tr className="border-b border-slate-100 align-top">
      <td className="px-3 py-2">
        <p className="font-medium">{source.name}</p>
        <p className="font-mono text-xs text-slate-500">
          POST {API_URL}/in/{source.slug}
        </p>
        <ErrorNotice error={toggle.error ?? remove.error} />
      </td>
      <td className="px-3 py-2 font-mono text-xs">{source.verificationMode}</td>
      <td className="px-3 py-2 font-mono text-xs">{source.dedupeHeader ?? '—'}</td>
      <td className="px-3 py-2">
        <StatusBadge status={source.enabled ? 'ENABLED' : 'DISABLED'} />
      </td>
      <td className="px-3 py-2 whitespace-nowrap text-slate-500">{formatTime(source.createdAt)}</td>
      <td className="px-3 py-2 text-right whitespace-nowrap">
        <Button onClick={() => toggle.mutate()} disabled={toggle.isPending}>
          {source.enabled ? 'Disable' : 'Enable'}
        </Button>{' '}
        <Button
          variant="danger"
          disabled={remove.isPending}
          onClick={() => {
            // Hard delete with cascade (docs/DATA-MODEL.md#conventions): say so before doing it.
            if (
              window.confirm(
                `Delete "${source.name}"? Its connections, events, deliveries and attempts are deleted too. This cannot be undone.`,
              )
            ) {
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

export default function SourcesPage() {
  const sources = useSources();
  const [created, setCreated] = useState<SourceCreated | null>(null);

  return (
    <div className="space-y-4">
      <PageHeader title="Sources" />
      <Card title="New source">
        <CreateSourceForm onCreated={setCreated} />
      </Card>
      {created?.secret && (
        <SecretOnce
          label={`Generated secret of "${created.name}". Give it to the webhook provider.`}
          secret={created.secret}
          onDone={() => setCreated(null)}
        />
      )}
      <ErrorNotice error={sources.error} />
      {sources.isPending ? (
        <Loading />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Mode</th>
                <th className="px-3 py-2">Dedupe header</th>
                <th className="px-3 py-2">State</th>
                <th className="px-3 py-2">Created</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {sources.data?.data.map((source) => (
                <SourceRow key={source.id} source={source} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
