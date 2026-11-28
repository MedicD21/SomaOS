'use client';
import { WizardCheckboxGroup, WizardSelect, type StepProps } from '@/components/wizard';

export type AudienceChoices = { units: { value: string; label: string }[]; roles: { value: string; label: string }[]; ranks: { value: string; label: string }[]; shifts: { value: string; label: string }[] };
type Labels = { station: string; shift: string };

/** "Everyone" or a mix of stations, roles, ranks and shifts. Stores audience, orgUnitIds, roleIds, rankIds, shiftIds. */
export function AudienceFields<C>({ step, choices, terms, label }: { step: StepProps<C>; choices: AudienceChoices; terms: Labels; label: string }) {
  const custom = step.values.audience === 'custom';
  return (
    <div className="space-y-4">
      <WizardSelect step={step} name="audience" label={label} options={[
        { value: 'all', label: 'Everyone in the department' },
        { value: 'custom', label: `Chosen ${terms.station.toLowerCase()}s, roles, ranks or ${terms.shift.toLowerCase()}s` },
      ]} />
      {custom && (
        <div className="space-y-4 rounded-md border border-line p-4">
          <p className="text-sm text-muted">Anyone who matches at least one choice must read it. A {terms.station.toLowerCase()} includes everything under it.</p>
          {choices.units.length > 0 && <WizardCheckboxGroup step={step} name="orgUnitIds" label={`${terms.station}s and units`} options={choices.units} />}
          {choices.ranks.length > 0 && <WizardCheckboxGroup step={step} name="rankIds" label="Ranks" options={choices.ranks} />}
          {choices.shifts.length > 0 && <WizardCheckboxGroup step={step} name="shiftIds" label={`${terms.shift}s`} options={choices.shifts} />}
          {choices.roles.length > 0 && <WizardCheckboxGroup step={step} name="roleIds" label="Roles" options={choices.roles} />}
        </div>
      )}
    </div>
  );
}

/** One line for the review step. */
export function describeAudienceStep(v: Record<string, unknown>, choices: AudienceChoices): string {
  if (v.audience !== 'custom') return 'Everyone in the department';
  const names = (key: string, opts: { value: string; label: string }[]) =>
    ((v[key] as string[] | undefined) ?? []).map((id) => opts.find((o) => o.value === id)?.label ?? 'unknown');
  const all = [...names('orgUnitIds', choices.units), ...names('rankIds', choices.ranks), ...names('shiftIds', choices.shifts), ...names('roleIds', choices.roles)];
  return all.length ? all.join(', ') : 'Nobody chosen yet';
}
