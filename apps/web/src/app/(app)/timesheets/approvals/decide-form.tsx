'use client';
import { useState } from 'react';
import { ActionForm } from '@/components/action-form';
import { Field, Input } from '@/components/ui/field';
import { decideTimeSheet } from '../actions';

export type DecideRecord = { key: string; label: string; hours: number; proposed: number | null };

/**
 * Approve, return with a comment, or approve with corrections. A correction is a new record linked to the
 * original; the original and the member's answer are kept.
 */
export function DecideForm({ submissionId, step, records, idPrefix }: { submissionId: string; step: string; records: DecideRecord[]; idPrefix: string }) {
  const [action, setAction] = useState<'approve' | 'return' | 'correct'>('approve');
  const submit = { approve: `Approve as ${step}`, return: 'Return to member', correct: `Approve with corrections as ${step}` }[action];
  return (
    <ActionForm action={decideTimeSheet.bind(null, submissionId)} label={`Decide ${step}`} submitLabel={submit}
      submitVariant={action === 'return' ? 'danger' : 'primary'}>
      {(e) => (
        <>
          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">Decision</legend>
            <div className="flex flex-wrap gap-4">
              {([['approve', 'Approve'], ['return', 'Return with comments'], ['correct', 'Correct hours']] as const).map(([v, l]) => (
                <label key={v} className="inline-flex min-h-11 items-center gap-2">
                  <input type="radio" name="action" value={v} className="h-5 w-5" checked={action === v} onChange={() => setAction(v)} />
                  {l}
                </label>
              ))}
            </div>
          </fieldset>
          {action === 'correct' && (
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">Corrected hours (leave a record blank to keep it)</legend>
              {e.corrections && <p className="text-sm text-danger">{e.corrections}</p>}
              {records.map((r, i) => (
                <div key={r.key} className="grid gap-2 sm:grid-cols-[1fr_8rem_1fr]">
                  <p className="self-center text-sm">{r.label}{r.proposed !== null ? ` (member says ${r.proposed} h)` : ''}</p>
                  <Field id={`${idPrefix}-h${i}`} label="Hours">
                    <Input id={`${idPrefix}-h${i}`} name={`corr.${r.key}.hours`} inputMode="decimal"
                      defaultValue={r.proposed !== null ? String(r.proposed) : ''} />
                  </Field>
                  <Field id={`${idPrefix}-n${i}`} label="Why">
                    <Input id={`${idPrefix}-n${i}`} name={`corr.${r.key}.note`} />
                  </Field>
                </div>
              ))}
              {e[`corrections.0.note`] && <p className="text-sm text-danger">{e[`corrections.0.note`]}</p>}
              {e[`corrections.0.hours`] && <p className="text-sm text-danger">{e[`corrections.0.hours`]}</p>}
            </fieldset>
          )}
          <Field id={`${idPrefix}-comment`} label={action === 'return' ? 'What needs fixing?' : 'Comment (optional)'} error={e.comment}>
            <Input id={`${idPrefix}-comment`} name="comment" aria-invalid={e.comment ? true : undefined} />
          </Field>
        </>
      )}
    </ActionForm>
  );
}
