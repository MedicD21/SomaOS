'use client';
import Link from 'next/link';
import { z } from 'zod';
import {
  formFieldsSchema,
  formPurposeStepSchema,
  formRowsToFields,
  formSignatureStepSchema,
  keyFromLabel,
  type FormFieldType,
  type FormLogic,
  type FormRow,
} from '@soma/validators';
import { FormFields } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Wizard, WizardCheckbox, WizardSelect, WizardText, type SavedProgress, type StepProps, type WizardData, type WizardDefinition } from '@/components/wizard';
import { createFormFromWizard } from '../actions';

export type NewFormContext = { existingKeys: string[] };
type P = StepProps<NewFormContext>;

const TYPES: { value: FormFieldType; label: string }[] = [
  { value: 'text', label: 'Short text' }, { value: 'long_text', label: 'Long text' }, { value: 'number', label: 'Number' },
  { value: 'integer', label: 'Whole number' }, { value: 'boolean', label: 'Yes / No' }, { value: 'date', label: 'Date' },
  { value: 'select', label: 'Choose one' }, { value: 'multi_select', label: 'Choose several' }, { value: 'email', label: 'Email' }, { value: 'phone', label: 'Phone' },
];
const control = 'block w-full min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg';
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const rowsOf = (d: WizardData): FormRow[] => (Array.isArray(d.fields?.rows) ? (d.fields.rows as FormRow[]) : []);
const logicOf = (d: WizardData): FormLogic => ((d.logic?.rules as FormLogic | undefined) ?? {});

function Preview({ data }: { data: WizardData }) {
  const fields = formRowsToFields(rowsOf(data).filter((r) => r.label.trim()), logicOf(data));
  return (
    <section aria-labelledby="pv-title" className="rounded-lg border border-line p-4">
      <h3 id="pv-title" className="mb-2 font-semibold">Live preview</h3>
      <p className="mb-3 text-sm text-muted">This is how members will see it. Nothing typed here is saved.</p>
      {fields.length ? <FormFields key={fields.map((f) => f.key + f.type + JSON.stringify(f.show_if ?? null)).join()} fields={fields} idPrefix="pv" /> : <p>Add a field to see it here.</p>}
    </section>
  );
}

// Steps -------------------------------------------------------------------------------------

function Purpose(p: P) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <WizardText step={p} name="label" label="Form name" required hint="For example Injury report or Equipment issue receipt." />
        <WizardText step={p} name="key" label="Short name for links" required hint="Lowercase letters, digits and underscores. It cannot change later." />
      </div>
      <WizardText step={p} name="description" label="What it is for" hint="One sentence members see above the form." />
      <p className="text-sm text-muted">Everyone who may fill in forms can use it once it is published. Routing to an officer for approval is chosen on the signature step.</p>
    </div>
  );
}

