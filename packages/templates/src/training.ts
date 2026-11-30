import type { TrainingWindow } from '@soma/schedule-engine';

export type TrainingTemplate = {
  categories: { key: string; label: string; externalCode: string | null }[];
  courses: { key: string; label: string; categoryKey: string; defaultHours: number; credentialTypeKey: string | null; description: string }[];
  /** Applied from the first day of NEXT year so an unedited example never produces an overdue notice. */
  requirements: { label: string; categoryKey: string; requiredHours: number; window: TrainingWindow }[];
  /** CE renewal tracking starter data (optional). Profiles are EXAMPLES: drafts with every hour figure blank. */
  ce?: CeTemplate;
};

/**
 * CE renewal starter data. Buckets are names only. Each example profile is saved as an unapproved draft marked
 * `is_example`, with every hour figure blank (null), so nothing reads as a verified registry or state requirement
 * until someone fills the figures in from the source and approves the profile.
 */
export type CeTemplate = {
  buckets: { key: string; label: string; kind: 'component' | 'topic' }[];
  profiles: {
    key: string;
    label: string;
    credentialTypeKey: string;
    notes: string;
    components: { key: string; topics?: string[] }[];
    overflow: string | null;
  }[];
  /** Example course credit: course key → component (and optional topic); hours blank = attended hours. */
  courseCredits: { courseKey: string; component: string; topic: string | null }[];
};

const EXAMPLE_NOTE =
  'EXAMPLE, not verified. Every hour figure is blank on purpose. Fill each one in from the current official source, ' +
  'name that source, then approve this profile.';

export const EXAMPLE_CE: CeTemplate = {
  buckets: [
    { key: 'national', label: 'National', kind: 'component' },
    { key: 'local', label: 'Local / State', kind: 'component' },
    { key: 'individual', label: 'Individual', kind: 'component' },
    { key: 'airway', label: 'Airway, respiration and ventilation', kind: 'topic' },
    { key: 'cardiovascular', label: 'Cardiovascular', kind: 'topic' },
    { key: 'trauma', label: 'Trauma', kind: 'topic' },
    { key: 'medical', label: 'Medical', kind: 'topic' },
    { key: 'operations', label: 'Operations', kind: 'topic' },
  ],
  profiles: ['emt', 'aemt', 'paramedic'].map((level) => ({
    key: `example_${level}_renewal`,
    label: `EXAMPLE: ${level === 'aemt' ? 'AEMT' : level === 'emt' ? 'EMT' : 'Paramedic'} renewal (unverified)`,
    credentialTypeKey: level,
    notes: EXAMPLE_NOTE,
    components: [
      { key: 'national', topics: ['airway', 'cardiovascular', 'trauma', 'medical', 'operations'] },
      { key: 'local' },
      { key: 'individual' },
    ],
    overflow: 'individual',
  })),
  courseCredits: [{ courseKey: 'ems_ce', component: 'national', topic: null }],
};

/**
 * Starter training data. Everything here is an example to edit: category codes are free text and none of the hour
 * figures is a verified ISO, state or NCCP requirement.
 */
export const STARTER_TRAINING: TrainingTemplate = {
  categories: [
    { key: 'fire', label: 'Fire', externalCode: null },
    { key: 'ems', label: 'EMS', externalCode: null },
    { key: 'hazmat', label: 'Hazmat', externalCode: null },
    { key: 'driver_operator', label: 'Driver/Operator', externalCode: null },
    { key: 'officer', label: 'Officer', externalCode: null },
    { key: 'safety', label: 'Safety', externalCode: null },
    { key: 'policy_other', label: 'Policy and other', externalCode: null },
  ],
  courses: [
    { key: 'company_drill', label: 'Company drill', categoryKey: 'fire', defaultHours: 2, credentialTypeKey: null, description: 'Example: a routine company-level drill.' },
    { key: 'ems_ce', label: 'EMS continuing education', categoryKey: 'ems', defaultHours: 2, credentialTypeKey: null, description: 'Example: a continuing-education session.' },
    { key: 'cpr_renewal', label: 'CPR renewal', categoryKey: 'ems', defaultHours: 4, credentialTypeKey: 'cpr', description: 'Example: renews the CPR credential on completion.' },
    { key: 'hazmat_awareness', label: 'Hazmat awareness', categoryKey: 'hazmat', defaultHours: 8, credentialTypeKey: null, description: 'Example course.' },
    { key: 'driver_refresher', label: 'Driver/Operator refresher', categoryKey: 'driver_operator', defaultHours: 4, credentialTypeKey: null, description: 'Example course.' },
    { key: 'policy_review', label: 'Policy review', categoryKey: 'policy_other', defaultHours: 1, credentialTypeKey: null, description: 'Example: a policy briefing.' },
  ],
  requirements: [
    { label: 'Annual fire training (example: edit the hours)', categoryKey: 'fire', requiredHours: 24, window: { kind: 'calendar_year' } },
    { label: 'Annual EMS continuing education (example: edit the hours)', categoryKey: 'ems', requiredHours: 24, window: { kind: 'calendar_year' } },
  ],
  ce: EXAMPLE_CE,
};
