'use server';
import {
  assignKitSchema, cabinetTypeSchema, checklistScheduleSchema, closeSupplyRequestSchema, countLinesFromForm, keyFromLabel, kitSchema,
  kitTypeSchema, maintenanceScheduleSchema, maintenanceTypeSchema, recordMaintenanceSchema, unitTypeCabinetsSchema,
} from '@soma/validators';
import type { ActionResult } from '@/server/actions';
import { runAdmin, runScoped, zodFieldErrors } from '@/server/actions';

/**
 * Server actions for cabinets with PAR, kits, counts, supply requests, checklist schedules and maintenance.
 * Each validates with zod and calls one scoped SQL function (RLS and the function's own checks apply).
 */

const s = (form: FormData, k: string) => form.get(k) ?? undefined;
const on = (form: FormData, k: string) => form.get(k) === 'on' || form.get(k) === 'true';

// Cabinets ---------------------------------------------------------------------------------------

export async function saveCabinetType(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = cabinetTypeSchema.safeParse({ id: form.get('id'), label: form.get('label'), key: s(form, 'key') ?? '', items: form.get('items') ?? '[]' });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('inventory.stock.manage', form, async (tx) => {
    await tx`select app.save_cabinet_type(${v.id}, ${v.key || keyFromLabel(v.label)}, ${v.label}, ${tx.json(v.items as never)})`;
    return `Saved ${v.label}`;
  });
}

export async function setCabinetTypeArchived(id: string, archived: boolean): Promise<ActionResult> {
  return runAdmin('inventory.stock.manage', null, async (tx) => {
    await tx`select app.archive_cabinet_type(${id}, ${archived})`;
    return archived ? 'Archived' : 'Restored';
  });
}

