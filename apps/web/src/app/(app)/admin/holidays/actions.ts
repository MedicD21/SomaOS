'use server';
import { holidayDateStepSchema, holidayNameStepSchema, holidayObservedStepSchema, holidayRuleFromStep, keyFromLabel } from '@soma/validators';
import type { ActionResult } from '@/server/actions';
import { ActionError, runAdmin } from '@/server/actions';
import type { Tx } from '@/server/db';

/** Messages the holiday functions raise for people; passed through as written. */
const HOLIDAY_MESSAGES = /^(That holiday date rule is not valid|That date does not exist|Holiday hours must be|unknown holiday)/;

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (HOLIDAY_MESSAGES.test(msg)) throw new ActionError(msg.charAt(0).toUpperCase() + msg.slice(1));
    throw e;
  }
}

const prefix = (step: string, issues: { path: PropertyKey[]; message: string }[], into: Record<string, string>) => {
  for (const i of issues) into[`${step}.${i.path.join('.')}`] ??= i.message;
};

/**
 * Adds a holiday, or updates the one with the same key. Field names follow the wizard steps
 * (name.*, date.*, observed.*) so errors send the wizard back to the right step.
 */
export async function saveHoliday(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const get = (k: string) => String(form.get(k) ?? '');
  const name = holidayNameStepSchema.safeParse({ label: get('name.label'), key: get('name.key'), hours: get('name.hours') });
  const date = holidayDateStepSchema.safeParse({
    kind: get('date.kind'), month: get('date.month'), day: get('date.day'), weekday: get('date.weekday'), nth: get('date.nth'), date: get('date.date'),
  });
  const observed = holidayObservedStepSchema.safeParse({ observed: get('observed.observed') || 'none' });
  const fieldErrors: Record<string, string> = {};
  if (!name.success) prefix('name', name.error.issues, fieldErrors);
  if (!date.success) prefix('date', date.error.issues, fieldErrors);
  if (!observed.success) prefix('observed', observed.error.issues, fieldErrors);
  if (!name.success || !date.success || !observed.success) return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors };
  const key = name.data.key || keyFromLabel(name.data.label);
  return runAdmin('pay.manage', form, async (tx: Tx) => {
    await call(() => tx`select app.save_holiday(${key}, ${name.data.label}, ${tx.json(holidayRuleFromStep(date.data) as never)}, ${observed.data.observed}, ${Number(name.data.hours)})`);
    return `Saved ${name.data.label}`;
  });
}

export async function setHolidayArchived(id: string, archived: boolean, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  return runAdmin('pay.manage', form, async (tx) => {
    await call(() => tx`select app.set_holiday_archived(${id}, ${archived})`);
    return archived ? 'Archived' : 'Restored';
  });
}
