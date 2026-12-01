'use client';
// Destinations: the URLs deliveries go to. Create (the api checks the URL against the SSRF
// rules), enable or disable, rotate the signing secret, delete. The signing secret is shown
// once, right after create or rotate.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { destinationCreateSchema, validateInput } from '@hdl/shared';
import type { Destination, DestinationWithSecret } from '@hdl/shared';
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
import { ApiRequestError } from '@/lib/api';
import { useApi } from '@/lib/auth';
import { formatTime } from '@/lib/format';
import { useDestinations } from '@/lib/queries';

function DestinationRow({
  destination,
  onSecret,
}: {
  destination: Destination;
  onSecret: (destination: DestinationWithSecret) => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['destinations'] });
  const toggle = useMutation({
    mutationFn: () => api.updateDestination(destination.id, { enabled: !destination.enabled }),
    onSuccess: refresh,
  });
  const rotate = useMutation({
    mutationFn: () => api.rotateDestinationSecret(destination.id),
    onSuccess: onSecret,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteDestination(destination.id),
    // The delete cascades to connections and deliveries: every cached list may be stale.
    onSuccess: () => void queryClient.invalidateQueries(),
  });

  return (
    <tr className="border-b border-slate-100 align-top">
      <td className="px-3 py-2">
        <p className="font-medium">{destination.name}</p>
        <p className="font-mono text-xs break-all text-slate-500">{destination.url}</p>
        <ErrorNotice error={toggle.error ?? rotate.error ?? remove.error} />
      </td>
      <td className="px-3 py-2">
        <StatusBadge status={destination.enabled ? 'ENABLED' : 'DISABLED'} />
        {destination.disabledReason && (
          <p className="mt-1 font-mono text-xs text-slate-500">{destination.disabledReason}</p>
        )}
      </td>
      <td className="px-3 py-2 whitespace-nowrap text-slate-500">
        {formatTime(destination.createdAt)}
      </td>
      <td className="px-3 py-2 text-right whitespace-nowrap">
        <Button onClick={() => toggle.mutate()} disabled={toggle.isPending}>
          {destination.enabled ? 'Disable' : 'Enable'}
        </Button>{' '}
        <Button
          disabled={rotate.isPending}
          onClick={() => {
            if (window.confirm('Rotate the signing secret? The old one stops working at once.')) {
              rotate.mutate();
            }
          }}
        >
          Rotate secret
        </Button>{' '}
        <Button
          variant="danger"
          disabled={remove.isPending}
          onClick={() => {
            if (
              window.confirm(
                `Delete "${destination.name}"? Its connections, deliveries and attempts are deleted too. This cannot be undone.`,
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

export default function DestinationsPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const destinations = useDestinations();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState<DestinationWithSecret | null>(null);

  const create = useMutation({
    mutationFn: async () => {
      const checked = validateInput(destinationCreateSchema, { name, url });
      if (!checked.ok) {
        throw new ApiRequestError(
          400,
          'VALIDATION_ERROR',
          'Please fix these fields.',
          checked.details,
        );
      }
      return api.createDestination(checked.value);
    },
    onSuccess: (destination) => {
      void queryClient.invalidateQueries({ queryKey: ['destinations'] });
      setName('');
      setUrl('');
      setSecret(destination);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Destinations" />
      <Card title="New destination">
        <form onSubmit={submit} className="grid gap-3 md:grid-cols-[1fr_2fr_auto] md:items-end">
          <div>
            <label className={labelClass} htmlFor="destination-name">
              Name
            </label>
            <input
              id="destination-name"
              className={inputClass}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="destination-url">
              URL
            </label>
            <input
              id="destination-url"
              className={inputClass}
              placeholder="https://example.com/webhooks"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" disabled={create.isPending}>
            Create destination
          </Button>
        </form>
        <div className="mt-3">
          <ErrorNotice error={create.error} />
        </div>
      </Card>
      {secret && (
        <SecretOnce
          label={`Signing secret of "${secret.name}". The receiver verifies webhook-signature with it.`}
          secret={secret.signingSecret}
          onDone={() => setSecret(null)}
        />
      )}
      <ErrorNotice error={destinations.error} />
      {destinations.isPending ? (
        <Loading />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">Destination</th>
                <th className="px-3 py-2">State</th>
                <th className="px-3 py-2">Created</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {destinations.data?.data.map((destination) => (
                <DestinationRow
                  key={destination.id}
                  destination={destination}
                  onSecret={setSecret}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
