'use client';
import { useRef, useState } from 'react';
import { EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_LABEL } from '@soma/validators';
import { ActionForm } from '@/components/action-form';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { saveScheduleGroup, saveScheduleSettings, saveSeatSplits, setScheduleGroupStatus, setUnitScheduleGroup } from './actions';

export type ScheduleSettingsValues = { dayStart: string | null; claimMaxHours: Record<string, number> };
export type GroupValues = { id: string; key: string; label: string; patternKey: string; sort: number; status: string };
export type SplitValues = { label: string; breaks: number[] };

export function ScheduleSettingsForm({ initial }: { initial: ScheduleSettingsValues }) {
  return (
    <ActionForm action={saveScheduleSettings} label="Schedule settings" submitLabel="Save settings">
      {(e) => (
        <div className="space-y-4">
          <Field id="ss-day" label="Operational day starts at" error={e.dayStart}
            hint="The daily summary and staffing checks run from this time to the same time the next day. Leave blank to use the main pattern's start time.">
            <Input id="ss-day" name="dayStart" type="time" defaultValue={initial.dayStart ?? ''} />
          </Field>
          <ClaimLimitFields initial={initial.claimMaxHours} errors={e} />
        </div>
      )}
    </ActionForm>
  );
}

/** Most hours of an open shift each employment type may claim (blank = no limit). */
export function ClaimLimitFields({ initial, errors, values, onChange }: {
  initial?: Record<string, number>;
  errors: Record<string, string>;
  values?: Record<string, string>;
  onChange?: (type: string, value: string) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Most hours of an open shift each employment type may claim</legend>
      <p className="text-sm text-muted">For example 12 lets full-time members claim a half but not a whole 24-hour shift. Leave blank for no limit.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {EMPLOYMENT_TYPES.map((t) => {
          const id = `ss-claim-${t}`;
          const error = errors[`claim.${t}`] ?? errors[`claimMaxHours.${t}`];
          return (
            <Field key={t} id={id} label={EMPLOYMENT_TYPE_LABEL[t]} error={error}>
              {values && onChange ? (
                <Input id={id} name={`claim.${t}`} type="number" min={1} max={48} value={values[t] ?? ''} onChange={(ev) => onChange(t, ev.target.value)}
                  aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
              ) : (
                <Input id={id} name={`claim.${t}`} type="number" min={1} max={48} defaultValue={initial?.[t] ?? ''} />
              )}
            </Field>
          );
        })}
      </div>
    </fieldset>
  );
}

export function ScheduleGroupForm({ group, patternKeys }: { group?: GroupValues; patternKeys: string[] }) {
  const p = group ? `sg-${group.id}` : 'sg-new';
  return (
    <ActionForm action={saveScheduleGroup.bind(null, group?.id ?? null)} label={group ? `Edit ${group.label}` : 'Add a schedule'}
      submitLabel={group ? 'Save' : 'Add schedule'} resetOnSuccess={!group}>
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`${p}-label`} label="Name" error={e.label} hint="As people see it, e.g. Medic units or Command.">
            <Input id={`${p}-label`} name="label" defaultValue={group?.label} required maxLength={80} />
          </Field>
          {group ? <input type="hidden" name="key" value={group.key} /> : (
            <Field id={`${p}-key`} label="Key" error={e.key} hint="Short code: lowercase letters, digits and _ (e.g. command).">
              <Input id={`${p}-key`} name="key" required pattern="[a-z][a-z0-9_]{0,39}" />
            </Field>
          )}
          <Field id={`${p}-pattern`} label="Shift pattern" error={e.patternKey}
            hint="Units in this schedule follow this pattern and its start time. A new key starts a new pattern (set it up under Shift patterns).">
            <Input id={`${p}-pattern`} name="patternKey" list={`${p}-patterns`} defaultValue={group?.patternKey ?? 'default'} required />
          </Field>
          <datalist id={`${p}-patterns`}>{patternKeys.map((k) => <option key={k} value={k} />)}</datalist>
          <Field id={`${p}-sort`} label="Order" error={e.sort}><Input id={`${p}-sort`} name="sort" type="number" min={0} max={999} defaultValue={group?.sort ?? 0} /></Field>
        </div>
      )}
    </ActionForm>
  );
}

export function ScheduleGroupStatusForm({ group }: { group: GroupValues }) {
  const archive = group.status === 'active';
  return (
    <ActionForm action={setScheduleGroupStatus.bind(null, group.id, archive ? 'archived' : 'active')} label={`${archive ? 'Archive' : 'Restore'} ${group.label}`}
      submitLabel={archive ? 'Archive' : 'Restore'} submitVariant={archive ? 'danger' : 'secondary'} className="space-y-2" />
  );
}

export function UnitGroupForm({ unit, groups }: { unit: { id: string; name: string; groupId: string | null }; groups: { id: string; label: string }[] }) {
  const id = `ug-${unit.id}`;
  return (
    <ActionForm action={setUnitScheduleGroup.bind(null, unit.id)} label={`Schedule for ${unit.name}`} submitLabel="Save" submitVariant="secondary" className="flex flex-wrap items-end gap-2">
      <Field id={id} label={`${unit.name} follows`}>
        <Select id={id} name="groupId" defaultValue={unit.groupId ?? ''}>
          <option value="">The main pattern</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
        </Select>
      </Field>
    </ActionForm>
  );
}

type Row = { key: number; label: string; breaks: string };

/** A seat's split options: each a name and the split times in hours after the shift start. */
export function SeatSplitsForm({ seat, initial, shiftStart }: { seat: { id: string; label: string }; initial: SplitValues[]; shiftStart: string }) {
  const next = useRef(initial.length);
  const [rows, setRows] = useState<Row[]>(initial.map((s, key) => ({ key, label: s.label, breaks: s.breaks.join(', ') })));
  const p = `split-${seat.id}`;
  return (
    <ActionForm action={saveSeatSplits.bind(null, seat.id)} label={`Splits for ${seat.label}`} submitLabel="Save splits">
      {(e) => (
        <div className="space-y-3">
          <p className="text-sm text-muted">
            Split times are hours after the shift start ({shiftStart}). For a 24-hour shift starting 06:00, 6 splits it 06–12 / 12–06 and
            12 splits it into two halves. Several times (6, 12) make three pieces.
          </p>
          {rows.map((r, i) => (
            <div key={r.key} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field id={`${p}-${r.key}-label`} label={`Split ${i + 1} name`} error={e[`split.${i}.label`]}>
                <Input id={`${p}-${r.key}-label`} name={`split.${i}.label`} value={r.label} maxLength={60}
                  onChange={(ev) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, label: ev.target.value } : x)))} />
              </Field>
              <Field id={`${p}-${r.key}-breaks`} label={`Split ${i + 1} times (hours)`} error={e[`split.${i}.breaks`]}>
                <Input id={`${p}-${r.key}-breaks`} name={`split.${i}.breaks`} value={r.breaks} inputMode="decimal" placeholder="e.g. 12"
                  onChange={(ev) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, breaks: ev.target.value } : x)))} />
              </Field>
              <Button type="button" variant="secondary" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>Remove split {i + 1}</Button>
            </div>
          ))}
          <Button type="button" variant="secondary" onClick={() => setRows((rs) => [...rs, { key: next.current++, label: '', breaks: '' }])} disabled={rows.length >= 6}>
            Add a split
          </Button>
        </div>
      )}
    </ActionForm>
  );
}
