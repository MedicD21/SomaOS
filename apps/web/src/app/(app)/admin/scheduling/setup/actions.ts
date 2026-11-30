'use server';
import { EMPLOYMENT_TYPES, scheduleGroupSchema, scheduleSettingsSchema, seatSplitsSchema } from '@soma/validators';
import { z } from 'zod';
import type { ActionResult } from '@/server/actions';
import { runAdmin, zodFieldErrors } from '@/server/actions';

/**
 * Schedule structure writes (migration 20261128000500). Each goes through an app.* function that
 * checks department-wide scheduling.config.manage in SQL; runAdmin checks it here first.
 */

const uuid = z.uuid();
const MANAGE = 'scheduling.config.manage' as const;

/** Operational day start and the open-shift claim limit for each employment type. */
export async function saveScheduleSettings(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = scheduleSettingsSchema.safeParse({
    dayStart: String(form.get('dayStart') ?? ''),
    claimMaxHours: Object.fromEntries(EMPLOYMENT_TYPES.map((t) => [t, String(form.get(`claim.${t}`) ?? '')])),
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues.map((i) => ({ ...i, path: i.path[0] === 'claimMaxHours' ? ['claim', ...i.path.slice(1)] : i.path })));
  const v = parsed.data;
  return runAdmin(MANAGE, form, async (tx) => {
    await tx`select app.save_schedule_settings(${v.dayStart}, ${tx.json(v.claimMaxHours as never)})`;
    return 'Schedule settings saved.';
  });
}

/** Adds (id null) or edits a schedule group: units that share a shift pattern and start time. */
export async function saveScheduleGroup(id: string | null, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  if (id !== null && !uuid.safeParse(id).success) return { ok: false, message: 'Unknown schedule.' };
  const parsed = scheduleGroupSchema.safeParse({
    key: form.get('key') ?? '',
    label: form.get('label') ?? '',
    patternKey: form.get('patternKey') || 'default',
    sort: form.get('sort') || 0,
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin(MANAGE, form, async (tx) => {
    await tx`select app.save_schedule_group(${id}, ${v.key}, ${v.label}, ${v.patternKey}, ${v.sort})`;
    return id ? `Saved ${v.label}` : `Added ${v.label}`;
  });
}

export async function setScheduleGroupStatus(id: string, status: 'active' | 'archived'): Promise<ActionResult> {
  if (!uuid.safeParse(id).success || !['active', 'archived'].includes(status)) return { ok: false, message: 'Unknown schedule.' };
  return runAdmin(MANAGE, null, async (tx) => {
    await tx`select app.set_schedule_group_status(${id}, ${status})`;
    return status === 'archived' ? 'Archived' : 'Restored';
  });
}

/** Puts a unit in a schedule group ("" = the department's default pattern). */
export async function setUnitScheduleGroup(unitId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const group = String(form.get('groupId') ?? '');
  if (!uuid.safeParse(unitId).success || (group !== '' && !uuid.safeParse(group).success)) return { ok: false, message: 'Choose a schedule.' };
  return runAdmin(MANAGE, form, async (tx) => {
    await tx`select app.set_unit_schedule_group(${unitId}, ${group || null})`;
    return 'Saved';
  });
}

/** Replaces a seat's split options. Fields: split.<n>.label and split.<n>.breaks ("6" or "6, 18"); blank rows are dropped. */
export async function saveSeatSplits(seatId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  if (!uuid.safeParse(seatId).success) return { ok: false, message: 'Unknown seat.' };
  const rows = new Map<number, { label: string; breaks: string }>();
  for (const [name, value] of form.entries()) {
    const m = /^split\.(\d{1,2})\.(label|breaks)$/.exec(name);
    if (!m || typeof value !== 'string') continue;
    const n = Number(m[1]);
    const row = rows.get(n) ?? { label: '', breaks: '' };
    row[m[2] as 'label' | 'breaks'] = value.trim();
    rows.set(n, row);
  }
  const ordered = [...rows.entries()].sort(([a], [b]) => a - b).map(([n, r]) => ({ n, ...r })).filter((r) => r.label || r.breaks);
  const parsed = seatSplitsSchema.safeParse(ordered.map(({ label, breaks }) => ({ label, breaks })));
  if (!parsed.success) {
    return zodFieldErrors(parsed.error.issues.map((i) => ({ ...i, path: typeof i.path[0] === 'number' ? ['split', ordered[i.path[0]]!.n, ...i.path.slice(1)] : i.path })));
  }
  return runAdmin(MANAGE, form, async (tx) => {
    await tx`select app.set_seat_splits(${seatId}, ${tx.json(parsed.data as never)})`;
    return parsed.data.length ? `Saved ${parsed.data.length} split option${parsed.data.length === 1 ? '' : 's'}` : 'This seat is no longer split';
  });
}
