'use client';
// The frame around every page: the API-key screen until a key is accepted, then the navigation,
// the live-stream status and the page. The stream starts only once there is a key.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useAuth } from '@/lib/auth';
import { StreamProvider, useStream } from '@/lib/stream';
import { Button, ErrorNotice, inputClass, labelClass } from './ui';

const NAV = [
  { href: '/events', label: 'Events' },
  { href: '/live', label: 'Live' },
  { href: '/dead-letter', label: 'Dead letter' },
  { href: '/metrics', label: 'Metrics' },
  { href: '/sources', label: 'Sources' },
  { href: '/destinations', label: 'Destinations' },
  { href: '/connections', label: 'Connections' },
  { href: '/filter-tester', label: 'Filter tester' },
];

function KeyScreen() {
  const { signIn } = useAuth();
  const [key, setKey] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(key);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto mt-24 max-w-md px-4">
      <h1 className="mb-1 text-2xl font-semibold">hookdeck-lite</h1>
      <p className="mb-6 text-sm text-slate-600">
        Enter a tenant API key. It is kept in this tab only (sessionStorage) and sent as a Bearer
        token.
      </p>
      <form onSubmit={(event) => void submit(event)} className="space-y-3">
        <div>
          <label htmlFor="api-key" className={labelClass}>
            API key
          </label>
          <input
            id="api-key"
            type="password"
            autoComplete="off"
            className={inputClass}
            placeholder="hdl_xxxxxxxx_…"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
        </div>
        <ErrorNotice error={error} />
        <Button type="submit" variant="primary" disabled={busy || key.trim() === ''}>
          {busy ? 'Checking…' : 'Continue'}
        </Button>
      </form>
    </main>
  );
}

function StreamIndicator() {
  const { status } = useStream();
  const styles = {
    open: ['bg-emerald-500', 'Live'],
    connecting: ['bg-slate-400', 'Connecting'],
    reconnecting: ['bg-amber-500', 'Reconnecting'],
  } as const;
  const [dot, label] = styles[status];
  return (
    <span className="flex items-center gap-1.5 text-xs text-slate-600" title="Live stream status">
      <span className={`inline-block h-2 w-2 rounded-full ${dot}`} />
      {label}
    </span>
  );
}

function Navigation() {
  const pathname = usePathname();
  const { whoami, signOut } = useAuth();
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
        <Link href="/events" className="font-semibold">
          hookdeck-lite
        </Link>
        <nav className="flex flex-wrap gap-3 text-sm">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={
                pathname.startsWith(item.href)
                  ? 'font-medium text-slate-900'
                  : 'text-slate-500 hover:text-slate-900'
              }
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <StreamIndicator />
          <span className="text-xs text-slate-500">{whoami?.tenant.name}</span>
          <Button onClick={signOut}>Sign out</Button>
        </div>
      </div>
    </header>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { apiKey, checking } = useAuth();
  if (checking) return null;
  if (apiKey === null) return <KeyScreen />;
  return (
    <StreamProvider>
      <Navigation />
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </StreamProvider>
  );
}
