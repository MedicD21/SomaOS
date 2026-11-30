'use server';
import { signoffPolicySchema } from '@soma/validators';
import type { ActionResult } from '@/server/actions';
import { zodFieldErrors } from '@/server/actions';
import { runSignoff } from '@/server/timesheets';

/**
 * Saves the time sign-off policy as a new version (older versions are kept). Approval steps arrive as repeated
 * `stepLabel` / `stepScope` fields, in order. Field errors are keyed by the wizard step that owns them.
 */
export async function saveTimeSignoffPolicy(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const labels = form.getAll('stepLabel').map(String);
  const scopes = form.getAll('stepScope').map(String);
  const parsed = signoffPolicySchema.safeParse({
    attestation: form.get('attestation') ?? '',
    steps: labels.map((label, i) => ({ label, scope: scopes[i] ?? '' })),
    deadlineDays: form.get('deadlineDays') ?? '',
    remindersEnabled: form.get('remindersEnabled') === 'on',
    reminderEveryDays: form.get('reminderEveryDays') ?? '',
    closeMode: form.get('closeMode') ?? '',
    closeRequires: form.get('closeRequires') ?? '',
  });
  if (!parsed.success) {
    const r = zodFieldErrors(parsed.error.issues);
    const stepOf = (k: string) =>
      k === 'attestation' ? 'attestation' : k.startsWith('steps') ? 'chain' : ['closeMode', 'closeRequires'].includes(k) ? 'close' : 'deadlines';
    return { ...r, fieldErrors: Object.fromEntries(Object.entries(r.fieldErrors ?? {}).map(([k, v]) => [`${stepOf(k)}.${k}`, v])) };
  }
  const v = parsed.data;
  return runSignoff(['pay.manage'], async (tx) => {
    await tx`select app.save_time_signoff_policy(${v.attestation}, ${tx.json(v.steps as never)}, ${v.deadlineDays},
                                                 ${v.remindersEnabled}, ${v.reminderEveryDays}, ${v.closeMode}, ${v.closeRequires})`;
    return 'Time sign-off saved. It applies to every time sheet signed from now on.';
  });
}
