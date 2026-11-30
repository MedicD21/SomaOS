'use client';
import { holidaysBetween, describeHolidayRule, type HolidayDateRule, type ObservedRule } from '@soma/schedule-engine';
import { holidayDateStepSchema, holidayNameStepSchema, holidayObservedStepSchema, holidayRuleFromStep } from '@soma/validators';
import { IDLE, Wizard, WizardSelect, WizardText, toFormData, type SavedProgress, type StepProps, type WizardData, type WizardDefinition } from '@/components/wizard';
import { saveHoliday } from '../actions';

export type HolidayContext = { thisYear: number };
type P = StepProps<HolidayContext>;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  .map((label, i) => ({ value: String(i + 1), label }));
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((label, i) => ({ value: String(i + 1), label }));
const NTH = [{ value: '1', label: '1st' }, { value: '2', label: '2nd' }, { value: '3', label: '3rd' }, { value: '4', label: '4th' }, { value: '5', label: '5th' }, { value: '-1', label: 'Last' }];
const KINDS = [
  { value: 'fixed', label: 'The same date every year (for example July 4)' },
  { value: 'nth_weekday', label: 'A weekday in a month (for example the 4th Thursday of November)' },
  { value: 'explicit', label: 'One specific date' },
];
const OBSERVED = [
  { value: 'none', label: 'On the date itself, even on a weekend' },
  { value: 'nearest_weekday', label: 'Nearest weekday (Saturday → Friday, Sunday → Monday)' },
  { value: 'next_weekday', label: 'The following Monday' },
  { value: 'previous_weekday', label: 'The Friday before' },
];

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));

function ruleOf(data: WizardData): HolidayDateRule | null {
  const r = holidayDateStepSchema.safeParse(data.date ?? {});
  return r.success ? (holidayRuleFromStep(r.data) as HolidayDateRule) : null;
}

/** The next three observed dates, so people can check the rule before saving. */
function Preview({ data, year }: { data: WizardData; year: number }) {
  const rule = ruleOf(data);
  if (!rule) return null;
  const observed = (s(data.observed?.observed) || 'none') as ObservedRule;
  const dates = holidaysBetween([{ key: 'x', label: 'x', rule, observed, hours: 1 }], `${year}-01-01`, `${year + 3}-01-01`);
  return (
    <div className="rounded-lg border border-line p-3 text-sm" aria-live="polite">
      <p className="font-medium">Falls on {describeHolidayRule(rule, observed)}.</p>
      <ul className="mt-1 list-disc pl-5">
        {dates.map((d) => <li key={d.observed}>{d.observed === d.date ? d.date : `${d.date}, observed ${d.observed}`}</li>)}
        {dates.length === 0 && <li>No dates in {year}–{year + 2}.</li>}
      </ul>
    </div>
  );
}

function Name(p: P) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <WizardText step={p} name="label" label="Holiday name" required hint="As members see it." />
      <WizardText step={p} name="hours" type="number" label="Holiday hours" required hint="Hours credited for it, for example 8 (or 4 for a half holiday)." />
      <WizardText step={p} name="key" label="Key" hint="Lowercase letters, numbers and _. Leave blank to make one from the name. Saving the same key again updates that holiday." />
    </div>
  );
}

function DateRule(p: P) {
  const kind = s(p.values.kind);
  return (
    <div className="space-y-4">
      <WizardSelect step={p} name="kind" label="How is the date set?" options={KINDS} required />
      <div className="grid gap-4 sm:grid-cols-3">
        {kind !== 'explicit' && <WizardSelect step={p} name="month" label="Month" options={MONTHS} placeholder="Choose a month" required />}
        {kind === 'fixed' && <WizardText step={p} name="day" type="number" label="Day of the month" required />}
        {kind === 'nth_weekday' && <WizardSelect step={p} name="nth" label="Which one" options={NTH} placeholder="Choose" required />}
        {kind === 'nth_weekday' && <WizardSelect step={p} name="weekday" label="Weekday" options={WEEKDAYS} placeholder="Choose a weekday" required />}
        {kind === 'explicit' && <WizardText step={p} name="date" type="date" label="Date" required />}
      </div>
      <Preview data={{ ...p.data, date: p.values }} year={p.context.thisYear} />
    </div>
  );
}

function Observed(p: P) {
  return (
    <div className="space-y-4">
      <WizardSelect step={p} name="observed" label="When it falls on a weekend, it is observed" options={OBSERVED} required />
      <Preview data={{ ...p.data, observed: p.values }} year={p.context.thisYear} />
    </div>
  );
}

export const holidayWizard: WizardDefinition<HolidayContext> = {
  key: 'holiday-setup',
  title: 'Add a holiday',
  description: 'A holiday on the department calendar. How it is paid (pay or comp) is set in each group’s pay rules.',
  steps: [
    {
      key: 'name', title: 'The holiday', description: 'Its name and how many hours it is worth.',
      help: 'Hours are what a member is credited: paid straight, or converted to comp time at the factor in the pay rules.',
      schema: holidayNameStepSchema,
      defaults: () => ({ label: '', hours: '8', key: '' }),
      Component: Name,
      summary: (v) => [{ label: 'Name', value: s(v.label) }, { label: 'Hours', value: `${s(v.hours)} h` }],
    },
    {
      key: 'date', title: 'The date', description: 'How the date is worked out each year.',
      schema: holidayDateStepSchema,
      defaults: () => ({ kind: 'fixed', month: '', day: '', weekday: '', nth: '', date: '' }),
      Component: DateRule,
      summary: (_v, data) => [{ label: 'Date', value: (() => { const r = ruleOf(data); return r ? describeHolidayRule(r, 'none') : '—'; })() }],
    },
    {
      key: 'observed', title: 'Weekends', description: 'Which day counts when the date is on a Saturday or Sunday.',
      schema: holidayObservedStepSchema,
      defaults: () => ({ observed: 'nearest_weekday' }),
      Component: Observed,
      summary: (v) => [{ label: 'On a weekend', value: OBSERVED.find((o) => o.value === v.observed)?.label ?? '—' }],
    },
  ],
  review: { title: 'Review and save', description: 'The holiday is added to the calendar. Pay rules decide how it is paid.', submitLabel: 'Save holiday' },
  commit: async (data) => {
    const r = await saveHoliday(IDLE, toFormData({
      'name.label': data.name?.label, 'name.key': data.name?.key, 'name.hours': data.name?.hours,
      'date.kind': data.date?.kind, 'date.month': data.date?.month, 'date.day': data.date?.day, 'date.weekday': data.date?.weekday,
      'date.nth': data.date?.nth, 'date.date': data.date?.date, 'observed.observed': data.observed?.observed,
    }));
    return { ...r, href: '/admin/holidays' };
  },
};

export function HolidayWizard({ context, saved }: { context: HolidayContext; saved: SavedProgress }) {
  return <Wizard definition={holidayWizard} context={context} saved={saved} exitHref="/admin/holidays" />;
}
