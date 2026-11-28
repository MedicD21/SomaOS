'use server';
import { ceOverrideSchema } from '@soma/validators';
import type { ActionResult } from '@/server/actions';
import { runAdmin, zodFieldErrors } from '@/server/actions';
import { ceCall } from '@/server/training/ce-errors';

/**
 * Change how one class counts for one member in one renewal profile. The database requires department-wide
 * training.attendance.manage and refuses your own record; every change is kept (append-only) with its reason.
 */
export async function overrideCeAllocation(enrollmentId: string, profileKey: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = ceOverrideSchema.safeParse({
    enrollmentId, profileKey, action: form.get('action'), component: form.get('component'), topic: form.get('topic'),
    hours: form.get('hours'), reason: form.get('reason'),
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('training.attendance.manage', form, async (tx) => {
    await ceCall(() => tx`select app.override_ce_allocation(${v.enrollmentId}, ${v.profileKey}, ${v.action}, ${tx.json(v.lines as never)}, ${v.reason})`);
    return v.action === 'auto' ? 'Back to the course\'s own credit.' : v.action === 'exclude' ? 'This class no longer counts for this renewal.' : 'Saved. This class now counts as you set it.';
  });
}
