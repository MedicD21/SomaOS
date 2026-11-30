import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { loadAsset } from '@/server/inventory/assets';
import { loadCabinetTypes, loadDueChecks, loadKitTypes, loadKits, loadRecentCounts, loadUnitTypes } from '@/server/inventory/depth';
import { CabinetCheckForm, InspectKitForm, VerifyKitForm } from '../../../inventory/depth-forms';

const when = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace('T', ' ') : 'never');

/** Unit inspection: cabinets against PAR, kits on the unit, and the unit's scheduled checklists. */
export default async function UnitInspectionPage({ params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params;
  if (!z.uuid().safeParse(assetId).success) notFound();
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  if (!hasAny(ctx, 'inventory.check.perform')) return <Forbidden reason="inventory.check.perform is required" />;
  const data = await withCtxDb(ctx, async (tx) => {
    const found = await loadAsset(tx, assetId);
    if (!found) return null;
    const unitType = (await loadUnitTypes(tx)).find((u) => u.id === found.asset.typeId);
    const cabinets = await loadCabinetTypes(tx);
    const kitTypes = new Map((await loadKitTypes(tx)).map((k) => [k.id, k]));
    return {
      asset: found.asset,
      cabinets: (unitType?.cabinetIds ?? []).map((id) => cabinets.find((c) => c.id === id)).filter((c) => c !== undefined),
      kits: (await loadKits(tx, { assetId })).map((k) => ({ ...k, items: kitTypes.get(k.typeId)?.items ?? [] })),
      due: await loadDueChecks(tx, { assetId }),
      recent: await loadRecentCounts(tx, assetId),
    };
  });
  if (!data) notFound();
  const { asset } = data;
  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/checks">← All checks</Link></p>
      <h1 className="text-2xl font-bold">Inspect {asset.name}</h1>
      <p className="text-muted">{asset.typeLabel}{asset.unitName ? ` · ${asset.unitName}` : ''}. Count each cabinet; anything below PAR opens a supply request.</p>

      <section aria-labelledby="questionnaires">
        <h2 id="questionnaires" className="mb-3 text-lg font-semibold">Checklists for this unit</h2>
        {data.due.length === 0 ? <p>No checklists are scheduled for this unit type.</p> : (
          <ul aria-label="Scheduled checklists" className="space-y-2">
            {data.due.map((d) => (
              <li key={d.templateId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
                <span><span className="font-medium">{d.templateLabel}</span> <span className="text-sm text-muted">· {d.frequency.replace('_', ' ')} · {d.due ? 'due' : 'done for now'}</span></span>
                <Link className="inline-flex min-h-11 items-center underline" href={`/checks/${d.templateId}?asset=${asset.id}`}>Start {d.templateLabel}</Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="cabinets" className="space-y-4">
        <h2 id="cabinets" className="text-lg font-semibold">Cabinets</h2>
        {data.cabinets.length === 0 ? <p>No cabinets are set up for this unit type.</p> : data.cabinets.map((c) => (
          <Card key={c.id} title={c.label}>
            {c.items.length === 0 ? <p>This cabinet has no contents yet.</p> : <CabinetCheckForm assetId={asset.id} cabinet={{ id: c.id, label: c.label, items: c.items }} />}
          </Card>
        ))}
      </section>

      <section aria-labelledby="kits" className="space-y-4">
        <h2 id="kits" className="text-lg font-semibold">Kits on this unit</h2>
        {data.kits.length === 0 ? <p>No kits are assigned to this unit.</p> : data.kits.map((k) => {
          const label = `${k.typeLabel}${k.identifier ? ` ${k.identifier}` : ''}`;
          return (
            <Card key={k.id} title={label}>
              <p className="mb-3 text-sm text-muted">
                {k.requireSeal ? `Seal ${k.seal ?? 'not recorded'} · ` : ''}Last verified {when(k.lastVerified)}{k.inspect ? ` · last inspected ${when(k.lastInspected)}` : ''}
              </p>
              <div className="space-y-4">
                <VerifyKitForm kitId={k.id} label={label} requireSeal={k.requireSeal} />
                {k.inspect && k.items.length > 0 && (
                  <details>
                    <summary className="min-h-11 cursor-pointer py-2 font-medium">Inspect contents of {label}</summary>
                    <InspectKitForm kit={{ id: k.id, label, requireSeal: k.requireSeal, items: k.items }} />
                  </details>
                )}
              </div>
            </Card>
          );
        })}
      </section>

      <section aria-labelledby="history">
        <h2 id="history" className="mb-3 text-lg font-semibold">Recent counts</h2>
        {data.recent.length === 0 ? <p>No counts yet.</p> : (
          <ul aria-label="Recent counts" className="space-y-2">
            {data.recent.map((r) => (
              <li key={r.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                <span className="font-medium">{r.label}</span> · {r.by} · {when(r.performedAt)} · {r.shortCount === 0 ? 'at PAR' : `${r.shortCount} below PAR`}
                {r.lines.some((l) => l.onHand < l.par || l.expiresOn) && (
                  <ul className="mt-1 list-disc pl-5">
                    {r.lines.filter((l) => l.onHand < l.par || l.expiresOn).map((l) => (
                      <li key={l.itemName}>{l.itemName}: {l.onHand} of {l.par}{l.expiresOn ? ` · expires ${l.expiresOn}` : ''}{l.lot ? ` · lot ${l.lot}` : ''}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
