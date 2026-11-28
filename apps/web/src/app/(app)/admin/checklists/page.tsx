import Link from 'next/link';
import { Forbidden } from '@/components/forbidden';
import { getRequestContext, check, withCtxDb } from '@/server/context';
import { loadTemplates } from '@/server/inventory/checklists';
import { loadSchedules } from '@/server/inventory/depth';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Overview of checklists and their schedules; changes are made in the checklist setup wizard. */
export default async function ChecklistsAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  const d = check(ctx, 'inventory.check.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const data = await withCtxDb(ctx, async (tx) => ({ templates: await loadTemplates(tx), schedules: await loadSchedules(tx) }));
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Checklists</h1>
      <p className="text-muted">
        Questionnaires such as a daily truck check. Saving a checklist creates a new version; completed checks keep the version they answered.
        The starter checklists are generic examples: edit them to match your department.
      </p>
      <p><Link className="inline-flex min-h-11 items-center rounded-md border border-line px-4 font-medium underline" href="/admin/checklists/setup">Set up checklists step by step</Link></p>
      <section aria-labelledby="cl">
        <h2 id="cl" className="mb-3 text-lg font-semibold">Checklists</h2>
        {data.templates.length === 0 ? <p>No checklists yet.</p> : (
          <ul aria-label="Checklists" className="space-y-2">
            {data.templates.map((t) => (
              <li key={t.id} className="rounded-lg border border-line bg-surface p-3">
                <span className="font-medium">{t.label}</span>{' '}
                <span className="text-sm text-muted">· version {t.version} · {t.items.length} items · {t.assetTypeLabel ?? 'Station check'}
                  {t.items.some((i) => i.kind === 'choice') ? ' · has multiple-choice items' : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="sched">
        <h2 id="sched" className="mb-3 text-lg font-semibold">Schedules per unit type</h2>
        {data.schedules.length === 0 ? <p>No checklists are scheduled yet.</p> : (
          <ul aria-label="Checklist schedules" className="space-y-2">
            {data.schedules.map((s) => (
              <li key={s.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                <span className="font-medium">{s.templateLabel ?? s.templateKey}</span> on {s.assetTypeLabel}:{' '}
                {s.frequency === 'daily' ? 'every day' : s.frequency === 'weekly' ? `every ${WEEKDAYS[s.weekday ?? 0]}` : 'on demand'}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
