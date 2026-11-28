import { z } from 'zod';

/**
 * Pay-period time sign-off. Step schemas for the "Time sign-off" setup wizard (values as the browser holds them:
 * strings, booleans, arrays) and the server-side schemas for signing and approving. The database functions check
 * every rule again.
 */

const intIn = (min: number, max: number, what: string) =>
  z.coerce
    .number(`Enter ${what}`)
    .int(`Enter a whole number of ${what}`)
    .min(min, `Use ${min} to ${max} ${what}`)
    .max(max, `Use ${min} to ${max} ${what}`);

export const SIGNOFF_SCOPES = ['covering', 'department'] as const;
export const SIGNOFF_CLOSE_MODES = ['off', 'warn', 'block'] as const;
export const SIGNOFF_CLOSE_REQUIRES = ['signed', 'approved'] as const;

/** Step 1: the statement every member signs. */
export const signoffAttestationStepSchema = z.object({
  attestation: z
    .string()
    .trim()
    .min(20, 'Write the statement members sign (at least 20 characters)')
    .max(2000, 'Keep the statement under 2000 characters'),
});

export const signoffApprovalStepRowSchema = z.object({
  label: z.string().trim().min(2, 'Name this step (e.g. Supervisor)').max(60, 'Keep the name under 60 characters'),
  scope: z.enum(SIGNOFF_SCOPES, 'Choose who approves this step'),
});

/** Step 2: who approves, in order. Empty means signing alone is enough. */
export const signoffChainStepSchema = z.object({
  steps: z.array(signoffApprovalStepRowSchema).max(5, 'Use at most 5 approval steps').default([]),
});

/** Step 3: deadline and reminders. */
export const signoffDeadlineStepSchema = z.object({
  deadlineDays: intIn(0, 60, 'days'),
  remindersEnabled: z.boolean().default(true),
  reminderEveryDays: intIn(1, 14, 'days'),
});

/** Step 4: what closing payroll does while sheets are outstanding. */
export const signoffCloseStepSchema = z.object({
  closeMode: z.enum(SIGNOFF_CLOSE_MODES, 'Choose what closing payroll does'),
  closeRequires: z.enum(SIGNOFF_CLOSE_REQUIRES, 'Choose signed or approved'),
});

/** The whole policy as the server action receives it. */
export const signoffPolicySchema = z
  .object({
    ...signoffAttestationStepSchema.shape,
    ...signoffChainStepSchema.shape,
    ...signoffDeadlineStepSchema.shape,
    ...signoffCloseStepSchema.shape,
  })
  .superRefine((v, ctx) => {
    if (v.closeRequires === 'approved' && v.steps.length === 0)
      ctx.addIssue({ code: 'custom', path: ['closeRequires'], message: 'Add an approval step, or let payroll close once sheets are signed' });
  });
export type SignoffPolicyInput = z.infer<typeof signoffPolicySchema>;

/** One reviewed record: verified, or different hours with a note. */
export const signoffLineSchema = z
  .object({
    key: z.string().regex(/^(shift|time):[0-9a-f-]{36}$/, 'Unknown time record'),
    verified: z.boolean(),
    hours: z.union([z.literal(''), z.null(), z.coerce.number()]).optional(),
    note: z.string().trim().max(500, 'Keep the note under 500 characters').optional(),
  })
  .superRefine((v, ctx) => {
    if (v.verified) return;
    const h = typeof v.hours === 'number' ? v.hours : NaN;
    if (!Number.isFinite(h) || h < 0 || h > 48) ctx.addIssue({ code: 'custom', path: ['hours'], message: 'Enter the hours you worked (0 to 48)' });
    if ((v.note ?? '').length < 5) ctx.addIssue({ code: 'custom', path: ['note'], message: 'Explain the difference (at least 5 characters)' });
  });

export const signTimeSheetSchema = z.object({
  start: z.iso.date(),
  lines: z.array(signoffLineSchema).max(500),
  agree: z.literal(true, 'Tick the box to agree to the statement'),
  name: z.string().trim().min(3, 'Type your full name to sign').max(120),
});
export type SignTimeSheetInput = z.infer<typeof signTimeSheetSchema>;

export const signoffCorrectionSchema = z.object({
  key: z.string().regex(/^(shift|time):[0-9a-f-]{36}$/, 'Unknown time record'),
  hours: z.coerce.number('Enter the corrected hours').min(0, 'Use 0 to 48 hours').max(48, 'Use 0 to 48 hours'),
  note: z.string().trim().min(5, 'Explain the correction (at least 5 characters)').max(500),
});

export const decideTimeSheetSchema = z
  .object({
    submissionId: z.uuid(),
    action: z.enum(['approve', 'return', 'correct'], 'Choose approve, return or correct'),
    comment: z.string().trim().max(1000, 'Keep the comment under 1000 characters').optional().transform((v) => v || null),
    corrections: z.array(signoffCorrectionSchema).max(100).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.action === 'return' && (v.comment ?? '').length < 5)
      ctx.addIssue({ code: 'custom', path: ['comment'], message: 'Explain why it is returned (at least 5 characters)' });
    if (v.action === 'correct' && v.corrections.length === 0)
      ctx.addIssue({ code: 'custom', path: ['corrections'], message: 'Enter at least one corrected record' });
  });
export type DecideTimeSheetInput = z.infer<typeof decideTimeSheetSchema>;
