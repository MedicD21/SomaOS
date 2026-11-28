import Link from 'next/link';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadCabinetTypes, loadKitTypes, loadUnitTypes } from '@/server/inventory/depth';
import { loadItems, loadLocations } from '@/server/inventory/stock';
import { ArchiveCabinetTypeForm, ArchiveKitTypeForm } from '../../inventory/depth-forms';
import { ArchiveItemForm, ArchiveLocationForm } from '../../inventory/forms';

/** Overview of items, locations, cabinets and kit types; additions are made in the inventory setup wizard. */
export default async function InventoryAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('inventory')) return <Forbidden reason="assets and inventory are not enabled for this department" />;
  const d = check(ctx, 'inventory.stock.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const data = await withCtxDb(ctx, async (tx) => ({
    items: await loadItems(tx, true),
    locations: await loadLocations(tx, true),
    cabinets: await loadCabinetTypes(tx, true),
    kitTypes: await loadKitTypes(tx, true),
    unitTypes: await loadUnitTypes(tx),
  }));
  const carriedBy = (cabinetId: string) => data.unitTypes.filter((u) => u.cabinetIds.includes(cabinetId)).map((u) => u.label);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Items and locations</h1>
      <p className="text-muted">The supplies you stock, where they live, the cabinets units carry and the kits they hold. Archiving keeps all history.</p>
      <p><Link className="inline-flex min-h-11 items-center rounded-md border border-line px-4 font-medium underline" href="/admin/inventory/setup">Set up inventory step by step</Link></p>
      <section aria-labelledby="items">
        <h2 id="items" className="mb-3 text-lg font-semibold">Items</h2>
        {data.items.length === 0 ? <p>No items yet.</p> : (
          <ul aria-label="Items" className="space-y-2">
            {data.items.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
                <span><span className="font-medium">{i.name}</span> <span className="text-sm text-muted">· {i.unit}{i.archived ? ' · archived' : ''}</span></span>
                <ArchiveItemForm id={i.id} label={i.name} archived={i.archived} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="locations">
        <h2 id="locations" className="mb-3 text-lg font-semibold">Locations</h2>
        {data.locations.length === 0 ? <p>No locations yet.</p> : (
          <ul aria-label="Locations" className="space-y-2">
            {data.locations.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
                <span><span className="font-medium">{l.path}</span> <span className="text-sm text-muted">· {l.kind}{l.archived ? ' · archived' : ''}</span></span>
                {!l.archived && <ArchiveLocationForm id={l.id} label={l.path} />}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="cabinets">
        <h2 id="cabinets" className="mb-3 text-lg font-semibold">Cabinet types</h2>
        {data.cabinets.length === 0 ? <p>No cabinet types yet.</p> : (
          <ul aria-label="Cabinet types" className="space-y-2">
            {data.cabinets.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
                <span>
                  <span className="font-medium">{c.label}</span>{' '}
                  <span className="text-sm text-muted">· {c.items.length} items{carriedBy(c.id).length ? ` · on ${carriedBy(c.id).join(', ')}` : ''}{c.archived ? ' · archived' : ''}</span>
                </span>
                <ArchiveCabinetTypeForm id={c.id} label={c.label} archived={c.archived} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="kits">
        <h2 id="kits" className="mb-3 text-lg font-semibold">Kit types</h2>
        {data.kitTypes.length === 0 ? <p>No kit types yet.</p> : (
          <ul aria-label="Kit types" className="space-y-2">
            {data.kitTypes.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
                <span>
                  <span className="font-medium">{k.label}</span>{' '}
                  <span className="text-sm text-muted">
                    · {k.items.length} items{k.trackId ? ' · tracked by ID' : ''}{k.requireSeal ? ' · sealed' : ''}{k.inspect ? ' · inspected' : ' · verify only'}{k.archived ? ' · archived' : ''}
                  </span>
                </span>
                <ArchiveKitTypeForm id={k.id} label={k.label} archived={k.archived} />
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-sm"><Link className="underline" href="/inventory/kits">Kits and where they are</Link></p>
      </section>
    </div>
  );
}
