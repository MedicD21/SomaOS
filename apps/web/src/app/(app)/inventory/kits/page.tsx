import Link from 'next/link';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { loadAssets } from '@/server/inventory/assets';
import { loadKitTypes, loadKits, loadMemberOptions } from '@/server/inventory/depth';
import { AddKitForm, ArchiveKitForm, AssignKitForm } from '../depth-forms';

/** Kits and bags: where each one is (a unit, a person or stock), with add and move for stock managers. */
export default async function KitsPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  if (!hasAny(ctx, 'inventory.stock.view') && !hasAny(ctx, 'inventory.check.perform')) return <Forbidden reason="inventory.stock.view is required" />;
  const canManage = hasAny(ctx, 'inventory.stock.manage');
  const data = await withCtxDb(ctx, async (tx) => ({
    kits: await loadKits(tx),
    kitTypes: await loadKitTypes(tx),
    units: hasAny(ctx, 'inventory.asset.view') ? (await loadAssets(tx)).filter((a) => a.status !== 'retired') : [],
    members: canManage ? await loadMemberOptions(tx) : [],
  }));
  const unitOpts = data.units.map((u) => ({ id: u.id, label: u.name }));
  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/inventory">← Inventory</Link></p>
      <h1 className="text-2xl font-bold">Kits and bags</h1>
      <p className="text-muted">Kit types, their contents and flags are set up under Admin → Items and locations. Verify and inspect kits from the unit inspection under Checks.</p>
      {canManage && data.kitTypes.length > 0 && (
        <Card title="Add a kit"><AddKitForm kitTypes={data.kitTypes.map((k) => ({ id: k.id, label: k.label, trackId: k.trackId, requireSeal: k.requireSeal }))} units={unitOpts} members={data.members} /></Card>
      )}
      {data.kits.length === 0 ? <p>No kits yet.</p> : (
        <ul aria-label="Kits" className="space-y-3">
          {data.kits.map((k) => {
            const label = `${k.typeLabel}${k.identifier ? ` ${k.identifier}` : ''}`;
            return (
              <li key={k.id} className="space-y-2 rounded-lg border border-line bg-surface p-3">
                <p>
                  <span className="font-medium">{label}</span>{' '}
                  <span className="text-sm text-muted">· {k.assetName ? `on ${k.assetName}` : k.memberName ? `checked out to ${k.memberName}` : 'in stock'}{k.requireSeal ? ` · seal ${k.seal ?? 'not recorded'}` : ''}</span>
                </p>
                {canManage && (
                  <details>
                    <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">Move or archive {label}</summary>
                    <div className="space-y-3">
                      <AssignKitForm kitId={k.id} label={label} units={unitOpts} members={data.members} />
                      <ArchiveKitForm kitId={k.id} label={label} />
                    </div>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
