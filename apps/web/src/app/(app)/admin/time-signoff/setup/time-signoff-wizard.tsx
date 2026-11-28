'use client';
import Link from 'next/link';
import {
  signoffAttestationStepSchema, signoffChainStepSchema, signoffCloseStepSchema, signoffDeadlineStepSchema,
} from '@soma/validators';
import { Button } from '@/components/ui/button';
import {
  IDLE, Wizard, WizardCheckbox, WizardSelect, WizardText, toFormData,
  type SavedProgress, type StepProps, type WizardDefinition,
} from '@/components/wizard';
import { saveTimeSignoffPolicy } from '../actions';

type Step = { label: string; scope: string };

/** The policy in force (to start from) and the department's words. Loaded by page.tsx. */
export type TimeSignoffContext = {
  current: {
    attestation: string;
    steps: Step[];
    deadlineDays: number;
    remindersEnabled: boolean;
    reminderEveryDays: number;
    closeMode: string;
    closeRequires: string;
  } | null;
  terms: { station: string };
};
type P = StepProps<TimeSignoffContext>;

const control = 'block w-full min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg aria-[invalid=true]:border-danger';

/** A neutral starting statement; every department should put its own wording here. */
export const STARTER_ATTESTATION =
  'I have reviewed every time record above. The hours are true and complete to the best of my knowledge, and I have noted every difference.';

const SCOPES = (station: string) => [
  { value: 'covering', label: `An officer over the member's ${station.toLowerCase()} and shift` },
  { value: 'department', label: 'Anyone with department-wide approval rights' },
];

