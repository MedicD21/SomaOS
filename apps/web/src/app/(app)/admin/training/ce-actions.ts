'use server';
import { ceApproveSchema, ceArchiveProfileSchema, ceBucketSchema, ceCourseCreditSchema, ceProfileSchema, trainingArchiveSchema } from '@soma/validators';
import type { ActionResult } from '@/server/actions';
import { runAdmin, zodFieldErrors } from '@/server/actions';
import { ceCall } from '@/server/training/ce-errors';

/** Add a credit bucket (a component such as "National", or a topic such as "Airway"). */
export async function addCeBucket(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = ceBucketSchema.safeParse({ label: form.get('label'), key: form.get('key') ?? '', kind: form.get('kind'), description: form.get('description') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('training.course.manage', form, async (tx) => {
    await ceCall(() => tx`select app.save_ce_bucket(null, ${v.key}, ${v.label}, ${v.kind}, ${v.description})`);
    return `Added ${v.label}`;
  });
}

export async function archiveCeBucket(id: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = trainingArchiveSchema.safeParse({ id, reason: form.get('reason') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  return runAdmin('training.course.manage', form, async (tx) => {
    await ceCall(() => tx`select app.archive_ce_bucket(${parsed.data.id}, ${parsed.data.reason})`);
    return 'Archived.';
  });
}

/** Save the draft of a renewal profile (a new profile, or the next version of an existing one). */
export async function saveCeProfileDraft(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = ceProfileSchema.safeParse({
    label: form.get('label'), key: form.get('key') ?? '', credentialTypeId: form.get('credentialTypeId'), rules: form.get('rules'), notes: form.get('notes'),
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('training.course.manage', form, async (tx) => {
    await ceCall(() => tx`select app.save_ce_profile_draft(${v.key}, ${v.label}, ${v.credentialTypeId}, ${tx.json(v.rules as never)}, ${v.notes})`);
    return `Saved the draft of ${v.label}. Approve it when every figure is checked against its source.`;
  });
}

export async function approveCeProfile(profileId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = ceApproveSchema.safeParse({ profileId, effectiveFrom: form.get('effectiveFrom'), source: form.get('source') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('training.course.manage', form, async (tx) => {
    await ceCall(() => tx`select app.approve_ce_profile(${v.profileId}, ${v.effectiveFrom}::date, ${v.source})`);
    return `Approved from ${v.effectiveFrom}. An earlier open-ended version now ends the day before.`;
  });
}

export async function archiveCeProfile(key: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = ceArchiveProfileSchema.safeParse({ key, reason: form.get('reason') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  return runAdmin('training.course.manage', form, async (tx) => {
    await ceCall(() => tx`select app.archive_ce_profile(${parsed.data.key}, ${parsed.data.reason})`);
    return 'Archived. Renewals no longer show this profile.';
  });
}

/** Replace how a course counts toward renewals (its CE credit lines, course number and delivery format). */
export async function saveCeCourseCredit(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = ceCourseCreditSchema.safeParse({
    courseId: form.get('courseId'), courseNumber: form.get('courseNumber'), deliveryFormat: form.get('deliveryFormat'), lines: form.get('lines'),
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runAdmin('training.course.manage', form, async (tx) => {
    const [r] = await ceCall(() => tx<{ n: number }[]>`select app.save_ce_course_credit(${v.courseId}, ${v.courseNumber}, ${v.deliveryFormat}, ${tx.json(v.lines as never)}) as n`);
    return r!.n === 0 ? 'Saved: this course carries no CE credit.' : `Saved ${r!.n} credit line${r!.n === 1 ? '' : 's'}. Completed classes count automatically.`;
  });
}
