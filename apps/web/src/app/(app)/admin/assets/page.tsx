import Link from 'next/link';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadAssetTypes } from '@/server/inventory/assets';
import { loadMaintenanceSchedules, loadMaintenanceTypes } from '@/server/inventory/depth';
import { ArchiveTypeForm } from '../../assets/forms';
import { ArchiveMaintenanceTypeForm } from '../../inventory/depth-forms';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Overview of asset types and maintenance; additions are made in the asset setup wizard. */
export default async function AssetTypesAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  const d = check(ctx, 'inventory.asset.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const data = await withCtxDb(ctx, async (tx) => ({
    types: await loadAssetTypes(tx, true),
    maintenanceTypes: await loadMaintenanceTypes(tx, true),
    schedules: await loadMaintenanceSchedules(tx),
  }));
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Asset types</h1>
      <p className="text-muted">
        Types group your assets (apparatus, monitors, cots, turnout gear…) and carry their maintenance schedules. Fields every asset can carry are managed under{' '}
        <Link className="underline" href="/admin/custom-fields?entity=asset">Custom fields → Asset fields</Link>. Archiving keeps all history.
      </p>
      <p><Link className="inline-flex min-h-11 items-center rounded-md border border-line px-4 font-medium underline" href="/admin/assets/setup">Set up assets and maintenance step by step</Link></p>
      <section aria-labelledby="types">
        <h2 id="types" className="mb-3 text-lg font-semibold">Types</h2>
        <ul aria-label="Asset types" className="space-y-3">
          {data.types.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-4">
              <span><span className="font-semibold">{t.label}</span> <span className="text-sm text-muted">· {t.category}{t.archived ? ' · archived' : ''}</span></span>
              <ArchiveTypeForm id={t.id} label={t.label} archived={t.archived} />
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="mt">
        <h2 id="mt" className="mb-3 text-lg font-semibold">Maintenance types</h2>
        {data.maintenanceTypes.length === 0 ? <p>No maintenance types yet.</p> : (
          <ul aria-label="Maintenance types" className="space-y-2">
            {data.maintenanceTypes.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
                <span className="font-medium">{m.label}{m.archived ? <span className="text-sm text-muted"> · archived</span> : null}</span>
                <ArchiveMaintenanceTypeForm id={m.id} label={m.label} archived={m.archived} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="ms">
        <h2 id="ms" className="mb-3 text-lg font-semibold">Preventive-maintenance schedules</h2>
        {data.schedules.length === 0 ? <p>No maintenance is scheduled yet.</p> : (
          <ul aria-label="Maintenance schedules" className="space-y-2">
            {data.schedules.map((s) => (
              <li key={s.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                <span className="font-medium">{s.typeLabel}</span> on {s.assetTypeLabel}:{' '}
                {s.kind === 'interval' ? `every ${s.intervalDays} days` : `every year on ${MONTHS[(s.month ?? 1) - 1]} ${s.day}`}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
