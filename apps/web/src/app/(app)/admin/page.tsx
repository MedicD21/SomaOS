import Link from 'next/link';
import { Forbidden } from '@/components/forbidden';
import { getRequestContext } from '@/server/context';
import { visibleAdminSectionsFor } from '@/server/nav';
import { loadSetupStatus, type ItemStatus, type SetupStatus } from '@/server/setup-status';

const STATUS_TEXT: Record<SetupStatus, string> = { done: 'Done', in_progress: 'In progress', not_started: 'Not started' };
const STATUS_CLASS: Record<SetupStatus, string> = {
  done: 'border-line text-fg',
  in_progress: 'border-warning text-warning',
  not_started: 'border-line text-muted',
};

function Badge({ s }: { s: ItemStatus | undefined }) {
  if (!s?.status) return null;
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[s.status]}`}>
      {s.status === 'done' && <span aria-hidden>✓</span>}
      {STATUS_TEXT[s.status]}
      {s.detail && <span className="text-muted">· {s.detail}</span>}
    </span>
  );
}

/**
 * Setup overview: every admin group as a card, each item with its setup status and a "Continue setup"
 * link to the first item that is not done. Department setup (the guided path) is offered first.
 */
export default async function AdminIndex() {
  const ctx = await getRequestContext();
  const sections = visibleAdminSectionsFor(ctx);
  if (sections.length === 0) return <Forbidden reason="no admin permissions" />;
  const status = await loadSetupStatus(ctx, sections);
  const setup = sections.flatMap((s) => s.items).find((i) => i.href === '/admin/setup');
  const setupStatus = setup ? status.get(setup.href)?.status : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Setup overview</h1>
        <p className="mt-1 text-muted">Every part of SomaOS your department can configure, grouped. Each section opens a guided page.</p>
      </div>

      {setup && (
        <section aria-labelledby="guided-setup" className="rounded-lg border border-brand bg-surface p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="guided-setup" className="text-lg font-semibold">Guided department setup</h2>
            <Badge s={status.get(setup.href)} />
          </div>
          <p className="mt-2">
            Walks through the essentials in order: basics, modules, org structure, ranks, shifts, shift pattern, credential types and seats.
            Each step saves as you go; stop any time and continue later.
          </p>
          <Link href={setup.href} className="mt-4 inline-flex min-h-11 items-center rounded-md bg-brand px-4 py-2 text-sm font-semibold text-on-brand hover:opacity-90">
            {setupStatus === 'in_progress' ? 'Continue department setup' : setupStatus === 'done' ? 'Run department setup again' : 'Start department setup'}
          </Link>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {sections.map((g) => {
          const items = g.items.filter((i) => i.href !== '/admin/setup');
          if (items.length === 0) return null;
          const nextUp = items.find((i) => {
            const st = status.get(i.href)?.status;
            return st === 'in_progress' || st === 'not_started';
          });
          const headingId = `group-${g.key}`;
          return (
            <section key={g.key} aria-labelledby={headingId} className="flex flex-col rounded-lg border border-line bg-surface p-6 shadow-sm">
              <h2 id={headingId} className="text-lg font-semibold">{g.label}</h2>
              <p className="mt-1 text-sm text-muted">{g.description}</p>
              <ul className="mt-4 flex-1 divide-y divide-line">
                {items.map((i) => (
                  <li key={i.href} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <Link className="font-medium underline-offset-4 hover:underline" href={i.href}>{i.label}</Link>
                      {i.description && <p className="text-sm text-muted">{i.description}</p>}
                    </div>
                    <Badge s={status.get(i.href)} />
                  </li>
                ))}
              </ul>
              <div className="mt-4">
                {nextUp ? (
                  <Link href={nextUp.href} className="inline-flex min-h-11 items-center rounded-md border border-line px-4 py-2 text-sm font-semibold hover:bg-bg">
                    Continue setup: {nextUp.label}
                  </Link>
                ) : (
                  <p className="text-sm text-muted">Nothing left to set up here.</p>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
