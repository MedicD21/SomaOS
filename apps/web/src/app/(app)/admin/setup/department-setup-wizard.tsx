'use client';
import Link from 'next/link';
import { TERMINOLOGY_KEYS, departmentBasicsStepSchema, departmentModulesStepSchema } from '@soma/validators';
import { Button } from '@/components/ui/button';
import {
  IDLE,
  Wizard,
  WizardCheckboxGroup,
  WizardSelect,
  WizardText,
  toFormData,
  type SavedProgress,
  type StepProps,
  type WizardData,
  type WizardDefinition,
} from '@/components/wizard';
import { AddUnitForm } from '../org/org-forms';
import { RankForm, ShiftForm } from '../ranks/forms';
import { CredentialTypeForm } from '../scheduling/credential-types/forms';
import { PatternForm, type PatternValues } from '../scheduling/patterns/forms';
import { SeatForm } from '../scheduling/seats/forms';
import { saveSettings } from '../settings/actions';

type Option = { id: string; label: string };

/** Loaded by page.tsx on every render, so lists update after each embedded form saves. */
export type DepartmentSetupContext = {
  tenant: { name: string; timezone: string; terminology: Record<string, string>; enabledModules: string[] };
  timezones: string[];
  can: { org: boolean; scheduling: boolean };
  org: { types: Option[]; units: { id: string; name: string; type: string; parent: string | null }[] };
  ranks: { id: string; key: string; label: string; sort: number }[];
  shifts: { id: string; key: string; label: string; color: string | null }[];
  pattern: { approved: boolean; draftVersion: number | null; initial: PatternValues };
  credentialTypes: { id: string; label: string; validity: string }[];
  seats: { id: string; label: string; unit: string }[];
  ranksForSeats: Option[];
  terms: { shift: string; shifts: string; station: string; stations: string };
};
type P = StepProps<DepartmentSetupContext>;

/** Terms the basics step asks about; the others keep their current value. */
const TERMS: { key: (typeof TERMINOLOGY_KEYS)[number]; label: string; placeholder: string }[] = [
  { key: 'shift', label: 'One shift is called', placeholder: 'Shift (e.g. Platoon)' },
  { key: 'shifts', label: 'Several shifts are called', placeholder: 'Shifts' },
  { key: 'station', label: 'One station is called', placeholder: 'Station (e.g. House)' },
  { key: 'stations', label: 'Several stations are called', placeholder: 'Stations' },
  { key: 'member', label: 'One member is called', placeholder: 'Member (e.g. Firefighter)' },
  { key: 'members', label: 'Several members are called', placeholder: 'Members' },
];

const MODULES: { value: string; label: string; hint: string }[] = [
  { value: 'files', label: 'Files', hint: 'Upload and attach documents (needed for credential copies).' },
  { value: 'scheduling', label: 'Scheduling', hint: 'Shift pattern, roster, trades, open shifts, staffing.' },
  { value: 'leave', label: 'Leave', hint: 'Leave requests, balances and accruals.' },
  { value: 'pay', label: 'Pay', hint: 'Pay codes, rules, time entries and payroll close.' },
  { value: 'documents', label: 'Documents and SOGs', hint: 'Document library and required reading.' },
  { value: 'forms', label: 'Forms', hint: 'Forms members fill in and sign.' },
  { value: 'training', label: 'Training', hint: 'Classes, attendance and hour requirements.' },
  { value: 'inventory', label: 'Assets and inventory', hint: 'Apparatus, rig checks and supplies.' },
  { value: 'custody', label: 'Controlled substances', hint: 'Custody records (test mode until reviewed).' },
];

/** Settings as saveSettings expects them: name, time zone, every term, and the modules to keep on. */
function settingsForm(data: WizardData, c: DepartmentSetupContext, modules: string[]): FormData {
  const basics = data.basics ?? {};
  const terms = { ...c.tenant.terminology, ...((basics.terminology as Record<string, string> | undefined) ?? {}) };
  return toFormData({
    name: (basics.name as string | undefined) ?? c.tenant.name,
    timezone: (basics.timezone as string | undefined) ?? c.tenant.timezone,
    ...Object.fromEntries(TERMINOLOGY_KEYS.map((k) => [`term.${k}`, terms[k] ?? ''])),
    modules,
  });
}

const chosenModules = (data: WizardData, c: DepartmentSetupContext): string[] =>
  Array.isArray(data.modules?.modules) ? (data.modules.modules as string[]) : c.tenant.enabledModules.filter((m) => m !== 'admin');

// Steps -------------------------------------------------------------------------------------

