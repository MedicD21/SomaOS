'use client';
import Link from 'next/link';
import { useState } from 'react';
import { EMPLOYMENT_TYPE_LABEL, EMPLOYMENT_TYPES, schedulingSettingsStepSchema } from '@soma/validators';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { IDLE, Wizard, WizardText, toFormData, type SavedProgress, type StepProps, type WizardDefinition } from '@/components/wizard';
import { PatternForm, type PatternValues } from '../patterns/forms';
import { SeatForm } from '../seats/forms';
import { saveScheduleSettings } from './actions';
import { ClaimLimitFields, ScheduleGroupForm, ScheduleGroupStatusForm, SeatSplitsForm, UnitGroupForm, type GroupValues } from './forms';

type Option = { id: string; label: string };

/** Loaded by page.tsx on every render, so lists update after each embedded form saves. */
export type SchedulingSetupContext = {
  settings: { dayStart: string | null; claimMaxHours: Record<string, number> };
  patterns: { key: string; approved: boolean; draftVersion: number | null; shiftStart: string | null; initial: PatternValues }[];
  starterPattern: PatternValues;
  shifts: { key: string; label: string }[];
  groups: GroupValues[];
  units: { id: string; name: string; groupId: string | null; patternKey: string }[];
  seats: { id: string; label: string; unit: string; splits: { label: string; breaks: number[] }[]; shiftStart: string; splitText: string[] }[];
  seatOptions: { units: Option[]; ranks: Option[]; types: Option[] };
  staffing: { approved: boolean; draftVersion: number | null };
  terms: { shift: string };
};
type P = StepProps<SchedulingSetupContext>;

