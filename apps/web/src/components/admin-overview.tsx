import Link from 'next/link';
import type { ReactNode } from 'react';

export type OverviewAction = { href: string; label: string; primary?: boolean };
export type OverviewFact = { label: string; value: string };

/**
 * The top of an admin section: what it is, what is set up so far, and what to do next.
 * Every admin page opens with one, so a new administrator always knows where to start.
 */
export function AdminOverview({
  title,
  what,
  facts = [],
  next = [],
  children,
}: {
  title: string;
  /** One or two sentences: what this section is for, in plain words. */
  what: string;
  /** Short status lines ("Folders: 4"). */
  facts?: OverviewFact[];
  /** What to do next; the first primary action is the main button. */
  next?: OverviewAction[];
  children?: ReactNode;
}) {
  return (
    <section aria-labelledby="overview-title" className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <h1 id="overview-title" className="text-2xl font-bold">{title}</h1>
      <div className="space-y-1">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">What this is</h2>
        <p>{what}</p>
      </div>
      {facts.length > 0 && (
        <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
          {facts.map((f) => (
            <div key={f.label} className="flex flex-wrap gap-2">
              <dt className="text-muted">{f.label}:</dt>
              <dd className="font-medium">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
      {next.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">What to do next</h2>
          <ul className="flex flex-wrap gap-3">
            {next.map((a) => (
              <li key={a.href + a.label}>
                <Link
                  href={a.href}
                  className={
                    a.primary
                      ? 'inline-flex min-h-11 items-center rounded-md bg-brand px-4 text-sm font-semibold text-on-brand hover:opacity-90'
                      : 'inline-flex min-h-11 items-center rounded-md border border-line px-4'
                  }
                >
                  {a.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