function Attestation(p: P) {
  const id = `${p.idPrefix}-attestation`;
  const error = p.errors.attestation;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">Statement members sign</label>
      <textarea id={id} rows={5} className={control} value={String(p.values.attestation ?? '')}
        onChange={(e) => p.set('attestation', e.target.value)} aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`} />
      <p id={`${id}-hint`} className="text-sm text-muted">Shown to every member at the end of each pay period. Use your department&apos;s own wording; ask counsel if unsure.</p>
      {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
    </div>
  );
}

function Chain(p: P) {
  const steps: Step[] = Array.isArray(p.values.steps) ? (p.values.steps as Step[]) : [];
  const setStep = (i: number, patch: Partial<Step>) => p.set('steps', steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...steps];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    p.set('steps', next);
  };
  return (
    <div className="space-y-4">
      {p.errors.steps && <p className="text-sm text-danger">{p.errors.steps}</p>}
      {steps.length === 0 && <p>No approval: a signed time sheet is final. Add a step to have someone approve it.</p>}
      <ol aria-label="Approval steps" className="space-y-3">
        {steps.map((s, i) => {
          const id = `${p.idPrefix}-s${i}`;
          const le = p.errors[`steps.${i}.label`];
          const se = p.errors[`steps.${i}.scope`];
          return (
            <li key={i} className="space-y-3 rounded-lg border border-line p-4">
              <p className="font-semibold">Step {i + 1}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor={`${id}-label`} className="block text-sm font-medium">Name of this step</label>
                  <input id={`${id}-label`} className={control} value={s.label} placeholder="e.g. Supervisor"
                    onChange={(e) => setStep(i, { label: e.target.value })} aria-invalid={le ? true : undefined}
                    aria-describedby={le ? `${id}-label-error` : undefined} />
                  {le && <p id={`${id}-label-error`} className="text-sm text-danger">{le}</p>}
                </div>
                <div className="space-y-1">
                  <label htmlFor={`${id}-scope`} className="block text-sm font-medium">Who approves</label>
                  <select id={`${id}-scope`} className={control} value={s.scope} onChange={(e) => setStep(i, { scope: e.target.value })}
                    aria-invalid={se ? true : undefined} aria-describedby={se ? `${id}-scope-error` : undefined}>
                    <option value="">Choose…</option>
                    {SCOPES(p.context.terms.station).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  {se && <p id={`${id}-scope-error`} className="text-sm text-danger">{se}</p>}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {i > 0 && <Button type="button" variant="secondary" onClick={() => move(i, -1)}>Move up</Button>}
                {i < steps.length - 1 && <Button type="button" variant="secondary" onClick={() => move(i, 1)}>Move down</Button>}
                <Button type="button" variant="danger" onClick={() => p.set('steps', steps.filter((_, j) => j !== i))}>Remove step {i + 1}</Button>
              </div>
            </li>
          );
        })}
      </ol>
      {steps.length < 5 && (
        <Button type="button" variant="secondary" onClick={() => p.set('steps', [...steps, { label: '', scope: steps.length === 0 ? 'covering' : 'department' }])}>
          Add an approval step
        </Button>
      )}
      <p className="text-sm text-muted">Approvers need the &ldquo;Approve, return or correct time sheets&rdquo; permission. Nobody approves their own sheet, and each step needs a different person.</p>
    </div>
  );
}

function Deadlines(p: P) {
  return (
    <div className="space-y-4">
      <WizardText step={p} name="deadlineDays" label="Days after the period ends that sheets are due" type="number" required
        hint="0 means due on the period's last day." />
      <WizardCheckbox step={p} name="remindersEnabled" label="Remind members who have not signed" />
      {p.values.remindersEnabled === true && (
        <WizardText step={p} name="reminderEveryDays" label="Remind them every … days" type="number" required
          hint="Reminders start on the period's last day and stop once the member signs or payroll closes the period." />
      )}
    </div>
  );
}

function Close(p: P) {
  return (
    <div className="space-y-4">
      <WizardSelect step={p} name="closeMode" label="When payroll closes a period with sheets outstanding" options={[
        { value: 'warn', label: 'Warn, and let payroll close anyway' },
        { value: 'block', label: 'Block the close until every sheet is done' },
        { value: 'off', label: 'Do not check' },
      ]} />
      <WizardSelect step={p} name="closeRequires" label="A sheet counts as done when it is" options={[
        { value: 'signed', label: 'Signed by the member' },
        { value: 'approved', label: 'Approved at every step' },
      ]} />
    </div>
  );
}

const MODE = { warn: 'Warn', block: 'Block', off: 'Not checked' } as Record<string, string>;

export const timeSignoffWizard: WizardDefinition<TimeSignoffContext> = {
  key: 'time-signoff-setup',
  title: 'Time sign-off setup',
  description: 'How members review and sign their time each pay period, who approves it, and what payroll close does.',
  steps: [
    {
      key: 'attestation',
      title: 'Attestation wording',
      description: 'The statement every member signs under their time records.',
      schema: signoffAttestationStepSchema,
      defaults: (c) => ({ attestation: c.current?.attestation ?? STARTER_ATTESTATION }),
      Component: Attestation,
      summary: (v) => [{ label: 'Statement', value: String(v.attestation ?? '') }],
    },
    {
      key: 'chain',
      title: 'Approval chain',
      description: 'Who approves a signed time sheet, in order (for example supervisor, then chief).',
      help: '"An officer over the member" means someone whose approval grant covers the member\'s station and shift (a station or shift-limited role). "Department-wide" means someone granted approval for the whole department. Each step can approve, return the sheet with a comment, or correct hours.',
      schema: signoffChainStepSchema,
      defaults: (c) => ({ steps: c.current?.steps ?? [{ label: 'Supervisor', scope: 'covering' }] }),
      Component: Chain,
      summary: (v) => {
        const steps = (v.steps as Step[] | undefined) ?? [];
        return steps.length ? steps.map((s, i) => ({ label: `Step ${i + 1}`, value: `${s.label} (${s.scope === 'covering' ? 'officer over the member' : 'department-wide'})` }))
          : [{ label: 'Approval', value: 'None: signing is final' }];
      },
    },
    {
      key: 'deadlines',
      title: 'Deadlines and reminders',
      description: 'When sheets are due and whether members who have not signed are reminded.',
      schema: signoffDeadlineStepSchema,
      defaults: (c) => ({
        deadlineDays: String(c.current?.deadlineDays ?? 3),
        remindersEnabled: c.current?.remindersEnabled ?? true,
        reminderEveryDays: String(c.current?.reminderEveryDays ?? 1),
      }),
      Component: Deadlines,
      summary: (v) => [
        { label: 'Due', value: `${String(v.deadlineDays)} day(s) after the period ends` },
        { label: 'Reminders', value: v.remindersEnabled === true ? `Every ${String(v.reminderEveryDays)} day(s)` : 'Off' },
      ],
    },
    {
      key: 'close',
      title: 'Payroll close',
      description: 'What happens when payroll closes a period while time sheets are outstanding.',
      schema: signoffCloseStepSchema,
      defaults: (c) => ({ closeMode: c.current?.closeMode ?? 'warn', closeRequires: c.current?.closeRequires ?? 'signed' }),
      Component: Close,
      summary: (v) => [{ label: 'Close', value: `${MODE[String(v.closeMode)] ?? ''} until ${v.closeRequires === 'approved' ? 'approved' : 'signed'}` }],
    },
  ],
  review: {
    title: 'Review and save',
    description: 'Saving creates a new version of the policy; earlier versions are kept, and sheets already signed keep the wording and chain they were signed under.',
    submitLabel: 'Save time sign-off',
  },
  commit: (data) => {
    const steps = ((data.chain?.steps as Step[] | undefined) ?? []);
    return saveTimeSignoffPolicy(IDLE, toFormData({
      attestation: data.attestation?.attestation,
      stepLabel: steps.map((s) => s.label),
      stepScope: steps.map((s) => s.scope),
      deadlineDays: data.deadlines?.deadlineDays,
      remindersEnabled: data.deadlines?.remindersEnabled === true,
      reminderEveryDays: data.deadlines?.remindersEnabled === true ? data.deadlines?.reminderEveryDays : '1',
      closeMode: data.close?.closeMode,
      closeRequires: data.close?.closeRequires,
    }));
  },
  Done: ({ result }) => (
    <div className="space-y-3">
      <p role="status">{result.message}</p>
      <p><Link className="underline" href="/admin/time-signoff">Back to time sign-off</Link></p>
    </div>
  ),
};

export function TimeSignoffWizard({ context, saved }: { context: TimeSignoffContext; saved: SavedProgress }) {
  return <Wizard definition={timeSignoffWizard} context={context} saved={saved} exitHref="/admin/time-signoff" />;
}
