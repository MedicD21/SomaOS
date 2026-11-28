import 'server-only';
import type { InventorySetupContext } from '@/app/(app)/admin/inventory/setup/inventory-wizards';
import { check, withCtxDb, type RequestContext } from '@/server/context';
import { loadAssetTypes, loadUnits } from './assets';
import { loadTemplates } from './checklists';
import { loadCabinetTypes, loadKitTypes, loadMaintenanceSchedules, loadMaintenanceTypes, loadSchedules, loadUnitTypes } from './depth';
import { loadItems, loadLocations } from './stock';

/** Everything the inventory, asset and checklist wizards show; re-read on every render so lists refresh after each save. */
export async function loadInventorySetupContext(ctx: RequestContext): Promise<InventorySetupContext> {
  const can = {
    stock: check(ctx, 'inventory.stock.manage').allowed,
    check: check(ctx, 'inventory.check.manage').allowed,
    asset: check(ctx, 'inventory.asset.manage').allowed,
  };
  return withCtxDb(ctx, async (tx) => {
    const [locations, items, units, assetTypes, unitTypes, cabinets, kitTypes, templates, schedules, maintenanceTypes, maintenanceSchedules] = [
      await loadLocations(tx), await loadItems(tx), await loadUnits(tx), await loadAssetTypes(tx), await loadUnitTypes(tx),
      await loadCabinetTypes(tx), await loadKitTypes(tx), await loadTemplates(tx), await loadSchedules(tx),
      await loadMaintenanceTypes(tx), await loadMaintenanceSchedules(tx),
    ];
    const reorder = await tx<{ location_id: string; item_id: string; min: string; par: string }[]>`
      select location_id, item_id, min, par from par_levels order by location_id limit 2000`;
    return {
      can,
      locations: locations.map((l) => ({ id: l.id, label: l.path, kind: l.kind })),
      items: items.map((i) => ({ id: i.id, label: `${i.name} (${i.unit})` })),
      units,
      assetTypes: assetTypes.map((t) => ({ id: t.id, label: t.label, category: t.category })),
      unitTypes,
      cabinets: cabinets.map((c) => ({ id: c.id, label: c.label, lines: c.items.map((i) => ({ item: i.itemId, par: i.par })) })),
      kitTypes: kitTypes.map((k) => ({ id: k.id, label: k.label, trackId: k.trackId, requireSeal: k.requireSeal, inspect: k.inspect, lines: k.items.map((i) => ({ item: i.itemId, par: i.par })) })),
      templates: templates.map((t) => ({ id: t.id, key: t.key, label: t.label, version: t.version, assetTypeId: t.assetTypeId, logFailure: t.logFailure, items: t.items })),
      schedules,
      maintenanceTypes: maintenanceTypes.map((m) => ({ id: m.id, label: m.label })),
      maintenanceSchedules,
      reorderLevels: reorder.map((r) => ({ locationId: r.location_id, itemId: r.item_id, min: Number(r.min), max: Number(r.par) })),
    };
  });
}
