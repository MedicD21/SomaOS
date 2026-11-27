'use server';
import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  audienceFromStep,
  docAckStepSchema,
  docNumberingStepSchema,
  documentPolicySchema,
  publishAudienceStepSchema,
  publishMetaStepSchema,
  publishUploadStepSchema,
  publishVersionStepSchema,
} from '@soma/validators';
import type { WizardCommitResult } from '@/components/wizard/types';
import { friendlyDbError } from '@/server/actions';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { UploadError, uploadAttachment } from '@/server/files';
import { saveModulePolicy } from '@/server/module-policies';

type StepData = Record<string, unknown> | undefined;

/** "<step>.<field>" errors, so the wizard sends the user back to the right step. */
function stepErrors(step: string, issues: { path: PropertyKey[]; message: string }[]): WizardCommitResult {
  const fieldErrors: Record<string, string> = {};
  for (const i of issues) fieldErrors[`${step}.${i.path.join('.')}`] ??= i.message;
  return { ok: false, message: 'Please fix the highlighted answers.', fieldErrors };
}

/**
 * Document library setup: saves the numbering scheme and acknowledgement defaults as the department's
 * documents policy. Folders and folder access are saved as the user goes (existing folder actions).
 */
export async function saveDocumentLibraryPolicy(data: { numbering: StepData; ack: StepData }): Promise<WizardCommitResult> {
  const numbering = docNumberingStepSchema.safeParse(data.numbering ?? {});
  if (!numbering.success) return stepErrors('numbering', numbering.error.issues);
  const ack = docAckStepSchema.safeParse(data.ack ?? {});
  if (!ack.success) return stepErrors('ack', ack.error.issues);
  const policy = documentPolicySchema.parse({
    numbering: numbering.data,
    ack: {
      audience: audienceFromStep(ack.data),
      dueDays: ack.data.dueDays,
      requireTypedName: ack.data.requireTypedName,
      statement: ack.data.statement,
      remindBeforeDays: ack.data.remindBeforeDays,
      overdueEveryDays: ack.data.overdueEveryDays,
    },
  });
  const ctx = await getRequestContext();
  const d = check(ctx, 'documents.manage');
  if (!d.allowed) return { ok: false, message: `Not allowed: ${d.reason}` };
  try {
    await withCtxDb(ctx, (tx) => saveModulePolicy(tx, 'documents', policy));
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Document library settings saved. New SOGs will follow them.', href: '/admin/documents' };
  } catch (e) {
    return { ok: false, message: friendlyDbError(e) };
  }
}

export type UploadResult = { ok: boolean; message: string; attachmentId?: string; fileName?: string };

/** Uploads a document file for the publish wizard (the files module); the version is created on commit. */
export async function uploadDocumentFile(form: FormData): Promise<UploadResult> {
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: 'Choose a file to upload' };
  const ctx = await getRequestContext();
  const d = check(ctx, 'documents.manage');
  if (!d.allowed) return { ok: false, message: `Not allowed: ${d.reason}` };
  try {
    const att = await uploadAttachment(ctx, { entity: 'document_version', entityId: randomUUID(), file });
    return { ok: true, message: `Uploaded ${file.name}`, attachmentId: att.id, fileName: file.name };
  } catch (e) {
    if (e instanceof UploadError) return { ok: false, message: e.message };
    return { ok: false, message: friendlyDbError(e) };
  }
}

/**
 * Publish wizard commit, in ONE transaction through the existing SQL functions: create the document
 * (or pick the existing one), add the uploaded file as a version, publish it, and assign required
 * reading. Anything that fails rolls everything back.
 */
export async function publishDocumentFromWizard(data: { upload: StepData; meta: StepData; version: StepData; audience: StepData }): Promise<WizardCommitResult> {
  const upload = publishUploadStepSchema.safeParse(data.upload ?? {});
  if (!upload.success) return stepErrors('upload', upload.error.issues);
  const meta = publishMetaStepSchema.safeParse(data.meta ?? {});
  if (!meta.success) return stepErrors('meta', meta.error.issues);
  const version = publishVersionStepSchema.safeParse(data.version ?? {});
  if (!version.success) return stepErrors('version', version.error.issues);
  const audience = publishAudienceStepSchema.safeParse(data.audience ?? { assign: false });
  if (!audience.success) return stepErrors('audience', audience.error.issues);

  const ctx = await getRequestContext();
  for (const p of ['documents.manage', 'documents.publish'] as const) {
    const d = check(ctx, p);
    if (!d.allowed) return { ok: false, message: `Not allowed: ${d.reason}` };
  }
  const assign = audience.data.assign;
  if (assign && !check(ctx, 'sog.assign').allowed) return { ok: false, message: 'Not allowed: sog.assign is required to assign reading.' };

  const m = meta.data;
  const v = version.data;
  const a = audience.data;
  try {
    const out = await withCtxDb(ctx, async (tx) => {
      let documentId: string;
      let title: string;
      if (m.mode === 'new') {
        const [row] = await tx<{ id: string }[]>`
          select app.create_document(${m.folderId}::uuid, ${m.kind}, ${m.title}, ${m.number || null}, ${m.requiresAck}) as id`;
        documentId = row!.id;
        title = m.title;
      } else {
        documentId = z.uuid().parse(m.documentId);
        const [row] = await tx<{ title: string }[]>`select title from documents where id = ${documentId}`;
        if (!row) throw new Error('unknown document');
        title = row.title;
      }
      const [ver] = await tx<{ id: string }[]>`
        select app.add_document_version(${documentId}::uuid, ${upload.data.attachmentId}::uuid, ${v.label}, ${v.changeNote}) as id`;
      await tx`select app.publish_document_version(${ver!.id}::uuid, ${v.effectiveFrom}::date, ${v.major}, ${v.backdateReason})`;
      let note = '';
      if (assign) {
        const [open] = await tx<{ id: string }[]>`select id from required_readings where version_id = ${ver!.id} and closed_at is null`;
        if (open) {
          note = ' The previous readers were asked to read it again (major revision).';
        } else {
          await tx`select app.assign_reading(${ver!.id}::uuid, ${tx.json(audienceFromStep(a) as never)}, ${a.dueOn}::date, ${a.statement}, ${a.requireTypedName})`;
          note = ' Required reading was assigned and members were notified.';
        }
      }
      return { documentId, title, note };
    });
    revalidatePath('/', 'layout');
    return { ok: true, message: `Published ${out.title} version ${v.label}.${out.note}`, id: out.documentId, href: `/documents/${out.documentId}` };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/duplicate key/.test(msg) && /number/.test(msg)) {
      return { ok: false, message: 'Another document already uses that number.', fieldErrors: { 'meta.number': 'Another document already uses that number' } };
    }
    return { ok: false, message: friendlyDbError(e) };
  }
}
