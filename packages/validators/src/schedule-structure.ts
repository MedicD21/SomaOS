import { z } from 'zod';
import { EMPLOYMENT_TYPES } from './people';

/**
 * Schedule structure: schedule groups (units sharing a pattern), seat splits, schedule settings
 * (operational day start, open-shift claim limits by employment type) and saved schedule views.
 * Inputs arrive as the browser holds them (strings, "" for none).
 */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A config key: the pattern key a schedule group follows ('default' is the department's first pattern). */
export const patternKeySchema = z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and _ (e.g. command)');

export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export const EMPLOYMENT_TYPE_LABEL: Record<EmploymentType, string> = {
  career_full_time: 'Full-time',
  career_part_time: 'Part-time',
  volunteer: 'Volunteer',
  per_diem: 'Per diem',
  other: 'Other',
};

export const scheduleGroupSchema = z.object({
  key: patternKeySchema,
  label: z.string().trim().min(1, 'Required').max(80),
  patternKey: patternKeySchema,
  sort: z.coerce.number().int().min(0).max(999).default(0),
});
export type ScheduleGroupInput = z.infer<typeof scheduleGroupSchema>;

/** "6, 18" → [6, 18]: hours after the shift start, ascending, each between 0 and 48. */
export const splitBreaksSchema = z
  .union([z.string(), z.array(z.coerce.number())])
  .transform((v) => (Array.isArray(v) ? v : v.split(/[,\s]+/).filter(Boolean).map(Number)))
  .pipe(
    z
      .array(z.number({ error: 'Use hours, e.g. 6 or 6, 18' }).gt(0, 'Use hours after the start, more than 0').lt(48, 'Use hours less than 48'))
      .min(1, 'Add at least one split time')
      .max(4, 'At most 4 split times')
      .refine((b) => b.every((x, i) => i === 0 || x > b[i - 1]!), 'List the split times in order'),
  );

export const seatSplitSchema = z.object({
  label: z.string().trim().min(1, 'Required').max(60),
  breaks: splitBreaksSchema,
});
export const seatSplitsSchema = z.array(seatSplitSchema).max(6, 'At most 6 split options');
export type SeatSplitInput = z.infer<typeof seatSplitSchema>;

const claimHours = z
  .union([z.literal(''), z.null(), z.undefined(), z.coerce.number().min(1, 'Between 1 and 48').max(48, 'Between 1 and 48')])
  .transform((v) => (v === '' || v === null || v === undefined ? null : v));

export const scheduleSettingsSchema = z.object({
  /** The operational day start ("Split Time of Day"); "" = the default pattern's start time. */
  dayStart: z.union([z.literal(''), z.string().regex(HHMM, 'Use HH:MM')]).transform((v) => v || null),
  claimMaxHours: z.object(Object.fromEntries(EMPLOYMENT_TYPES.map((t) => [t, claimHours])) as Record<EmploymentType, typeof claimHours>).partial(),
});
export type ScheduleSettingsInput = z.infer<typeof scheduleSettingsSchema>;

export const scheduleViewPrefSchema = z.object({
  view: z.enum(['daily', 'month']),
  name: z.string().trim().min(1, 'Required').max(60),
});

export const partialClaimSchema = z.object({
  openShiftId: z.uuid(),
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
  note: z.string().trim().max(300).optional().transform((v) => v || null),
});

// Daily view ----------------------------------------------------------------------------------

export const DAILY_VIEWS = ['day', 'week', 'month'] as const;
export type DailyViewMode = (typeof DAILY_VIEWS)[number];

/** Sections of the daily view a viewer can hide. */
export const DAILY_SECTIONS = ['extra', 'trades', 'leave', 'events'] as const;
/** What the month calendar can show. */
export const MONTH_LAYERS = ['shifts', 'leave', 'trades', 'open', 'events'] as const;

const uuidOrBlank = z.union([z.uuid(), z.literal('')]).optional().transform((v) => v || null);

/** Query parameters of the daily view; anything invalid falls back to a default. */
export const dailyQuerySchema = z.object({
  view: z.enum(DAILY_VIEWS).catch('day'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined),
  group: uuidOrBlank.catch(null),
  unit: uuidOrBlank.catch(null),
  hide: z.string().optional().catch(undefined).transform((v) => (v ?? '').split(',').filter((s): s is (typeof DAILY_SECTIONS)[number] => (DAILY_SECTIONS as readonly string[]).includes(s))),
});
export type DailyQuery = z.infer<typeof dailyQuerySchema>;

// Scheduling setup wizard ---------------------------------------------------------------------

/** First step: the operational day and the open-shift claim limits. */
export const schedulingSettingsStepSchema = z.object({
  dayStart: z.union([z.literal(''), z.string().regex(HHMM, 'Use HH:MM')]),
  claimMaxHours: z.record(z.string(), z.union([z.literal(''), z.coerce.number().min(1, 'Between 1 and 48').max(48, 'Between 1 and 48')])).default({}),
});
