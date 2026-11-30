'use client';
import { ActionForm } from '@/components/action-form';
import { Field, Input } from '@/components/ui/field';
import { removeScheduleView, saveScheduleView } from './actions';

/** Saves the view's current filter under a name; each person's saved views are their own. */
export function SaveViewForm({ view, settings }: { view: 'daily' | 'month'; settings: Record<string, string> }) {
  const id = `save-view-${view}`;
  return (
    <ActionForm action={saveScheduleView.bind(null, view, settings)} label="Save this view" submitLabel="Save view" submitVariant="secondary" className="flex flex-wrap items-end gap-2" resetOnSuccess>
      {(e) => (
        <Field id={id} label="Name" error={e.name}>
          <Input id={id} name="name" maxLength={60} required placeholder="e.g. Medic units" />
        </Field>
      )}
    </ActionForm>
  );
}

export function RemoveViewForm({ id, name, path }: { id: string; name: string; path: '/daily' | '/schedule' }) {
  return (
    <ActionForm action={removeScheduleView.bind(null, id, path)} label={`Remove saved view ${name}`} submitLabel={`Remove ${name}`} submitVariant="secondary" className="inline-block" />
  );
}
