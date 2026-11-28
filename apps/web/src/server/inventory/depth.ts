import 'server-only';
import type { Tx } from '@/server/db';

/** Readers for cabinets, kits, supply requests, check schedules, maintenance and reorder lists (RLS applies). */

export type ContentsRow = { itemId: string; itemName: string; unit: string; par: number };
export type CabinetTypeRow = { id: string; key: string; label: string; archived: boolean; items: ContentsRow[] };
export type KitTypeRow = CabinetTypeRow & { trackId: boolean; requireSeal: boolean; inspect: boolean };
export type UnitTypeRow = { id: string; label: string; cabinetIds: string[] };
export type KitRow = {
  id: string; typeId: string; typeLabel: string; identifier: string | null; seal: string | null;
  assetId: string | null; assetName: string | null; memberId: string | null; memberName: string | null;
  requireSeal: boolean; inspect: boolean; lastInspected: Date | null; lastVerified: Date | null;
};
export type SupplyRequestRow = {
  id: string; source: string; status: string; requestedAt: Date; requestedBy: string; where: string | null; note: string | null;
  orgUnitId: string | null; lines: { itemName: string; unit: string; quantity: number }[];
};
export type ScheduleRow = { id: string; templateKey: string; templateLabel: string | null; assetTypeId: string; assetTypeLabel: string; frequency: string; weekday: number | null; statuses: string[] };
export type DueCheckRow = { templateId: string; templateLabel: string; assetId: string; assetName: string; frequency: string; due: boolean; lastCompletedAt: Date | null };
export type MaintenanceTypeRow = { id: string; key: string; label: string; archived: boolean };
export type MaintenanceScheduleRow = { id: string; assetTypeId: string; assetTypeLabel: string; typeId: string; typeLabel: string; kind: string; intervalDays: number | null; month: number | null; day: number | null };
export type MaintenanceDueRow = { assetId: string; assetName: string; typeLabel: string; lastDone: string | null; dueOn: string; state: 'overdue' | 'due' | 'ok' };
export type ReorderRow = { locationId: string; itemId: string; itemName: string; unit: string; onHand: number; min: number; max: number; orderQty: number };
export type CountRow = { id: string; kind: string; label: string; performedAt: Date; by: string; shortCount: number; lines: { itemName: string; par: number; onHand: number; expiresOn: string | null; lot: string | null }[] };

const n = (v: string | number | null) => (v === null ? 0 : Number(v));

async function contents(tx: Tx, table: 'cabinet_type_items' | 'kit_type_items', col: 'cabinet_type_id' | 'kit_type_id'): Promise<Map<string, ContentsRow[]>> {
  const rows = await tx<{ owner: string; item_id: string; name: string; unit: string; par: string }[]>`
    select c.${tx(col)} as owner, c.item_id, i.name, i.unit, c.par from ${tx(table)} c join items i on i.id = c.item_id
    where c.archived_at is null order by c.sort, i.name limit 5000`;
  const map = new Map<string, ContentsRow[]>();
  for (const r of rows) map.set(r.owner, [...(map.get(r.owner) ?? []), { itemId: r.item_id, itemName: r.name, unit: r.unit, par: n(r.par) }]);
  return map;
}

export async function loadCabinetTypes(tx: Tx, includeArchived = false): Promise<CabinetTypeRow[]> {
  const items = await contents(tx, 'cabinet_type_items', 'cabinet_type_id');
  const rows = await tx<{ id: string; key: string; label: string; archived: boolean }[]>`
    select id, key, label, archived_at is not null as archived from cabinet_types where ${includeArchived} or archived_at is null order by archived_at nulls first, label limit 500`;
  return rows.map((r) => ({ ...r, items: items.get(r.id) ?? [] }));
}

export async function loadKitTypes(tx: Tx, includeArchived = false): Promise<KitTypeRow[]> {
  const items = await contents(tx, 'kit_type_items', 'kit_type_id');
  const rows = await tx<{ id: string; key: string; label: string; archived: boolean; track_id: boolean; require_seal: boolean; inspect: boolean }[]>`
    select id, key, label, archived_at is not null as archived, track_id, require_seal, inspect from kit_types
    where ${includeArchived} or archived_at is null order by archived_at nulls first, label limit 500`;
  return rows.map((r) => ({ id: r.id, key: r.key, label: r.label, archived: r.archived, trackId: r.track_id, requireSeal: r.require_seal, inspect: r.inspect, items: items.get(r.id) ?? [] }));
}

/** Asset types with the cabinets each carries (in order). */
export async function loadUnitTypes(tx: Tx): Promise<UnitTypeRow[]> {
  const rows = await tx<{ id: string; label: string; cabinet_ids: string[] | null }[]>`
    select t.id, t.label,
      (select array_agg(u.cabinet_type_id order by u.sort) from unit_type_cabinets u where u.asset_type_id = t.id and u.archived_at is null) as cabinet_ids
    from asset_types t where t.archived_at is null order by t.label limit 500`;
  return rows.map((r) => ({ id: r.id, label: r.label, cabinetIds: r.cabinet_ids ?? [] }));
}

