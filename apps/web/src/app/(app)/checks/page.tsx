import Link from 'next/link';
import { choiceOf } from '@soma/validators';
import { Forbidden } from '@/components/forbidden';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { loadAssets } from '@/server/inventory/assets';
import { loadCompletions, loadTemplates } from '@/server/inventory/checklists';
import { loadDueChecks, loadUnitTypes } from '@/server/inventory/depth';

export default async function ChecksPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  if (!hasAny(ctx, 'inventory.check.perform') && !hasAny(ctx, 'inventory.asset.view')) return <Forbidden reason="no permission to complete checks" />;
  const canPerform = hasAny(ctx, 'inventory.check.perform');
  const data = await withCtxDb(ctx, async (tx) => {
    const unitTypes = await loadUnitTypes(tx);
    const withCabinets = new Set(unitTypes.filter((u) => u.cabinetIds.length > 0).map((u) => u.id));
    const assets = hasAny(ctx, 'inventory.asset.view') ? await loadAssets(tx) : [];
    return {
      templates: await loadTemplates(tx),
      recent: await loadCompletions(tx, { limit: 20 }),
      due: await loadDueChecks(tx),
      units: assets.filter((a) => a.status !== 'retired' && withCabinets.has(a.typeId)),
    };
  });
  const dueNow = data.due.filter((d) => d.due);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Checks</h1>
      <p className="text-muted">Rig checks, unit inspections and station checks. Failed items are recorded on the asset’s history; nothing changes its status automatically.</p>

      <section aria-labelledby="due">
        <h2 id="due" className="mb-3 text-lg font-semibold">Due now</h2>
        {dueNow.length === 0 ? <p>No scheduled checks are due.</p> : (
          <ul aria-label="Checks due" className="space-y-2">
            {dueNow.map((d) => (
              <li key={`${d.templateId}-${d.assetId}`} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
                <span><span className="font-medium">{d.templateLabel}</span> · {d.assetName} <span className="text-sm text-muted">· {d.frequency === 'daily' ? 'daily' : 'weekly'}</span></span>
                {canPerform && <Link className="inline-flex min-h-11 items-center underline" href={`/checks/${d.templateId}?asset=${d.assetId}`}>Start {d.templateLabel} for {d.assetName}</Link>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.units.length > 0 && (
        <section aria-labelledby="units">
          <h2 id="units" className="mb-3 text-lg font-semibold">Unit inspections</h2>
          <p className="mb-2 text-sm text-muted">Count each cabinet against PAR and verify or inspect the kits on the unit. Anything below PAR becomes a supply request.</p>
          <ul aria-label="Units" className="flex flex-wrap gap-2">
            {data.units.map((u) => (
              <li key={u.id}><Link className="inline-flex min-h-11 items-center rounded-md border border-line px-3 underline" href={`/checks/unit/${u.id}`}>Inspect {u.name}</Link></li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="all">
        <h2 id="all" className="mb-3 text-lg font-semibold">All checklists</h2>
        <ul aria-label="Checklists" className="space-y-3">
          {data.templates.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-4">
              <span><span className="font-semibold">{t.label}</span> <span className="text-sm text-muted">· {t.assetTypeLabel ?? 'Station check'} · {t.items.length} items</span></span>
              {canPerform && <Link className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm underline" href={`/checks/${t.id}`}>Start {t.label}</Link>}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="recent">
        <h2 id="recent" className="mb-3 text-lg font-semibold">Recent checks</h2>
        {data.recent.length === 0 ? <p>No checks recorded yet.</p> : (
          <ul aria-label="Recent checks" className="space-y-2">
            {data.recent.map((c) => {
              const flagged = c.items.flatMap((i) => {
                const a = c.answers[i.key];
                if (i.kind === 'pass_fail' && a === 'fail') return [`${i.label}: fail`];
                const ch = choiceOf(i, a);
                if (ch && ch.option.result !== 'pass') return [`${i.label}: ${ch.option.label}${ch.comment ? ` (${ch.comment})` : ''}`];
                return [];
              });
              return (
                <li key={c.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                  <span className="font-medium">{c.templateLabel}</span> (v{c.version}) · {c.assetName ?? c.unitName ?? 'Station'} · {c.completedBy} ·{' '}
                  {c.failedCount === 0 ? 'All passed' : `${c.failedCount} failed`}{c.warnCount > 0 ? ` · ${c.warnCount} warning(s)` : ''}
                  {flagged.length > 0 && <ul className="mt-1 list-disc pl-5">{flagged.map((f) => <li key={f}>{f}</li>)}</ul>}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