function Fields(p: P) {
  const rows = rowsOf({ fields: p.values });
  const set = (next: FormRow[]) => p.set('rows', next);
  const patch = (i: number, q: Partial<FormRow>) => set(rows.map((r, n) => (n === i ? { ...r, ...q } : r)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    const c = [...rows];
    [c[i], c[j]] = [c[j]!, c[i]!];
    set(c);
  };
  const error = p.errors.rows;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-3">
        {error && <p id={`${p.idPrefix}-rows-error`} className="text-sm text-danger">{error}</p>}
        <ol aria-label="Fields" className="space-y-3">
          {rows.map((r, i) => {
            const id = `${p.idPrefix}-${i}`;
            return (
              <li key={i} className="space-y-3 rounded-md border border-line p-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor={`${id}-label`} className="block text-sm font-medium">Field {i + 1} question</label>
                    <input id={`${id}-label`} className={control} value={r.label} maxLength={200} onChange={(e) => patch(i, { label: e.target.value, key: keyFromLabel(e.target.value) })} />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`${id}-type`} className="block text-sm font-medium">Field {i + 1} answer type</label>
                    <select id={`${id}-type`} className={control} value={r.type} onChange={(e) => patch(i, { type: e.target.value as FormFieldType })}>
                      {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                  </div>
                  {(r.type === 'select' || r.type === 'multi_select') && (
                    <div className="space-y-1 sm:col-span-2">
                      <label htmlFor={`${id}-opts`} className="block text-sm font-medium">Field {i + 1} choices, one per line</label>
                      <textarea id={`${id}-opts`} rows={3} className={control} value={r.options} onChange={(e) => patch(i, { options: e.target.value })} />
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex min-h-11 items-center gap-2">
                    <input type="checkbox" className="h-5 w-5" checked={r.required} onChange={(e) => patch(i, { required: e.target.checked })} /> Field {i + 1} required
                  </label>
                  <Button type="button" variant="secondary" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move field ${i + 1} up`}>Up</Button>
                  <Button type="button" variant="secondary" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move field ${i + 1} down`}>Down</Button>
                  <Button type="button" variant="danger" onClick={() => set(rows.filter((_, n) => n !== i))} aria-label={`Remove field ${i + 1}`}>Remove</Button>
                </div>
              </li>
            );
          })}
        </ol>
        <Button type="button" variant="secondary" disabled={rows.length >= 200}
          onClick={() => set([...rows, { label: '', key: '', type: 'text', required: false, options: '' }])}>Add a field</Button>
      </div>
      <Preview data={{ ...p.data, fields: p.values }} />
    </div>
  );
}

function Logic(p: P) {
  const rows = rowsOf(p.data);
  const rules = (p.values.rules as FormLogic | undefined) ?? {};
  const keyOf = (r: FormRow) => r.key || keyFromLabel(r.label);
  const setRule = (k: string, q: Partial<{ field: string; equals: string }>) => {
    const cur = rules[k] ?? { field: '', equals: '' };
    p.set('rules', { ...rules, [k]: { ...cur, ...q } });
  };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-4">
        {p.errors.rows && <p className="text-sm text-danger">{p.errors.rows}</p>}
        <p className="text-sm text-muted">Show a question only when an earlier answer matches. For yes/no questions, the answer is true or false.</p>
        {rows.slice(1).map((r, n) => {
          const i = n + 1;
          const k = keyOf(r);
          const rule = rules[k] ?? { field: '', equals: '' };
          const id = `${p.idPrefix}-${i}`;
          const earlier = rows.slice(0, i);
          const ctl = earlier.find((x) => keyOf(x) === rule.field);
          return (
            <fieldset key={k + i} className="space-y-2 rounded-md border border-line p-3">
              <legend className="px-1 font-medium">{r.label || `Field ${i + 1}`}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor={`${id}-when`} className="block text-sm font-medium">Show only when</label>
                  <select id={`${id}-when`} className={control} value={rule.field} onChange={(e) => setRule(k, { field: e.target.value })}>
                    <option value="">Always show</option>
                    {earlier.map((x, j) => <option key={j} value={keyOf(x)}>{x.label || `Field ${j + 1}`}</option>)}
                  </select>
                </div>
                {rule.field && (
                  <div className="space-y-1">
                    <label htmlFor={`${id}-eq`} className="block text-sm font-medium">is</label>
                    {ctl?.type === 'boolean' ? (
                      <select id={`${id}-eq`} className={control} value={rule.equals} onChange={(e) => setRule(k, { equals: e.target.value })}>
                        <option value="">— Choose —</option><option value="true">Yes</option><option value="false">No</option>
                      </select>
                    ) : ctl?.type === 'select' ? (
                      <select id={`${id}-eq`} className={control} value={rule.equals} onChange={(e) => setRule(k, { equals: e.target.value })}>
                        <option value="">— Choose —</option>
                        {formRowsToFields([ctl])[0]!.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    ) : (
                      <input id={`${id}-eq`} className={control} value={rule.equals} onChange={(e) => setRule(k, { equals: e.target.value })} />
                    )}
                  </div>
                )}
              </div>
            </fieldset>
          );
        })}
      </div>
      <Preview data={{ ...p.data, logic: p.values }} />
    </div>
  );
}

function Signature(p: P) {
  return (
    <div className="space-y-4">
      <WizardCheckbox step={p} name="requiresSignature" label="The person filling it in must sign it" hint="They draw a signature or type their name. The time and a tamper check are recorded." />
      {p.values.requiresSignature === true && <WizardText step={p} name="signatureStatement" label="Statement the signer agrees to" required />}
      <WizardSelect step={p} name="approval" label="Approval" options={[
        { value: 'none', label: 'None: filed as soon as it is submitted' },
        { value: 'officer', label: "An officer at the submitter's station approves or returns it" },
      ]} />
      <WizardCheckbox step={p} name="publishNow" label="Publish it as soon as it is saved" hint="Untick to keep it as a draft and publish it later from the form builder." />
    </div>
  );
}

// Definition --------------------------------------------------------------------------------

const fieldsSchema = z.object({ rows: z.array(z.any()) }).superRefine((v, ctx) => {
  const r = formFieldsSchema.safeParse(formRowsToFields(v.rows as FormRow[]));
  if (!r.success) ctx.addIssue({ code: 'custom', path: ['rows'], message: r.error.issues[0]!.message });
});

export const newFormWizard: WizardDefinition<NewFormContext> = {
  key: 'new-form',
  title: 'New form',
  description: 'Build a form step by step. The advanced builder stays available for every option.',
  steps: [
    {
      key: 'purpose',
      title: 'Purpose and audience',
      description: 'What the form is called and what it is for.',
      schema: (c) => formPurposeStepSchema.refine((v) => !c.existingKeys.includes(v.key), { path: ['key'], message: 'A form already uses that short name. Edit it in the form builder instead.' }),
      defaults: () => ({ label: '', key: '', description: '' }),
      Component: Purpose,
      summary: (v) => [{ label: 'Name', value: s(v.label) }, { label: 'Short name', value: s(v.key) }, { label: 'Purpose', value: s(v.description) || '—' }],
    },
    {
      key: 'fields',
      title: 'Questions',
      description: 'Add the questions, in order. The preview updates as you type.',
      schema: fieldsSchema,
      defaults: () => ({ rows: [{ label: '', key: '', type: 'text', required: true, options: '' }] }),
      Component: Fields,
      summary: (v) => rowsOf({ fields: v }).map((r, i) => ({ label: `${i + 1}. ${r.label}`, value: `${TYPES.find((t) => t.value === r.type)?.label ?? r.type}${r.required ? ', required' : ''}` })),
    },
    {
      key: 'logic',
      title: 'Conditional questions',
      description: 'Optional: show some questions only after certain answers.',
      schema: (_c, d) => z.object({ rules: z.record(z.string(), z.any()).default({}) }).superRefine((v, ctx) => {
        const r = formFieldsSchema.safeParse(formRowsToFields(rowsOf(d), v.rules as FormLogic));
        if (!r.success) ctx.addIssue({ code: 'custom', path: ['rows'], message: r.error.issues[0]!.message });
      }),
      defaults: () => ({ rules: {} }),
      skipIf: (d) => rowsOf(d).length < 2,
      Component: Logic,
      summary: (v, d) => {
        const fields = formRowsToFields(rowsOf(d), (v.rules as FormLogic | undefined) ?? {});
        const shown = fields.filter((f) => f.show_if);
        return [{ label: 'Conditional questions', value: shown.length ? shown.map((f) => `${f.label} (when ${f.show_if!.field} is ${String(f.show_if!.equals)})`).join('; ') : 'None' }];
      },
    },
    {
      key: 'signature',
      title: 'Signature and approval',
      description: 'Whether it is signed and who approves it.',
      schema: formSignatureStepSchema,
      defaults: () => ({ requiresSignature: false, signatureStatement: '', approval: 'none', publishNow: true }),
      Component: Signature,
      summary: (v) => [
        { label: 'Signature', value: v.requiresSignature ? `Required: "${s(v.signatureStatement)}"` : 'Not required' },
        { label: 'Approval', value: v.approval === 'officer' ? 'Officer at the submitter’s station' : 'None' },
        { label: 'Publish', value: v.publishNow === false ? 'Keep as a draft' : 'Publish now' },
      ],
    },
  ],
  review: {
    title: 'Review and publish',
    description: 'Saving creates version 1 of the form. Later changes are made in the form builder and always create a new version; submissions keep the questions they answered.',
    submitLabel: 'Save form',
  },
  commit: (data) => createFormFromWizard({ purpose: data.purpose, fields: data.fields, logic: data.logic, signature: data.signature }),
  Done: function Done({ result, restart }) {
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        <div className="flex flex-wrap gap-3">
          {result.href && <Link className="inline-flex min-h-11 items-center underline" href={result.href}>Open it in the advanced builder</Link>}
          <Button type="button" variant="secondary" onClick={restart}>Build another form</Button>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/form-definitions">Back to the form builder</Link>
        </div>
      </div>
    );
  },
};

export function NewFormWizard({ context, saved }: { context: NewFormContext; saved: SavedProgress }) {
  return <Wizard definition={newFormWizard} context={context} saved={saved} exitHref="/admin/form-definitions" />;
}
