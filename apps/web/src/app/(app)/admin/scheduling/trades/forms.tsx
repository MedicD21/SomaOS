'use client';
import { ActionForm } from '@/components/action-form';
import { Field, Input, Select } from '@/components/ui/field';
import { recordTradeNoShow, voidTradeNoShow } from './actions';

export type NoShowCandidate = { tradeId: string; assignmentId: string; label: string };

/** An officer records that the member covering a traded shift did not show. */
export function RecordNoShowForm({ candidates }: { candidates: NoShowCandidate[] }) {
  return (
    <ActionForm action={recordTradeNoShow} label="Record a no-show" submitLabel="Record no-show" resetOnSuccess>
      {(e) => (
        <div className="space-y-4">
          <Field id="ns-shift" label="Traded shift" error={e.assignmentId || undefined}>
            <Select id="ns-shift" name="pick" required defaultValue=""
              onChange={(ev) => {
                const [trade, assignment] = ev.target.value.split('|');
                const form = ev.target.form!;
                (form.elements.namedItem('tradeId') as HTMLInputElement).value = trade ?? '';
                (form.elements.namedItem('assignmentId') as HTMLInputElement).value = assignment ?? '';
              }}>
              <option value="">Choose a shift</option>
              {candidates.map((c) => <option key={c.assignmentId} value={`${c.tradeId}|${c.assignmentId}`}>{c.label}</option>)}
            </Select>
          </Field>
          <input type="hidden" name="tradeId" />
          <input type="hidden" name="assignmentId" />
          <Field id="ns-note" label="What happened" hint="At least 5 characters. The members involved are notified." error={e.note || undefined}>
            <Input id="ns-note" name="note" required minLength={5} maxLength={300} />
          </Field>
        </div>
      )}
    </ActionForm>
  );
}

export function VoidNoShowForm({ id, label }: { id: string; label: string }) {
  return (
    <ActionForm action={voidTradeNoShow} label={`Void no-show: ${label}`} submitLabel="Void" submitVariant="secondary" className="flex flex-wrap items-end gap-2">
      {(e) => (
        <>
          <input type="hidden" name="id" value={id} />
          <Field id={`void-${id}`} label="Reason for voiding" error={e.reason || undefined}>
            <Input id={`void-${id}`} name="reason" required minLength={5} maxLength={300} />
          </Field>
        </>
      )}
    </ActionForm>
  );
}