function List({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-muted">{empty}</p>;
  return (
    <ul className="flex flex-wrap gap-2">
      {items.map((i, n) => <li key={n} className="rounded-md border border-line px-3 py-1 text-sm">{i}</li>)}
    </ul>
  );
}

// Steps -------------------------------------------------------------------------------------

function DayStep(p: P) {
  const claims = (p.values.claimMaxHours as Record<string, string> | undefined) ?? {};
  return (
    <div className="space-y-4">
      <WizardText step={p} name="dayStart" type="time" label="Operational day starts at"
        hint="The daily summary and the staffing checks run from this time to the same time the next day (Aladtec calls it the Split Time of Day). Leave blank to use the main pattern's start time." />
      <ClaimLimitFields errors={Object.fromEntries(Object.entries(p.errors).map(([k, v]) => [k.replace(/^claimMaxHours\./, 'claim.'), v]))}
        values={claims} onChange={(t, v) => p.set('claimMaxHours', { ...claims, [t]: v })} />
    </div>
  );
}

function PatternsStep(p: P) {
  const c = p.context;
  const [key, setKey] = useState(c.patterns[0]?.key ?? 'default');
  const [newKey, setNewKey] = useState('');
  const current = c.patterns.find((x) => x.key === key);
  return (
    <div className="space-y-4">
      <p>Every unit follows a shift pattern. Most departments need one; add another when some units start at a different time (for example command units at 07:30).</p>
      <ul className="space-y-1">
        {c.patterns.map((x) => (
          <li key={x.key} className="text-sm">
            <span className="font-semibold">{x.key === 'default' ? 'Main pattern (default)' : x.key}</span>
            {' — '}{x.approved ? `approved, starts ${x.shiftStart ?? '?'}` : x.draftVersion ? `draft v${x.draftVersion}, not approved yet` : 'not set up'}
            {' · '}<Link className="underline" href={`/admin/scheduling/patterns${x.key === 'default' ? '' : `?key=${x.key}`}`}>Simulate and approve</Link>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-end gap-3">
        <Field id={`${p.idPrefix}-key`} label="Edit pattern">
          <Select id={`${p.idPrefix}-key`} value={key} onChange={(e) => setKey(e.target.value)}>
            {c.patterns.map((x) => <option key={x.key} value={x.key}>{x.key === 'default' ? 'Main pattern (default)' : x.key}</option>)}
            {!c.patterns.some((x) => x.key === key) && <option value={key}>{key} (new)</option>}
          </Select>
        </Field>
        <Field id={`${p.idPrefix}-newkey`} label="Or start a new pattern" hint="Key: lowercase letters, digits and _.">
          <Input id={`${p.idPrefix}-newkey`} value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="e.g. command" />
        </Field>
        <Button type="button" variant="secondary" disabled={!/^[a-z][a-z0-9_]{0,39}$/.test(newKey)} onClick={() => { setKey(newKey); setNewKey(''); }}>
          Start pattern
        </Button>
      </div>
      {c.shifts.length === 0 ? (
        <p className="text-muted">Add your {c.terms.shift.toLowerCase()}s first under Department setup.</p>
      ) : (
        <div className="rounded-md border border-line p-4">
          <h3 className="mb-3 font-semibold">{key === 'default' ? 'Main pattern' : `Pattern “${key}”`}</h3>
          <PatternForm key={key} initial={current?.initial ?? c.starterPattern} shifts={c.shifts} platoonLabel={c.terms.shift} patternKey={key} />
          <p className="mt-2 text-sm text-muted">Saving makes a draft. Approve it under Shift patterns after simulating, so nothing changes by accident.</p>
        </div>
      )}
    </div>
  );
}

function SchedulesStep(p: P) {
  const c = p.context;
  const active = c.groups.filter((g) => g.status === 'active');
  const patternKeys = c.patterns.map((x) => x.key);
  return (
    <div className="space-y-4">
      <p>A schedule groups the units that share a pattern, like “Medic units” or “Command”. Units not in a schedule follow the main pattern.</p>
      <List items={c.groups.map((g) => `${g.label} → ${g.patternKey}${g.status === 'archived' ? ' (archived)' : ''}`)} empty="No schedules yet: every unit follows the main pattern." />
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a schedule</h3>
        <ScheduleGroupForm patternKeys={patternKeys} />
      </div>
      {c.groups.map((g) => (
        <details key={g.id} className="rounded-md border border-line p-3">
          <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold">Edit {g.label}</summary>
          <ScheduleGroupForm group={g} patternKeys={patternKeys} />
          <ScheduleGroupStatusForm group={g} />
        </details>
      ))}
      {active.length > 0 && (
        <section aria-labelledby={`${p.idPrefix}-units`} className="space-y-2">
          <h3 id={`${p.idPrefix}-units`} className="font-semibold">Which schedule each unit follows</h3>
          {c.units.map((u) => <UnitGroupForm key={u.id} unit={u} groups={active} />)}
        </section>
      )}
    </div>
  );
}

function SeatsStep(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <p>Seats are the positions each unit staffs, with the credentials they need. A seat can be split into pieces (06–12 / 12–06, or halves) so two members can cover it.</p>
      {c.seatOptions.units.length === 0 ? <p className="text-muted">Add units first under Org structure.</p> : (
        <div className="rounded-md border border-line p-4">
          <h3 className="mb-3 font-semibold">Add a seat</h3>
          <SeatForm units={c.seatOptions.units} ranks={c.seatOptions.ranks} types={c.seatOptions.types} />
        </div>
      )}
      {c.seats.length === 0 ? <p className="text-muted">No seats yet.</p> : (
        <ul className="space-y-2">
          {c.seats.map((s) => (
            <li key={s.id} className="rounded-md border border-line p-3">
              <p className="font-semibold">{s.unit}: {s.label}</p>
              <p className="text-sm text-muted">{s.splitText.length ? `Splits: ${s.splitText.join('; ')}` : 'Not split'}</p>
              <details>
                <summary className="inline-flex min-h-11 cursor-pointer items-center underline">Splits for {s.unit} {s.label}</summary>
                <SeatSplitsForm seat={{ id: s.id, label: `${s.unit} ${s.label}` }} initial={s.splits} shiftStart={s.shiftStart} />
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StaffingStep(p: P) {
  const s = p.context.staffing;
  return (
    <div className="space-y-3">
      <p role="status">
        {s.approved ? 'Staffing rules are approved and checked on the roster and the daily summary, minute by minute, split seats included.'
          : s.draftVersion ? `Staffing rules draft v${s.draftVersion} is saved but not approved yet.`
            : 'No staffing rules yet.'}
      </p>
      <p>Minimums (for example 2 ALS per ambulance and 25 across the department) are set under <Link className="underline" href="/admin/scheduling/staffing">Staffing rules</Link>.</p>
    </div>
  );
}

// Definition --------------------------------------------------------------------------------

export const schedulingSetupWizard: WizardDefinition<SchedulingSetupContext> = {
  key: 'scheduling-setup',
  title: 'Scheduling setup',
  description: 'Set up how your department is scheduled, one part at a time: the operational day, shift patterns, schedules, seats and staffing. Each part saves as you go.',
  steps: [
    {
      key: 'day',
      title: 'Operational day and open shifts',
      description: 'When the schedule day starts, and how much of an open shift each kind of member may claim.',
      help: 'Some departments let full-time members claim only half of a 24-hour open shift. Set 12 for Full-time to do that.',
      schema: schedulingSettingsStepSchema,
      defaults: (c) => ({
        dayStart: c.settings.dayStart ?? '',
        claimMaxHours: Object.fromEntries(EMPLOYMENT_TYPES.map((t) => [t, c.settings.claimMaxHours[t] !== undefined ? String(c.settings.claimMaxHours[t]) : ''])),
      }),
      Component: DayStep,
      save: async (v) => {
        const claims = (v.claimMaxHours as Record<string, string> | undefined) ?? {};
        const r = await saveScheduleSettings(IDLE, toFormData({
          dayStart: v.dayStart ?? '',
          ...Object.fromEntries(EMPLOYMENT_TYPES.map((t) => [`claim.${t}`, claims[t] ?? ''])),
        }));
        return { ...r, fieldErrors: Object.fromEntries(Object.entries(r.fieldErrors ?? {}).map(([k, m]) => [k.replace(/^claim\./, 'claimMaxHours.'), m])) };
      },
      summary: (v) => {
        const claims = Object.entries((v.claimMaxHours as Record<string, string> | undefined) ?? {}).filter(([, h]) => h);
        return [
          { label: 'Day starts', value: String(v.dayStart || 'At the main pattern’s start') },
          { label: 'Claim limits', value: claims.length ? claims.map(([t, h]) => `${EMPLOYMENT_TYPE_LABEL[t as keyof typeof EMPLOYMENT_TYPE_LABEL] ?? t}: ${h} h`).join(', ') : 'None' },
        ];
      },
    },
    {
      key: 'patterns',
      title: 'Shift patterns',
      description: 'The rotations, and when shifts start. Add one per start time.',
      form: false,
      Component: PatternsStep,
      summary: (_v, _d, c) => [{ label: 'Patterns', value: c.patterns.map((x) => `${x.key}: ${x.approved ? 'approved' : x.draftVersion ? 'draft' : 'not set'}`).join(', ') }],
    },
    {
      key: 'schedules',
      title: 'Schedules',
      description: 'Group units that share a pattern and start time.',
      form: false,
      Component: SchedulesStep,
      summary: (_v, _d, c) => [{ label: 'Schedules', value: c.groups.filter((g) => g.status === 'active').map((g) => g.label).join(', ') || 'None (one pattern)' }],
    },
    {
      key: 'seats',
      title: 'Seats and splits',
      description: 'Positions, the credentials they need, and how a seat may be split.',
      form: false,
      Component: SeatsStep,
      summary: (_v, _d, c) => [
        { label: 'Seats', value: String(c.seats.length) },
        { label: 'Split seats', value: String(c.seats.filter((s) => s.splits.length > 0).length) },
      ],
    },
    {
      key: 'staffing',
      title: 'Staffing rules',
      description: 'Minimum staffing is checked against these seats.',
      form: false,
      Component: StaffingStep,
      summary: (_v, _d, c) => [{ label: 'Staffing rules', value: c.staffing.approved ? 'Approved' : c.staffing.draftVersion ? 'Draft' : 'Not set' }],
    },
  ],
  review: {
    title: 'Review',
    description: 'Each part was saved as you went. Finishing marks scheduling setup as done on the setup overview; run it again any time.',
    submitLabel: 'Finish scheduling setup',
  },
  commit: async () => ({ ok: true, message: 'Scheduling setup is complete.', href: '/daily' }),
  Done: function Done({ result, restart }) {
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        <div className="flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center underline" href="/daily">Daily summary</Link>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/scheduling/patterns">Shift patterns</Link>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin">Setup overview</Link>
          <Button type="button" variant="secondary" onClick={restart}>Run again</Button>
        </div>
      </div>
    );
  },
};

export function SchedulingSetupWizard({ context, saved }: { context: SchedulingSetupContext; saved: SavedProgress }) {
  return <Wizard definition={schedulingSetupWizard} context={context} saved={saved} exitHref="/admin/scheduling/patterns" />;
}
