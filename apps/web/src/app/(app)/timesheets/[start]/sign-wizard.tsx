'use client';
import Link from 'next/link';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Wizard, WizardCheckbox, WizardText, type StepProps, type WizardData, type WizardDefinition } from '@/components/wizard';
import { signTimeSheet } from '../actions';

/** One record as the member reviews it; display strings are prepared on the server. */
export type SignRecord = {
  key: string;
  day: string;
  what: string;
  category: string;
  hours: number;
  detail: string;
};

export type SignContext = {
  start: string;
  periodLabel: string;
  records: SignRecord[];
  attestation: string;
  approvers: string[];
  memberName: string;
  returnComment: string | null;
};
type P = StepProps<SignContext>;

const control = 'block w-full min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg aria-[invalid=true]:border-danger';
const hrs = (n: number) => `${Math.round(n * 100) / 100} h`;

/** Each record needs a choice; "different" needs hours (0 to 48) and a note. Field keys: r<i>_choice / _hours / _note. */
function recordsSchema(c: SignContext) {
  const shape: Record<string, z.ZodType> = {};
  c.records.forEach((_, i) => {
    shape[`r${i}_choice`] = z.enum(['verified', 'different'], 'Mark this record verified, or enter the hours you worked');
    shape[`r${i}_hours`] = z.string().optional();
    shape[`r${i}_note`] = z.string().optional();
  });
  return z.object(shape).superRefine((v, ctx) => {
    c.records.forEach((_, i) => {
      if (v[`r${i}_choice`] !== 'different') return;
      const raw = String(v[`r${i}_hours`] ?? '').trim();
      const h = Number(raw);
      if (raw === '' || !Number.isFinite(h) || h < 0 || h > 48) ctx.addIssue({ code: 'custom', path: [`r${i}_hours`], message: 'Enter the hours you worked (0 to 48)' });
      if (String(v[`r${i}_note`] ?? '').trim().length < 5) ctx.addIssue({ code: 'custom', path: [`r${i}_note`], message: 'Explain the difference (at least 5 characters)' });
    });
  });
}

const attestSchema = z.object({
  agree: z.literal(true, 'Tick the box to agree to the statement'),
  name: z.string().trim().min(3, 'Type your full name to sign').max(120, 'Keep your name under 120 characters'),
});

