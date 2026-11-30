import { z } from 'zod';
import { keySchema, labelSchema } from './common';
import { keyFromLabel } from './people';

/**
 * CE renewal configuration. Every hour figure is tenant data. A blank figure is allowed in a draft (it means "not yet
 * verified"); the database refuses to approve a profile until every figure is filled in.
 */

const blankToNull = <T extends z.ZodType>(s: T) =>
  z.preprocess((v) => (v === '' || v === undefined || v === null ? null : v), s.nullable()).optional().transform((v) => v ?? null);
const reason = (what: string) => z.string().trim().min(5, `Explain ${what} (at least 5 characters)`).max(500, 'Keep this under 500 characters');
const twoDecimals = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

/** Hours in a rule: 0 to 999 with at most 2 decimals, or blank (unverified). */
const ruleHours = z.preprocess(
  (v) => (v === '' || v === undefined ? null : typeof v === 'string' ? Number(v) : v),
  z.number('Enter a number of hours').min(0, 'Use 0 or more').max(999, 'Use at most 999').refine(twoDecimals, 'Use at most 2 decimal places').nullable(),
);

export const CE_BUCKET_KINDS = ['component', 'topic'] as const;
export const formatCodeSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,20}$/, 'Use letters, digits, - or _ (up to 20)');

export const ceBucketSchema = z
  .object({
    label: labelSchema,
    key: keySchema.optional().or(z.literal('')),
    kind: z.enum(CE_BUCKET_KINDS, 'Choose component or topic'),
    description: blankToNull(z.string().trim().max(300, 'Keep this under 300 characters')),
  })
  .transform((v) => ({ ...v, key: v.key || keyFromLabel(v.label) }));

export const ceRulesSchema = z
  .object({
    totalHours: ruleHours,
    components: z
      .array(
        z.object({
          key: keySchema,
          hours: ruleHours,
          topics: z.array(z.object({ key: keySchema, hours: ruleHours })).max(30, 'At most 30 topics').default([]),
        }),
      )
      .min(1, 'Add at least one component')
      .max(20, 'At most 20 components'),
    caps: z.array(z.object({ format: formatCodeSchema, maxHours: ruleHours })).max(10, 'At most 10 limits').default([]),
    overflow: blankToNull(keySchema),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.components.forEach((c, i) => {
      if (seen.has(c.key)) ctx.addIssue({ code: 'custom', path: ['components', i, 'key'], message: 'This component is listed twice' });
      seen.add(c.key);
      const topicSum = c.topics.reduce((s, t) => s + (t.hours ?? 0), 0);
      if (c.hours !== null && topicSum > c.hours) ctx.addIssue({ code: 'custom', path: ['components', i, 'hours'], message: 'Topic minimums add up to more than this component' });
    });
    if (v.overflow && !seen.has(v.overflow)) ctx.addIssue({ code: 'custom', path: ['overflow'], message: 'Choose one of this profile\'s components' });
    const sum = v.components.reduce((s, c) => s + (c.hours ?? 0), 0);
    if (v.totalHours !== null && sum > v.totalHours) ctx.addIssue({ code: 'custom', path: ['totalHours'], message: 'Components add up to more than the total' });
  });
export type CeRulesInput = z.infer<typeof ceRulesSchema>;

/** A JSON-encoded form field (the structured editors post their state this way). Unreadable JSON fails with `message`. */
const jsonField = <T extends z.ZodType>(s: T, message: string) =>
  z.preprocess((v, ctx) => {
    if (typeof v !== 'string') return v;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    }
  }, s);

/** The profile form: rules arrive as JSON from the editor. */
export const ceProfileSchema = z
  .object({
    label: labelSchema,
    key: keySchema.optional().or(z.literal('')),
    credentialTypeId: z.uuid('Choose a credential type'),
    rules: jsonField(ceRulesSchema, 'Rules could not be read'),
    notes: blankToNull(z.string().trim().max(1000, 'Keep notes under 1000 characters')),
  })
  .transform((v) => ({ ...v, key: v.key || keyFromLabel(v.label) }));

export const ceApproveSchema = z.object({
  profileId: z.uuid(),
  effectiveFrom: z.iso.date('Choose the date it takes effect'),
  source: z.string().trim().min(5, 'Say where these hour figures come from (at least 5 characters)').max(300, 'Keep this under 300 characters'),
});

export const ceArchiveProfileSchema = z.object({ key: keySchema, reason: reason('why') });

/** One course credit line or override line. Blank hours = all the hours the member attended. */
export const ceCreditLineSchema = z.object({
  profileKey: blankToNull(keySchema),
  component: keySchema,
  topic: blankToNull(keySchema),
  hours: z.preprocess(
    (v) => (v === '' || v === undefined || v === null ? null : typeof v === 'string' ? Number(v) : v),
    z.number('Enter hours').gt(0, 'Hours must be more than 0').max(999, 'Use at most 999').refine(twoDecimals, 'Use at most 2 decimal places').nullable(),
  ),
});
export type CeCreditLineInput = z.infer<typeof ceCreditLineSchema>;

export const ceCourseCreditSchema = z.object({
  courseId: z.uuid('Choose a course'),
  courseNumber: blankToNull(z.string().trim().max(60, 'Keep this under 60 characters')),
  deliveryFormat: blankToNull(formatCodeSchema),
  lines: jsonField(z.array(ceCreditLineSchema).max(20, 'At most 20 credit lines'), 'Credit lines could not be read'),
});

export const CE_OVERRIDE_ACTIONS = ['assign', 'exclude', 'auto'] as const;
export const ceOverrideSchema = z
  .object({
    enrollmentId: z.uuid(),
    profileKey: keySchema,
    action: z.enum(CE_OVERRIDE_ACTIONS, 'Choose what to do'),
    component: blankToNull(keySchema),
    topic: blankToNull(keySchema),
    hours: blankToNull(z.coerce.number().gt(0, 'Hours must be more than 0').max(999, 'Use at most 999')),
    reason: reason('why'),
  })
  .superRefine((v, ctx) => {
    if (v.action === 'assign' && !v.component) ctx.addIssue({ code: 'custom', path: ['component'], message: 'Choose the component it counts toward' });
  })
  .transform((v) => ({
    ...v,
    lines: v.action === 'assign' ? [{ profileKey: null, component: v.component!, topic: v.topic, hours: v.hours }] : [],
  }));

/** Wizard step: the review step only confirms. */
export const trainingSetupReviewSchema = z.object({});