export async function setUnitTypeCabinets(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = unitTypeCabinetsSchema.safeParse({ assetTypeId: form.get('assetTypeId'), cabinetIds: form.getAll('cabinetIds') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('inventory.stock.manage', form, async (tx) => {
    await tx`select app.set_unit_type_cabinets(${v.assetTypeId}, ${v.cabinetIds}::uuid[])`;
    return 'Cabinets saved';
  });
}

// Kits -------------------------------------------------------------------------------------------

export async function saveKitType(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = kitTypeSchema.safeParse({
    id: form.get('id'), label: form.get('label'), key: s(form, 'key') ?? '', items: form.get('items') ?? '[]',
    trackId: on(form, 'trackId'), requireSeal: on(form, 'requireSeal'), inspect: on(form, 'inspect'),
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('inventory.stock.manage', form, async (tx) => {
    await tx`select app.save_kit_type(${v.id}, ${v.key || keyFromLabel(v.label)}, ${v.label}, ${v.trackId}, ${v.requireSeal}, ${v.inspect}, ${tx.json(v.items as never)})`;
    return `Saved ${v.label}`;
  });
}

export async function setKitTypeArchived(id: string, archived: boolean): Promise<ActionResult> {
  return runAdmin('inventory.stock.manage', null, async (tx) => {
    await tx`select app.archive_kit_type(${id}, ${archived})`;
    return archived ? 'Archived' : 'Restored';
  });
}

export async function createKit(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = kitSchema.safeParse({ kitTypeId: form.get('kitTypeId'), identifier: s(form, 'identifier'), assetId: form.get('assetId'), memberId: form.get('memberId'), seal: s(form, 'seal') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runScoped(['inventory.stock.manage'], async (tx) => {
    await tx`select app.create_kit(${v.kitTypeId}, ${v.identifier}, ${v.assetId}, ${v.memberId}, ${v.seal})`;
    return 'Kit added';
  });
}

export async function assignKit(kitId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = assignKitSchema.safeParse({ assetId: form.get('assetId'), memberId: form.get('memberId'), note: s(form, 'note') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runScoped(['inventory.stock.manage'], async (tx) => {
    await tx`select app.assign_kit(${kitId}, ${v.assetId}, ${v.memberId}, ${v.note})`;
    return 'Kit moved';
  });
}

export async function archiveKit(kitId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = String(form.get('reason') ?? '').trim();
  if (reason.length < 5) return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors: { reason: 'Explain why (at least 5 characters)' } };
  return runScoped(['inventory.stock.manage'], async (tx) => {
    await tx`select app.archive_kit(${kitId}, ${reason})`;
    return 'Kit archived';
  });
}

export async function verifyKit(kitId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const seal = String(form.get('seal') ?? '').trim() || null;
  const note = String(form.get('note') ?? '').trim().slice(0, 500) || null;
  return runScoped(['inventory.check.perform'], async (tx) => {
    await tx`select app.verify_kit(${kitId}, ${seal}, ${note})`;
    return 'Kit verified';
  });
}

// Counts ------------------------------------------------------------------------------------------

export async function recordCabinetCheck(assetId: string, cabinetId: string, itemIds: string[], _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const lines = countLinesFromForm(itemIds, form);
  if (!lines.ok) return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors: lines.fieldErrors };
  const note = String(form.get('note') ?? '').trim().slice(0, 500) || null;
  return runScoped(['inventory.check.perform'], async (tx) => {
    const [c] = await tx<{ id: string }[]>`select app.record_cabinet_check(${assetId}, ${cabinetId}, ${tx.json(lines.lines as never)}, ${note}) as id`;
    const [r] = await tx<{ short: number }[]>`select short_count as short from stock_counts where id = ${c!.id}`;
    return r && r.short > 0 ? `Check recorded: ${r.short} item(s) below PAR, a supply request was opened` : 'Check recorded: stocked to PAR';
  });
}

export async function inspectKit(kitId: string, itemIds: string[], _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const lines = countLinesFromForm(itemIds, form);
  if (!lines.ok) return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors: lines.fieldErrors };
  const seal = String(form.get('seal') ?? '').trim() || null;
  const note = String(form.get('note') ?? '').trim().slice(0, 500) || null;
  return runScoped(['inventory.check.perform'], async (tx) => {
    const [c] = await tx<{ id: string }[]>`select app.inspect_kit(${kitId}, ${tx.json(lines.lines as never)}, ${seal}, ${note}) as id`;
    const [r] = await tx<{ short: number }[]>`select short_count as short from stock_counts where id = ${c!.id}`;
    return r && r.short > 0 ? `Inspection recorded: ${r.short} item(s) below PAR, a supply request was opened` : 'Inspection recorded: stocked to PAR';
  });
}

// Supply requests ---------------------------------------------------------------------------------

export async function closeSupplyRequest(id: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = closeSupplyRequestSchema.safeParse({ status: form.get('status'), note: s(form, 'note') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runScoped(['inventory.stock.manage'], async (tx) => {
    await tx`select app.close_supply_request(${id}, ${v.status}, ${v.note})`;
    return v.status === 'filled' ? 'Marked filled' : 'Cancelled';
  });
}

// Checklist schedules -----------------------------------------------------------------------------

export async function saveChecklistSchedule(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = checklistScheduleSchema.safeParse({
    templateKey: form.get('templateKey'), assetTypeId: form.get('assetTypeId'), frequency: form.get('frequency'), weekday: s(form, 'weekday') ?? '',
    statuses: form.getAll('statuses'),
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('inventory.check.manage', form, async (tx) => {
    await tx`select app.set_checklist_schedule(${v.templateKey}, ${v.assetTypeId}, ${v.frequency}, ${v.weekday}, ${v.statuses}::text[])`;
    return 'Schedule saved';
  });
}

export async function archiveChecklistSchedule(id: string): Promise<ActionResult> {
  return runAdmin('inventory.check.manage', null, async (tx) => {
    await tx`select app.archive_checklist_schedule(${id})`;
    return 'Schedule removed';
  });
}

// Maintenance -------------------------------------------------------------------------------------

export async function saveMaintenanceType(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = maintenanceTypeSchema.safeParse({ id: form.get('id'), label: form.get('label'), key: s(form, 'key') ?? '' });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('inventory.asset.manage', form, async (tx) => {
    await tx`select app.save_maintenance_type(${v.id}, ${v.key || keyFromLabel(v.label)}, ${v.label})`;
    return `Saved ${v.label}`;
  });
}

export async function setMaintenanceTypeArchived(id: string, archived: boolean): Promise<ActionResult> {
  return runAdmin('inventory.asset.manage', null, async (tx) => {
    await tx`select app.archive_maintenance_type(${id}, ${archived})`;
    return archived ? 'Archived' : 'Restored';
  });
}

export async function saveMaintenanceSchedule(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = maintenanceScheduleSchema.safeParse({
    assetTypeId: form.get('assetTypeId'), maintenanceTypeId: form.get('maintenanceTypeId'), kind: form.get('kind'),
    intervalDays: s(form, 'intervalDays') ?? '', month: s(form, 'month') ?? '', day: s(form, 'day') ?? '',
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('inventory.asset.manage', form, async (tx) => {
    await tx`select app.set_maintenance_schedule(${v.assetTypeId}, ${v.maintenanceTypeId}, ${v.kind}, ${v.intervalDays}, ${v.month}, ${v.day})`;
    return 'Schedule saved';
  });
}

export async function archiveMaintenanceSchedule(id: string): Promise<ActionResult> {
  return runAdmin('inventory.asset.manage', null, async (tx) => {
    await tx`select app.archive_maintenance_schedule(${id})`;
    return 'Schedule removed';
  });
}

export async function recordMaintenance(assetId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = recordMaintenanceSchema.safeParse({ maintenanceTypeId: form.get('maintenanceTypeId'), performedOn: form.get('performedOn'), note: s(form, 'note') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runScoped(['inventory.asset.event'], async (tx) => {
    await tx`select app.record_maintenance(${assetId}, ${v.maintenanceTypeId}, ${v.performedOn}::date, ${v.note})`;
    return 'Maintenance recorded';
  });
}