export async function loadKits(tx: Tx, f: { assetId?: string } = {}): Promise<KitRow[]> {
  const rows = await tx<{ id: string; type_id: string; type_label: string; identifier: string | null; seal_number: string | null; asset_id: string | null; asset_name: string | null; member_id: string | null; member_name: string | null; require_seal: boolean; inspect: boolean; last_inspected: Date | null; last_verified: Date | null }[]>`
    select k.id, k.kit_type_id as type_id, t.label as type_label, k.identifier, k.seal_number, k.asset_id, a.name as asset_name,
           k.member_id, m.last_name || ', ' || m.first_name as member_name, t.require_seal, t.inspect,
           (select max(e.occurred_at) from kit_events e where e.kit_id = k.id and e.kind = 'inspected') as last_inspected,
           (select max(e.occurred_at) from kit_events e where e.kit_id = k.id and e.kind = 'verified') as last_verified
    from kits k join kit_types t on t.id = k.kit_type_id left join assets a on a.id = k.asset_id left join members m on m.id = k.member_id
    where k.archived_at is null ${f.assetId ? tx`and k.asset_id = ${f.assetId}` : tx``}
    order by t.label, k.identifier nulls last limit 500`;
  return rows.map((r) => ({
    id: r.id, typeId: r.type_id, typeLabel: r.type_label, identifier: r.identifier, seal: r.seal_number, assetId: r.asset_id, assetName: r.asset_name,
    memberId: r.member_id, memberName: r.member_name, requireSeal: r.require_seal, inspect: r.inspect, lastInspected: r.last_inspected, lastVerified: r.last_verified,
  }));
}

export async function loadSupplyRequests(tx: Tx, status: 'open' | 'closed' = 'open'): Promise<SupplyRequestRow[]> {
  const rows = await tx<{ id: string; source: string; status: string; requested_at: Date; by: string; asset: string | null; unit: string | null; note: string | null; org_unit_id: string | null }[]>`
    select r.id, r.source, r.status, r.requested_at, m.last_name || ', ' || m.first_name as by, a.name as asset, o.name as unit, r.note, r.org_unit_id
    from supply_requests r join members m on m.id = r.requested_by left join assets a on a.id = r.asset_id left join org_units o on o.id = r.org_unit_id
    where ${status === 'open' ? tx`r.status = 'open'` : tx`r.status <> 'open'`}
    order by r.requested_at desc limit 100`;
  const ids = rows.map((r) => r.id);
  const lines = ids.length
    ? await tx<{ request_id: string; name: string; unit: string; quantity: string }[]>`
        select l.request_id, i.name, i.unit, l.quantity from supply_request_lines l join items i on i.id = l.item_id where l.request_id in ${tx(ids)} order by i.name`
    : [];
  return rows.map((r) => ({
    id: r.id, source: r.source, status: r.status, requestedAt: r.requested_at, requestedBy: r.by, where: r.asset ?? r.unit, note: r.note, orgUnitId: r.org_unit_id,
    lines: lines.filter((l) => l.request_id === r.id).map((l) => ({ itemName: l.name, unit: l.unit, quantity: n(l.quantity) })),
  }));
}

export async function loadSchedules(tx: Tx): Promise<ScheduleRow[]> {
  const rows = await tx<{ id: string; template_key: string; template_label: string | null; asset_type_id: string; type_label: string; frequency: string; weekday: number | null; asset_statuses: string[] }[]>`
    select s.id, s.template_key, (select t.label from checklist_templates t where t.key = s.template_key and t.active) as template_label,
           s.asset_type_id, at.label as type_label, s.frequency, s.weekday, s.asset_statuses
    from checklist_schedules s join asset_types at on at.id = s.asset_type_id where s.archived_at is null order by at.label, s.template_key limit 500`;
  return rows.map((r) => ({ id: r.id, templateKey: r.template_key, templateLabel: r.template_label, assetTypeId: r.asset_type_id, assetTypeLabel: r.type_label, frequency: r.frequency, weekday: r.weekday, statuses: r.asset_statuses }));
}

export async function loadDueChecks(tx: Tx, f: { assetId?: string } = {}): Promise<DueCheckRow[]> {
  const rows = await tx<{ template_id: string; template_label: string; asset_id: string; asset_name: string; frequency: string; due: boolean; last_completed_at: Date | null }[]>`
    select template_id, template_label, asset_id, asset_name, frequency, due, last_completed_at from checklist_due
    where true ${f.assetId ? tx`and asset_id = ${f.assetId}` : tx``}
    order by due desc, asset_name, template_label limit 500`;
  return rows.map((r) => ({ templateId: r.template_id, templateLabel: r.template_label, assetId: r.asset_id, assetName: r.asset_name, frequency: r.frequency, due: r.due, lastCompletedAt: r.last_completed_at }));
}

