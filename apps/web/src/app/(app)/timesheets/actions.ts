'use server';
import { decideTimeSheetSchema, signTimeSheetSchema } from '@soma/validators';
import type { ActionResult } from '@/server/actions';
import { zodFieldErrors } from '@/server/actions';
import { ActionError } from '@/server/errors';
import { memberPayPeriod, runSignoff } from '@/server/timesheets';

/**
 * Signs the caller's own time sheet for the pay period starting `start`. Called by the guided sign-off's final
 * step with the answers collected on each step; field errors come back keyed "<step>.<field>".
 */
export async function signTimeSheet(input: unknown): Promise<ActionResult> {
  const parsed = signTimeSheetSchema.safeParse(input);
  if (!parsed.success) {
    const r = zodFieldErrors(parsed.error.issues);
    // Route errors to the wizard step that owns the field.
    const fieldErrors: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.fieldErrors ?? {})) {
      fieldErrors[k.startsWith('lines.') ? `records.${k.replace(/^lines\.(\d+)\./, 'r$1_')}` : `attest.${k}`] = v;
    }
    return { ...r, fieldErrors };
  }
  const v = parsed.data;
  return runSignoff(['timesheet.sign'], async (tx, ctx) => {
    if (!ctx.memberId) throw new ActionError('Only members of this department sign time sheets.');
    const period = await memberPayPeriod(tx, ctx.memberId, v.start);
    if (!period || period.start !== v.start) throw new ActionError('That is not the start of a pay period.');
    const lines = v.lines.map((l) => (l.verified ? { key: l.key, verified: true } : { key: l.key, verified: false, hours: l.hours, note: l.note }));
    await tx`select app.sign_time_sheet(${period.start}::date, ${period.endExclusive}::date, ${tx.json(lines as never)}, ${v.name})`;
    return 'Time sheet signed.';
  });
}

/**
 * Approve, return or correct a signed time sheet. Corrections arrive as repeated fields
 * `corr.<record key>.hours` / `corr.<record key>.note`; rows left blank are not corrections.
 */
export async function decideTimeSheet(submissionId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const corrections: { key: string; hours: string; note: string }[] = [];
  for (const [name, value] of form.entries()) {
    const m = /^corr\.(.+)\.hours$/.exec(name);
    if (!m || typeof value !== 'string' || value.trim() === '') continue;
    const note = form.get(`corr.${m[1]}.note`);
    corrections.push({ key: m[1]!, hours: value, note: typeof note === 'string' ? note : '' });
  }
  const action = form.get('action');
  const parsed = decideTimeSheetSchema.safeParse({
    submissionId,
    action: typeof action === 'string' ? action : undefined,
    comment: form.get('comment') ?? undefined,
    corrections: action === 'correct' ? corrections : [],
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const v = parsed.data;
  return runSignoff(['timesheet.approve'], async (tx) => {
    await tx`select app.decide_time_sheet(${v.submissionId}, ${v.action}, ${v.comment},
                                          ${v.action === 'correct' ? tx.json(v.corrections as never) : null})`;
    return v.action === 'return' ? 'Returned to the member.' : v.action === 'correct' ? 'Approved with corrections.' : 'Approved.';
  });
}
