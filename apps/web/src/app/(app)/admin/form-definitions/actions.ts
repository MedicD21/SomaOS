'use server';
import {
  formDefinitionSchema,
  formFieldsSchema,
  formPurposeStepSchema,
  formRowsToFields,
  formSignatureStepSchema,
  type FormLogic,
  type FormRow,
} from '@soma/validators';
import type { WizardCommitResult } from '@/components/wizard/types';
import type { ActionResult } from '@/server/actions';
import { runAdmin, zodFieldErrors } from '@/server/actions';

/** Saves a new draft version of a form (a form is never edited in place). */
export async function saveDefinition(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  let fields: unknown;
  try {
    fields = JSON.parse(String(form.get('fields') ?? '[]'));
  } catch {
    return { ok: false, message: 'The field list could not be read. Reload the page and try again.' };
  }
  const parsed = formDefinitionSchema.safeParse({
    key: form.get('key'),
    label: form.get('label'),
    description: form.get('description') ?? undefined,
    fields,
    requiresSignature: form.get('requiresSignature'),
    signatureStatement: form.get('signatureStatement') ?? undefined,
    approval: form.get('approval'),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const res = zodFieldErrors(parsed.error.issues);
    return issue?.path[0] === 'fields' ? { ...res, message: `${issue.message}` } : res;
  }
  const v = parsed.data;
  return runAdmin('forms.manage', form, async (tx) => {
    const [saved] = await tx<{ id: string }[]>`
      select app.save_form_definition(${v.key}, ${v.label}, ${v.description}, ${tx.json(v.fields as never)}, ${v.requiresSignature}, ${v.signatureStatement}, ${v.approval}) as id`;
    const [row] = await tx<{ version: number }[]>`select version from form_definitions where id = ${saved!.id}`;
    return `Saved draft version ${row!.version} of ${v.label}. Publish it to make it available.`;
  });
}

export async function publishDefinition(id: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  return runAdmin('forms.manage', form, async (tx) => {
    await tx`select app.publish_form_definition(${id})`;
    return 'Published. The previous version is retired; earlier submissions keep the questions they answered.';
  });
}

/**
 * New-form wizard commit, in one transaction through the existing SQL functions: save the definition
 * as a new draft version and, when asked, publish it. Errors are keyed "<step>.<field>".
 */
export async function createFormFromWizard(data: {
  purpose?: Record<string, unknown>;
  fields?: Record<string, unknown>;
  logic?: Record<string, unknown>;
  signature?: Record<string, unknown>;
}): Promise<WizardCommitResult> {
  const purpose = formPurposeStepSchema.safeParse(data.purpose ?? {});
  if (!purpose.success) return { ok: false, message: 'Please fix the highlighted answers.', fieldErrors: { [`purpose.${String(purpose.error.issues[0]?.path[0] ?? 'label')}`]: purpose.error.issues[0]!.message } };
  const sig = formSignatureStepSchema.safeParse(data.signature ?? {});
  if (!sig.success) return { ok: false, message: 'Please fix the highlighted answers.', fieldErrors: { [`signature.${String(sig.error.issues[0]?.path[0] ?? 'approval')}`]: sig.error.issues[0]!.message } };
  const rows = (Array.isArray(data.fields?.rows) ? data.fields.rows : []) as FormRow[];
  const logic = (data.logic?.rules ?? {}) as FormLogic;
  const fields = formFieldsSchema.safeParse(formRowsToFields(rows, logic));
  if (!fields.success) {
    const i = fields.error.issues[0]!;
    const step = i.path[1] === 'show_if' ? 'logic' : 'fields';
    return { ok: false, message: i.message, fieldErrors: { [`${step}.rows`]: i.message } };
  }
  const p = purpose.data;
  const s = sig.data;
  const publish = data.signature?.publishNow !== false;
  const r = await runAdmin('forms.manage', null, async (tx) => {
    const [saved] = await tx<{ id: string }[]>`
      select app.save_form_definition(${p.key}, ${p.label}, ${p.description}, ${tx.json(fields.data as never)}, ${s.requiresSignature},
                                      ${s.requiresSignature ? s.signatureStatement : null}, ${s.approval}) as id`;
    if (publish) await tx`select app.publish_form_definition(${saved!.id})`;
    const [row] = await tx<{ version: number }[]>`select version from form_definitions where id = ${saved!.id}`;
    return publish
      ? `Published ${p.label} (version ${row!.version}). Members can fill it in now.`
      : `Saved ${p.label} as draft version ${row!.version}. Publish it from the form builder when it is ready.`;
  });
  return { ...r, href: `/admin/form-definitions/${p.key}` };
}

export async function retireForm(key: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  return runAdmin('forms.manage', form, async (tx) => {
    await tx`select app.retire_form(${key})`;
    return 'Retired. Members can no longer fill it in; submissions are kept.';
  });
}
