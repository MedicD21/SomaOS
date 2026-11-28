'use client';
import { ActionForm } from '@/components/action-form';
import { Field, Input } from '@/components/ui/field';
import { closePeriod, reopenPeriod } from './actions';

export function ClosePeriodForm({ start, signoffWarning = null }: { start: string; signoffWarning?: string | null }) {
  return (
    <ActionForm action={closePeriod.bind(null, start)} label="Close pay period" submitLabel="Close pay period">
      {signoffWarning && (
        <label className="inline-flex min-h-11 items-center gap-2">
          <input type="checkbox" name="closeAnyway" className="h-5 w-5" />
          <span>Close anyway ({signoffWarning})</span>
        </label>
      )}
    </ActionForm>
  );
}

export function ReopenPeriodForm({ id }: { id: string }) {
  return (
    <ActionForm action={reopenPeriod.bind(null, id)} label="Reopen pay period" submitLabel="Reopen pay period" submitVariant="secondary">
      {(e) => (
        <Field id="reopen-reason" label="Why is it being reopened?" error={e.reason}><Input id="reopen-reason" name="reason" required /></Field>
      )}
    </ActionForm>
  );
}