function Basics(p: P) {
  const terminology = (p.values.terminology as Record<string, string> | undefined) ?? {};
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <WizardText step={p} name="name" label="Department name" required />
        <WizardSelect step={p} name="timezone" label="Time zone" options={p.context.timezones.map((z) => ({ value: z, label: z }))}
          hint="Shift times, pay periods and reports use it." />
      </div>
      <fieldset className="space-y-3">
        <legend className="font-semibold">Words your department uses</legend>
        <p className="text-sm text-muted">Leave a box blank to keep the default word.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {TERMS.map((t) => {
            const id = `${p.idPrefix}-term-${t.key}`;
            const error = p.errors[`terminology.${t.key}`];
            return (
              <div key={t.key} className="space-y-1">
                <label htmlFor={id} className="block text-sm font-medium">{t.label}</label>
                <input id={id} className="block w-full min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg"
                  value={terminology[t.key] ?? ''} placeholder={t.placeholder}
                  onChange={(e) => p.set('terminology', { ...terminology, [t.key]: e.target.value })}
                  aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
                {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

function Modules(p: P) {
  return (
    <WizardCheckboxGroup step={p} name="modules" label="Modules to turn on" options={MODULES}
      hint="Admin is always on. Steps for modules you leave off are skipped; you can turn them on later in Settings." />
  );
}

function List({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-muted">{empty}</p>;
  return (
    <ul className="flex flex-wrap gap-2">
      {items.map((i, n) => <li key={n} className="rounded-md border border-line px-3 py-1 text-sm">{i}</li>)}
    </ul>
  );
}

function Org(p: P) {
  const { org, terms } = p.context;
  return (
    <div className="space-y-4">
      <h3 className="font-semibold">Your {terms.stations.toLowerCase()} and units</h3>
      <List items={org.units.map((u) => `${u.name} (${u.type}${u.parent ? `, in ${u.parent}` : ''})`)} empty="No units yet." />
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a unit</h3>
        <AddUnitForm types={org.types} parents={org.units.map((u) => ({ id: u.id, label: u.name }))} />
      </div>
      <p className="text-sm text-muted">Edit, move or archive units later under <Link className="underline" href="/admin/org">Org structure</Link>.</p>
    </div>
  );
}

function Ranks(p: P) {
  return (
    <div className="space-y-4">
      <List items={p.context.ranks.map((r) => `${r.sort}. ${r.label}`)} empty="No ranks yet." />
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a rank</h3>
        <RankForm />
      </div>
    </div>
  );
}

function Shifts(p: P) {
  const { shifts, terms } = p.context;
  return (
    <div className="space-y-4">
      <List items={shifts.map((s) => s.label)} empty={`No ${terms.shifts.toLowerCase()} yet.`} />
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a {terms.shift.toLowerCase()}</h3>
        <ShiftForm singular={terms.shift} />
      </div>
    </div>
  );
}

function Pattern(p: P) {
  const { pattern, shifts, terms } = p.context;
  return (
    <div className="space-y-4">
      {pattern.approved ? (
        <p role="status">An approved shift pattern is in place. Change it any time under <Link className="underline" href="/admin/scheduling/patterns">Shift patterns</Link>.</p>
      ) : (
        <p>
          {pattern.draftVersion ? `Draft v${pattern.draftVersion} is saved. ` : ''}
          Save a draft here. Before it is used, preview and approve it under{' '}
          <Link className="underline" href="/admin/scheduling/patterns">Shift patterns</Link> (approval needs a simulation, so nothing changes by accident).
        </p>
      )}
      {shifts.length === 0 ? (
        <p className="text-muted">Add your {terms.shifts.toLowerCase()} first (previous step).</p>
      ) : (
        <PatternForm initial={pattern.initial} shifts={shifts.map((s) => ({ key: s.key, label: s.label }))} platoonLabel={terms.shift} />
      )}
    </div>
  );
}

function CredentialTypes(p: P) {
  return (
    <div className="space-y-4">
      <List items={p.context.credentialTypes.map((t) => `${t.label} (${t.validity})`)} empty="No credential types yet." />
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a credential type</h3>
        <CredentialTypeForm />
      </div>
    </div>
  );
}

function Seats(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <List items={c.seats.map((s) => `${s.unit}: ${s.label}`)} empty="No seats yet." />
      {c.org.units.length === 0 ? (
        <p className="text-muted">Add a unit first (Org structure step).</p>
      ) : (
        <div className="rounded-md border border-line p-4">
          <h3 className="mb-3 font-semibold">Add a seat</h3>
          <SeatForm units={c.org.units.map((u) => ({ id: u.id, label: u.name }))} ranks={c.ranksForSeats} types={c.credentialTypes.map((t) => ({ id: t.id, label: t.label }))} />
        </div>
      )}
    </div>
  );
}

const schedulingOff = (d: WizardData, c: DepartmentSetupContext) => !c.can.scheduling || !chosenModules(d, c).includes('scheduling');

// Definition --------------------------------------------------------------------------------

export const departmentSetupWizard: WizardDefinition<DepartmentSetupContext> = {
  key: 'department-setup',
  title: 'Department setup',
  description: 'Set up your department one section at a time. Each step saves as you go; stop whenever you like and continue later.',
  steps: [
    {
      key: 'basics',
      title: 'Department basics',
      description: 'Name, time zone and the words your department uses.',
      help: 'The words you choose replace the defaults across SomaOS, for example "Platoon" instead of "Shift".',
      schema: departmentBasicsStepSchema,
      defaults: (c) => ({ name: c.tenant.name, timezone: c.tenant.timezone, terminology: Object.fromEntries(TERMS.map((t) => [t.key, c.tenant.terminology[t.key] ?? ''])) }),
      Component: Basics,
      save: (_v, data, c) => saveSettings(IDLE, settingsForm(data, c, c.tenant.enabledModules.filter((m) => m !== 'admin'))),
      summary: (v) => {
        const terms = Object.entries((v.terminology as Record<string, string> | undefined) ?? {}).filter(([, w]) => w);
        return [
          { label: 'Name', value: String(v.name ?? '') },
          { label: 'Time zone', value: String(v.timezone ?? '') },
          { label: 'Words', value: terms.length ? terms.map(([k, w]) => `${k} → ${w}`).join(', ') : 'Defaults' },
        ];
      },
    },
    {
      key: 'modules',
      title: 'Modules',
      description: 'Choose what your department will use. Later steps follow your choice.',
      schema: departmentModulesStepSchema,
      defaults: (c) => ({ modules: c.tenant.enabledModules.filter((m) => m !== 'admin') }),
      Component: Modules,
      save: (v, data, c) => saveSettings(IDLE, settingsForm(data, c, (v.modules as string[] | undefined) ?? [])),
      summary: (v) => [{ label: 'On', value: ['Admin', ...((v.modules as string[] | undefined) ?? []).map((m) => MODULES.find((x) => x.value === m)?.label ?? m)].join(', ') }],
    },
    {
      key: 'org',
      title: 'Org structure',
      description: 'Battalions, stations and the units in them.',
      help: 'Units nest: a station can sit inside a battalion and hold engines and medics. Permissions, seats and leave limits follow this tree.',
      skipIf: (_d, c) => !c.can.org,
      form: false,
      Component: Org,
      summary: (_v, _d, c) => [{ label: 'Units', value: String(c.org.units.length) }],
    },
    {
      key: 'ranks',
      title: 'Ranks',
      description: 'Ranks in order; 1 is the most junior.',
      help: 'The order matters: seats can require a minimum rank.',
      skipIf: (_d, c) => !c.can.org,
      form: false,
      Component: Ranks,
      summary: (_v, _d, c) => [{ label: 'Ranks', value: c.ranks.map((r) => r.label).join(', ') || 'None' }],
    },
    {
      key: 'shifts',
      title: 'Shifts and platoons',
      description: 'The shifts (platoons) your members work on, such as A, B and C.',
      skipIf: (_d, c) => !c.can.org,
      form: false,
      Component: Shifts,
      summary: (_v, _d, c) => [{ label: c.terms.shifts, value: c.shifts.map((s) => s.label).join(', ') || 'None' }],
    },
    {
      key: 'pattern',
      title: 'Shift pattern',
      description: 'The rotation: which days each platoon works and when shifts start.',
      help: 'Tick the days that are on duty in one cycle (24 on / 48 off is on, off, off). Each platoon starts the cycle a number of days after the anchor date.',
      skipIf: schedulingOff,
      form: false,
      Component: Pattern,
      summary: (_v, _d, c) => [{ label: 'Pattern', value: c.pattern.approved ? 'Approved' : c.pattern.draftVersion ? `Draft v${c.pattern.draftVersion} (approve it under Shift patterns)` : 'Not set' }],
    },
    {
      key: 'credentials',
      title: 'Credential types',
      description: 'Certifications you track (EMT, Paramedic, CPR...) and how long each lasts.',
      help: 'Seats can require these, so they come before seats.',
      skipIf: schedulingOff,
      form: false,
      Component: CredentialTypes,
      summary: (_v, _d, c) => [{ label: 'Credential types', value: c.credentialTypes.map((t) => t.label).join(', ') || 'None' }],
    },
    {
      key: 'seats',
      title: 'Seats',
      description: 'The positions each unit must staff, such as Engine 1 Officer.',
      skipIf: schedulingOff,
      form: false,
      Component: Seats,
      summary: (_v, _d, c) => [{ label: 'Seats', value: String(c.seats.length) }],
    },
  ],
  review: {
    title: 'Finish',
    description: 'Each section was saved as you went. Finishing saves the department basics and modules once more and marks setup as done on the setup overview. You can run it again any time.',
    submitLabel: 'Finish setup',
  },
  commit: async (data, c) => {
    const r = await saveSettings(IDLE, settingsForm(data, c, chosenModules(data, c)));
    return r.ok ? { ok: true, message: 'Department setup is complete.', href: '/admin' } : { ...r, fieldErrors: prefix('basics', r.fieldErrors) };
  },
  Done: function Done({ result, restart }) {
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        <p>Next: add your members, then their roles and regular seats.</p>
        <div className="flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/members/new">Add a member</Link>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin">Setup overview</Link>
          <Button type="button" variant="secondary" onClick={restart}>Run setup again</Button>
        </div>
      </div>
    );
  },
};

function prefix(step: string, errors: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(Object.entries(errors).map(([k, v]) => [`${step}.${k}`, v]));
}

export function DepartmentSetupWizard({ context, saved }: { context: DepartmentSetupContext; saved: SavedProgress }) {
  return <Wizard definition={departmentSetupWizard} context={context} saved={saved} exitHref="/admin" />;
}