function Records(p: P) {
  const { records } = p.context;
  if (records.length === 0) {
    return <p>You have no time records in this pay period. You can still sign to confirm that.</p>;
  }
  const markAll = () => records.forEach((_, i) => { if (!p.values[`r${i}_choice`]) p.set(`r${i}_choice`, 'verified'); });
  const total = records.reduce((s, r) => s + r.hours, 0);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">{records.length} record{records.length === 1 ? '' : 's'} · {hrs(total)} in all.</p>
        <Button type="button" variant="secondary" onClick={markAll}>Mark the rest verified</Button>
      </div>
      <ol aria-label="Time records" className="space-y-3">
        {records.map((r, i) => {
          const id = `${p.idPrefix}-r${i}`;
          const choice = p.values[`r${i}_choice`];
          const choiceError = p.errors[`r${i}_choice`];
          const hoursError = p.errors[`r${i}_hours`];
          const noteError = p.errors[`r${i}_note`];
          return (
            <li key={r.key} className="rounded-lg border border-line p-4">
              <fieldset className="space-y-3" aria-describedby={choiceError ? `${id}-choice-error` : undefined}>
                <legend className="font-semibold">{r.day} · {r.what} · {hrs(r.hours)}</legend>
                <p className="text-sm text-muted">{r.category}{r.detail ? ` · ${r.detail}` : ''}</p>
                <div className="flex flex-wrap gap-4">
                  <label className="inline-flex min-h-11 items-center gap-2">
                    <input type="radio" name={`${id}-choice`} className="h-5 w-5" checked={choice === 'verified'}
                      onChange={() => p.set(`r${i}_choice`, 'verified')} aria-invalid={choiceError ? true : undefined} />
                    Hours verified
                  </label>
                  <label className="inline-flex min-h-11 items-center gap-2">
                    <input type="radio" name={`${id}-choice`} className="h-5 w-5" checked={choice === 'different'}
                      onChange={() => p.set(`r${i}_choice`, 'different')} aria-invalid={choiceError ? true : undefined} />
                    Different hours
                  </label>
                </div>
                {choiceError && <p id={`${id}-choice-error`} className="text-sm text-danger">{choiceError}</p>}
                {choice === 'different' && (
                  <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                    <div className="space-y-1">
                      <label htmlFor={`${id}-hours`} className="block text-sm font-medium">Hours you worked</label>
                      <input id={`${id}-hours`} inputMode="decimal" className={control} value={String(p.values[`r${i}_hours`] ?? '')}
                        onChange={(e) => p.set(`r${i}_hours`, e.target.value)} aria-invalid={hoursError ? true : undefined}
                        aria-describedby={hoursError ? `${id}-hours-error` : undefined} />
                      {hoursError && <p id={`${id}-hours-error`} className="text-sm text-danger">{hoursError}</p>}
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={`${id}-note`} className="block text-sm font-medium">What was different?</label>
                      <input id={`${id}-note`} className={control} value={String(p.values[`r${i}_note`] ?? '')}
                        onChange={(e) => p.set(`r${i}_note`, e.target.value)} aria-invalid={noteError ? true : undefined}
                        aria-describedby={noteError ? `${id}-note-error` : undefined} />
                      {noteError && <p id={`${id}-note-error`} className="text-sm text-danger">{noteError}</p>}
                    </div>
                  </div>
                )}
              </fieldset>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Attest(p: P) {
  return (
    <div className="space-y-4">
      <blockquote className="whitespace-pre-line rounded-md border-l-4 border-line bg-bg p-4">{p.context.attestation}</blockquote>
      <WizardCheckbox step={p} name="agree" label="I have read and agree to this statement" />
      <WizardText step={p} name="name" label="Type your full name to sign" required autoComplete="name"
        hint={`As it appears on your record: ${p.context.memberName}.`} />
    </div>
  );
}

function linesFrom(data: WizardData, c: SignContext) {
  const v = data.records ?? {};
  return c.records.map((r, i) =>
    v[`r${i}_choice`] === 'different'
      ? { key: r.key, verified: false, hours: String(v[`r${i}_hours`] ?? '').trim(), note: String(v[`r${i}_note`] ?? '').trim() }
      : { key: r.key, verified: true },
  );
}

export const signWizard: WizardDefinition<SignContext> = {
  key: 'time-sheet-sign',
  title: 'Sign your time sheet',
  steps: [
    {
      key: 'records',
      title: 'Check each time record',
      description: 'Confirm the hours on every record, or enter the hours you actually worked and say why.',
      help: 'These are your scheduled shifts, approved leave and recorded extra time for the pay period. If a record is wrong, choose "Different hours". Your approvers see your note; payroll applies any change.',
      schema: (c) => recordsSchema(c),
      defaults: () => ({}),
      Component: Records,
      summary: (v, _d, c) => {
        const changed = c.records.map((r, i) => ({ r, i })).filter(({ i }) => v[`r${i}_choice`] === 'different');
        return [
          { label: 'Verified', value: `${c.records.length - changed.length} of ${c.records.length}` },
          ...changed.map(({ r, i }) => ({ label: `${r.day} ${r.what}`, value: `${hrs(r.hours)} → ${String(v[`r${i}_hours`])} h: ${String(v[`r${i}_note`])}` })),
        ];
      },
    },
    {
      key: 'attest',
      title: 'Sign the statement',
      description: 'Read the statement and sign with your name.',
      schema: attestSchema,
      defaults: () => ({ agree: false, name: '' }),
      Component: Attest,
      summary: (v) => [{ label: 'Signed as', value: String(v.name ?? '') }],
    },
  ],
  review: {
    title: 'Review and sign',
    description: 'Once signed, your time sheet goes to your approvers. If they return it, you can sign again.',
    submitLabel: 'Sign time sheet',
  },
  commit: (data, c) =>
    signTimeSheet({ start: c.start, lines: linesFrom(data, c), agree: data.attest?.agree === true, name: String(data.attest?.name ?? '') }),
  Done: ({ context }) => (
    <div className="space-y-3">
      <p role="status">Your time sheet for {context.periodLabel} is signed.</p>
      <p>{context.approvers.length ? `Next: ${context.approvers.join(', then ')}.` : 'No approval is needed.'}</p>
      <Link className="underline" href="/timesheets">Back to my time sheets</Link>
    </div>
  ),
};

export function SignWizard({ context }: { context: SignContext }) {
  return <Wizard definition={signWizard} context={context} persist={false} exitHref="/timesheets" />;
}