export async function loadMaintenanceTypes(tx: Tx, includeArchived = false): Promise<MaintenanceTypeRow[]> {
  const rows = await tx<MaintenanceTypeRow[]>`
    select id, key, label, archived_at is not null as archived from maintenance_types where ${includeArchived} or archived_at is null order by archived_at nulls first, label limit 200`;
  return [...rows];
}

export async function loadMaintenanceSchedules(tx: Tx): Promise<MaintenanceScheduleRow[]> {
  const rows = await tx<{ id: string; asset_type_id: string; type_label: string; mt_id: string; mt_label: string; kind: string; interval_days: number | null; due_month: number | null; due_day: number | null }[]>`
    select s.id, s.asset_type_id, at.label as type_label, s.maintenance_type_id as mt_id, mt.label as mt_label, s.kind, s.interval_days, s.due_month, s.due_day
    from maintenance_schedules s join asset_types at on at.id = s.asset_type_id join maintenance_types mt on mt.id = s.maintenance_type_id
    where s.archived_at is null order by at.label, mt.label limit 500`;
  return rows.map((r) => ({ id: r.id, assetTypeId: r.asset_type_id, assetTypeLabel: r.type_label, typeId: r.mt_id, typeLabel: r.mt_label, kind: r.kind, intervalDays: r.interval_days, month: r.due_month, day: r.due_day }));
}

/** Due and overdue maintenance (state 'ok' is left out unless asked for). */
export async function loadMaintenanceDue(tx: Tx, f: { assetId?: string; includeOk?: boolean } = {}): Promise<MaintenanceDueRow[]> {
  const rows = await tx<{ asset_id: string; asset_name: string; maintenance_label: string; last_done: string | null; due_on: string; state: 'overdue' | 'due' | 'ok' }[]>`
    select asset_id, asset_name, maintenance_label, to_char(last_done, 'YYYY-MM-DD') as last_done, to_char(due_on, 'YYYY-MM-DD') as due_on, state
    from maintenance_due
    where (${f.includeOk ?? false} or state <> 'ok') ${f.assetId ? tx`and asset_id = ${f.assetId}` : tx``}
    order by due_on, asset_name limit 500`;
  return rows.map((r) => ({ assetId: r.asset_id, assetName: r.asset_name, typeLabel: r.maintenance_label, lastDone: r.last_done, dueOn: r.due_on, state: r.state }));
}

export async function loadReorder(tx: Tx): Promise<ReorderRow[]> {
  const rows = await tx<{ location_id: string; item_id: string; name: string; unit: string; on_hand: string; min: string; max: string; order_qty: string }[]>`
    select r.location_id, r.item_id, i.name, i.unit, r.on_hand, r.min, r.max, r.order_qty
    from reorder_needed r join items i on i.id = r.item_id order by i.name limit 500`;
  return rows.map((r) => ({ locationId: r.location_id, itemId: r.item_id, itemName: r.name, unit: r.unit, onHand: n(r.on_hand), min: n(r.min), max: n(r.max), orderQty: n(r.order_qty) }));
}

/** Recent cabinet checks and kit inspections for a unit. */
export async function loadRecentCounts(tx: Tx, assetId: string, limit = 10): Promise<CountRow[]> {
  const rows = await tx<{ id: string; kind: string; label: string; performed_at: Date; by: string; short_count: number }[]>`
    select c.id, c.kind, coalesce(ct.label, kt.label) as label, c.performed_at, m.last_name || ', ' || m.first_name as by, c.short_count
    from stock_counts c join members m on m.id = c.performed_by
    left join cabinet_types ct on ct.id = c.cabinet_type_id
    left join kits k on k.id = c.kit_id left join kit_types kt on kt.id = k.kit_type_id
    where c.asset_id = ${assetId} order by c.performed_at desc limit ${limit}`;
  const ids = rows.map((r) => r.id);
  const lines = ids.length
    ? await tx<{ count_id: string; name: string; par: string; on_hand: string; expires_on: string | null; lot: string | null }[]>`
        select l.count_id, i.name, l.par, l.on_hand, to_char(l.expires_on, 'YYYY-MM-DD') as expires_on, l.lot
        from stock_count_lines l join items i on i.id = l.item_id where l.count_id in ${tx(ids)} order by i.name`
    : [];
  return rows.map((r) => ({
    id: r.id, kind: r.kind, label: r.label, performedAt: r.performed_at, by: r.by, shortCount: r.short_count,
    lines: lines.filter((l) => l.count_id === r.id).map((l) => ({ itemName: l.name, par: n(l.par), onHand: n(l.on_hand), expiresOn: l.expires_on, lot: l.lot })),
  }));
}

export async function loadMemberOptions(tx: Tx): Promise<{ id: string; label: string }[]> {
  const rows = await tx<{ id: string; label: string }[]>`
    select id, last_name || ', ' || first_name as label from members where status = 'active' order by last_name, first_name limit 2000`;
  return [...rows];
}
