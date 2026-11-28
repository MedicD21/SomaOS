'use client';
import { useState } from 'react';
import { ActionForm } from '@/components/action-form';
import { Field, Input, Select } from '@/components/ui/field';
import { overrideCeAllocation } from './actions';

type KeyOpt = { key: string; label: string };

/** Override how one class counts in one renewal (assign to a bucket, exclude, or back to automatic). */
export function OverrideForm({ enrollmentId, profileKey, classLabel, components, topics }: {
  enrollmentId: string; profileKey: string; classLabel: string; components: KeyOpt[]; topics: KeyOpt[];
}) {
  const [action, setAction] = useState('assign');
  const id = `ovr-${enrollmentId.slice(0, 8)}-${profileKey}`;
  return (
    <ActionForm action={overrideCeAllocation.bind(null, enrollmentId, profileKey)} label={`Change how ${classLabel} counts`} submitLabel="Save change" className="mt-2 space-y-3">
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`${id}-a`} label="What to do" error={e.action}>
            <Select id={`${id}-a`} name="action" value={action} onChange={(ev) => setAction(ev.target.value)}>
              <option value="assign">Count it toward…</option>
              <option value="exclude">Do not count it for this renewal</option>
              <option value="auto">Back to the course&apos;s own credit</option>
            </Select>
          </Field>
          {action === 'assign' && (
            <>
              <Field id={`${id}-c`} label="Component" error={e.component}>
                <Select id={`${id}-c`} name="component" defaultValue={components[0]?.key}>
                  {components.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </Select>
              </Field>
              <Field id={`${id}-t`} label="Topic" error={e.topic}>
                <Select id={`${id}-t`} name="topic" defaultValue="">
                  <option value="">None</option>
                  {topics.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </Select>
              </Field>
              <Field id={`${id}-h`} label="Hours" hint="Blank = all hours attended." error={e.hours}>
                <Input id={`${id}-h`} name="hours" type="number" min={0.25} step="0.25" />
              </Field>
            </>
          )}
          <Field id={`${id}-r`} label="Why?" hint="Kept in the audit trail." error={e.reason}>
            <Input id={`${id}-r`} name="reason" required />
          </Field>
        </div>
      )}
    </ActionForm>
  );
}
