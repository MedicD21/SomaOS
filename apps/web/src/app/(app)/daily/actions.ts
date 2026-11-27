'use server';
import { scheduleViewPrefSchema } from '@soma/validators';
import { z } from 'zod';
import type { ActionResult } from '@/server/actions';
import { friendlyDbError, zodFieldErrors } from '@/server/actions';
import { getRequestContext, withCtxDb } from '@/server/context';
import { revalidatePath } from 'next/cache';

/** Only these query parameters are kept in a saved view. */
const settingsSchema = z.record(z.enum(['view', 'group', 'unit', 'hide', 'show']), z.string().max(400));

/** Saves the current filter of the daily or month view under a name (replacing one of the same name). */
export async function saveScheduleView(view: 'daily' | 'month', settings: Record<string, string>, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = scheduleViewPrefSchema.safeParse({ view, name: form.get('name') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const s = settingsSchema.safeParse(settings);
  if (!s.success) return { ok: false, message: 'That view cannot be saved.' };
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('scheduling')) return { ok: false, message: 'Scheduling is not enabled for this department.' };
  try {
    await withCtxDb(ctx, (tx) => tx`select app.save_schedule_view_pref(${parsed.data.view}, ${parsed.data.name}, ${tx.json(s.data)})`);
    revalidatePath(view === 'daily' ? '/daily' : '/schedule');
    return { ok: true, message: `Saved “${parsed.data.name}”.` };
  } catch (e) {
    return { ok: false, message: friendlyDbError(e) };
  }
}

export async function removeScheduleView(id: string, path: '/daily' | '/schedule'): Promise<ActionResult> {
  if (!z.uuid().safeParse(id).success) return { ok: false, message: 'Unknown saved view.' };
  const ctx = await getRequestContext();
  try {
    await withCtxDb(ctx, (tx) => tx`select app.archive_schedule_view_pref(${id})`);
    revalidatePath(path);
    return { ok: true, message: 'Removed.' };
  } catch (e) {
    return { ok: false, message: friendlyDbError(e) };
  }
}
