'use server';
import { z } from 'zod';
import { WIZARDS, isWizardKey } from '@/components/wizard/registry';
import type { WizardActionResult } from '@/components/wizard/types';
import { friendlyDbError } from '@/server/actions';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import type { Tx } from '@/server/db';

/**
 * Saving, finishing and abandoning a wizard's progress (table setup_progress). The permission comes
 * from the wizard registry, never from the browser; the SQL functions check it again.
 */

const stepKey = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/);
const payloadSchema = z.object({
  step: stepKey,
  completed: z.array(stepKey).max(50),
  data: z.record(z.string(), z.record(z.string(), z.unknown())),
});
const subjectSchema = z.uuid().nullable();

type Target = { permission: string; personal: boolean; subject: string | null };

async function run(key: string, subjectId: string | null, fn: (tx: Tx, a: Target) => Promise<unknown>): Promise<WizardActionResult> {
  if (!isWizardKey(key)) return { ok: false, message: 'Unknown wizard.' };
  const subject = subjectSchema.safeParse(subjectId);
  if (!subject.success) return { ok: false, message: 'Unknown record.' };
  const meta = WIZARDS[key];
  const ctx = await getRequestContext();
  const d = check(ctx, meta.permission);
  if (!d.allowed) return { ok: false, message: `Not allowed: ${d.reason}` };
  try {
    await withCtxDb(ctx, (tx) => fn(tx, { permission: meta.permission, personal: meta.progress === 'personal', subject: subject.data }));
    return { ok: true, message: null };
  } catch (e) {
    return { ok: false, message: friendlyDbError(e) };
  }
}

/** Saves where the user is and their answers so far, so the wizard resumes later. */
export async function saveWizardProgress(key: string, subjectId: string | null, payload: unknown): Promise<WizardActionResult> {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, message: 'Could not save your progress.' };
  const p = parsed.data;
  const r = await run(key, subjectId, (tx, a) => tx`
    select app.save_setup_progress(${key}, ${a.permission}, ${a.subject}::uuid, ${a.personal}, ${p.step},
                                   ${p.completed}::text[], ${tx.json(p.data as never)})`);
  return r.ok ? { ok: true, message: 'Progress saved' } : r;
}

/** Marks the wizard finished (the setup hub then shows it as done). */
export async function completeWizardProgress(key: string, subjectId: string | null): Promise<WizardActionResult> {
  return run(key, subjectId, (tx, a) => tx`select app.complete_setup_progress(${key}, ${a.permission}, ${a.subject}::uuid, ${a.personal})`);
}

/** "Start over": the saved draft is set aside (kept, marked discarded). */
export async function discardWizardProgress(key: string, subjectId: string | null): Promise<WizardActionResult> {
  return run(key, subjectId, (tx, a) => tx`select app.discard_setup_progress(${key}, ${a.permission}, ${a.subject}::uuid, ${a.personal})`);
}
