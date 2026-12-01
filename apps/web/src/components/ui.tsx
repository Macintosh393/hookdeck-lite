// Small shared building blocks: status badges, buttons, text blocks, error notices.
// Every payload, header and response body goes through <CodeBlock> or a table cell as plain
// React text, which React escapes. Nothing in the dashboard injects HTML.
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ApiRequestError } from '@/lib/api';

const STATUS_STYLES: Record<string, string> = {
  RECEIVED: 'bg-slate-100 text-slate-700',
  FANNED_OUT: 'bg-sky-100 text-sky-800',
  FAILED: 'bg-red-100 text-red-800',
  PENDING: 'bg-slate-100 text-slate-700',
  RETRYING: 'bg-amber-100 text-amber-800',
  SUCCEEDED: 'bg-emerald-100 text-emerald-800',
  DEAD: 'bg-red-100 text-red-800',
  SUCCESS: 'bg-emerald-100 text-emerald-800',
  RETRYABLE_FAILURE: 'bg-amber-100 text-amber-800',
  PERMANENT_FAILURE: 'bg-red-100 text-red-800',
  REPLAY: 'bg-violet-100 text-violet-800',
  ENABLED: 'bg-emerald-100 text-emerald-800',
  DISABLED: 'bg-slate-200 text-slate-600',
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-block rounded px-1.5 py-0.5 font-mono text-xs font-medium ${
        STATUS_STYLES[status] ?? 'bg-slate-100 text-slate-700'
      }`}
    >
      {status}
    </span>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger';
};

export function Button({ variant = 'secondary', className = '', ...props }: ButtonProps) {
  const styles = {
    primary: 'bg-slate-900 text-white hover:bg-slate-700',
    secondary: 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100',
    danger: 'border border-red-300 bg-white text-red-700 hover:bg-red-50',
  }[variant];
  return (
    <button
      type="button"
      className={`rounded px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
      {...props}
    />
  );
}

/** Text exactly as given, monospaced, scrollable. */
export function CodeBlock({ text }: { text: string }) {
  return <pre className="code-block">{text}</pre>;
}

/** Headers or query parameters as a two-column table. */
export function KeyValueTable({ values }: { values: Record<string, string | string[]> | null }) {
  const entries = Object.entries(values ?? {});
  if (entries.length === 0) return <p className="text-sm text-slate-500">None.</p>;
  return (
    <table className="w-full text-left font-mono text-xs">
      <tbody>
        {entries.map(([name, value]) => (
          <tr key={name} className="border-b border-slate-100 align-top">
            <td className="py-1 pr-4 whitespace-nowrap text-slate-500">{name}</td>
            <td className="py-1 break-all">{Array.isArray(value) ? value.join(', ') : value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Card({
  title,
  actions,
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      {(title || actions) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold text-slate-800">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-xl font-semibold">{title}</h1>
      {children}
    </div>
  );
}

/** An API error with its field details, or any other error's message. */
export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  const details = error instanceof ApiRequestError ? error.details : [];
  return (
    <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
      <p>{message}</p>
      {details.length > 0 && (
        <ul className="mt-1 list-disc pl-5">
          {details.map((detail) => (
            <li key={`${detail.path}:${detail.message}`}>
              <span className="font-mono">{detail.path || '(body)'}</span>: {detail.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Loading() {
  return <p className="text-sm text-slate-500">Loading…</p>;
}

/** A secret that is shown once: on create or rotate. */
export function SecretOnce({
  label,
  secret,
  onDone,
}: {
  label: string;
  secret: string;
  onDone: () => void;
}) {
  return (
    <div className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">
      <p className="font-medium text-amber-900">{label}</p>
      <p className="mb-2 text-amber-800">Copy it now. It is not shown again.</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded bg-white px-2 py-1 font-mono text-xs break-all">
          {secret}
        </code>
        <Button onClick={() => void navigator.clipboard.writeText(secret)}>Copy</Button>
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}

export const inputClass =
  'w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm focus:border-slate-500 focus:outline-none';
export const labelClass = 'mb-1 block text-xs font-medium text-slate-600';
