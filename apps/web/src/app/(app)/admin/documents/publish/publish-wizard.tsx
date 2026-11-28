'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  DOCUMENT_KIND_LABEL,
  nextDocNumber,
  publishAudienceStepSchema,
  publishMetaStepSchema,
  publishUploadStepSchema,
  publishVersionStepSchema,
  type DocNumbering,
} from '@soma/validators';
import { Button } from '@/components/ui/button';
import {
  Wizard,
  WizardCheckbox,
  WizardSelect,
  WizardText,
  type SavedProgress,
  type StepProps,
  type WizardData,
  type WizardDefinition,
} from '@/components/wizard';
import { publishDocumentFromWizard, uploadDocumentFile } from '../actions';
import { AudienceFields, describeAudienceStep, type AudienceChoices } from '../audience-fields';

type Opt = { value: string; label: string };
type Doc = { id: string; title: string; kind: string; number: string | null; folder: string; requiresAck: boolean; latestLabel: string | null; versions: number };

export type PublishContext = {
  folders: Opt[];
  documents: Doc[];
  usedNumbers: string[];
  numbering: DocNumbering;
  choices: AudienceChoices;
  terms: { station: string; shift: string };
  ackDefaults: Record<string, unknown> & { dueDays: number };
  can: { assign: boolean; backdate: boolean };
  today: string;
};
type P = StepProps<PublishContext>;

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const KINDS: Opt[] = [{ value: 'sog', label: 'SOG' }, { value: 'policy', label: 'Policy' }, { value: 'document', label: 'Document' }];
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** "1.0" → "2.0"; anything else gets ".1" added. */
const nextLabel = (label: string | null) => {
  if (!label) return '1.0';
  const m = /^(\d+)(?:\.\d+)?$/.exec(label);
  return m ? `${Number(m[1]) + 1}.0` : `${label}.1`;
};

// Steps -------------------------------------------------------------------------------------

function Upload(p: P) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const id = `${p.idPrefix}-file`;
  const error = p.errors.attachmentId;
  async function upload() {
    const file = input.current?.files?.[0];
    if (!file) return setMsg({ ok: false, text: 'Choose a file first' });
    setBusy(true);
    const form = new FormData();
    form.append('file', file);
    const r = await uploadDocumentFile(form);
    setBusy(false);
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok && r.attachmentId) {
      p.set('attachmentId', r.attachmentId);
      p.set('fileName', r.fileName ?? file.name);
    }
  }
  return (
    <div className="space-y-4">
      {s(p.values.fileName) && <p role="status">Uploaded: <strong>{s(p.values.fileName)}</strong>. Upload another file to replace it.</p>}
      <div className="space-y-1">
        <label htmlFor={id} className="block text-sm font-medium">File</label>
        <input id={id} ref={input} type="file" className="block w-full text-sm" aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`} />
        <p id={`${id}-hint`} className="text-sm text-muted">PDF, Word or an image, up to 25 MB. Nothing is visible to members until you publish on the last step.</p>
        {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
      </div>
      <Button type="button" variant="secondary" onClick={upload} disabled={busy}>{busy ? 'Uploading…' : 'Upload file'}</Button>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={msg.ok ? '' : 'text-danger'}>{msg.text}</p>}
    </div>
  );
}

function Meta(p: P) {
  const c = p.context;
  const isNew = p.values.mode !== 'existing';
  const series = s(p.values.series);
  const suggest = () => p.set('number', nextDocNumber(c.numbering, series, c.usedNumbers));
  return (
    <div className="space-y-4">
      <WizardSelect step={p} name="mode" label="Is this a new document or a new version?" options={[
        { value: 'new', label: 'A new document' },
        ...(c.documents.length ? [{ value: 'existing', label: 'A new version of an existing document' }] : []),
      ]} />
      {isNew ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <WizardText step={p} name="title" label="Title" required />
          <WizardSelect step={p} name="folderId" label="Folder" options={c.folders} placeholder="— Choose a folder —" required
            hint={c.folders.length ? undefined : 'Add folders in Document library setup first.'} />
          <WizardSelect step={p} name="kind" label="Kind" options={KINDS} />
          {c.numbering.series.length > 0 && (
            <div className="space-y-2">
              <WizardSelect step={p} name="series" label="Series" options={c.numbering.series.map((x) => ({ value: x.code, label: `${x.code} ${x.label}` }))} placeholder="— No series —" />
              <Button type="button" variant="secondary" onClick={suggest} disabled={!series}>Use the next free number</Button>
            </div>
          )}
          <WizardText step={p} name="number" label="Number" hint="For example SOG 3.4. Must be unique." />
          <div className="sm:col-span-2">
            <WizardCheckbox step={p} name="requiresAck" label="Members must acknowledge reading it" />
          </div>
        </div>
      ) : (
        <WizardSelect step={p} name="documentId" label="Document" required placeholder="— Choose —"
          options={c.documents.map((d) => ({ value: d.id, label: `${d.number ? `${d.number} ` : ''}${d.title} (${d.folder}${d.latestLabel ? `, latest ${d.latestLabel}` : ''})` }))} />
      )}
    </div>
  );
}

/**
 * Defaults are worked out when the wizard opens, before the earlier steps are answered. When the
 * answers a step's defaults depend on have changed since, apply the defaults again (once per change).
 */
function useDependentDefaults(p: P, basis: string, defaults: () => Record<string, unknown>) {
  const { set, values } = p;
  useEffect(() => {
    if (values.basedOn === basis) return;
    for (const [k, v] of Object.entries(defaults())) set(k, v);
    set('basedOn', basis);
  });
}

const docOf = (c: PublishContext, d: WizardData) => (d.meta?.mode === 'existing' ? c.documents.find((x) => x.id === d.meta?.documentId) : undefined);

function Version(p: P) {
  const existing = p.data.meta?.mode === 'existing';
  const doc = docOf(p.context, p.data);
  useDependentDefaults(p, `${p.data.meta?.mode}:${doc?.id ?? ''}`, () => ({ label: nextLabel(doc?.latestLabel ?? null), major: false }));
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <WizardText step={p} name="label" label="Version label" required hint="For example 1.0 or 2.1." />
        <WizardText step={p} name="effectiveFrom" type="date" label="Effective from" hint="Blank means today." />
      </div>
      <WizardText step={p} name="changeNote" label="What changed" />
      {existing && <WizardCheckbox step={p} name="major" label="Major revision: everyone who had to read the old version must read this one" hint="Leave unticked for corrections that do not need re-reading." />}
      {p.context.can.backdate && <WizardText step={p} name="backdateReason" label="Reason, if the effective date is in the past" />}
    </div>
  );
}

function Audience(p: P) {
  const c = p.context;
  const assign = p.values.assign === true;
  const doc = docOf(c, p.data);
  const requiresAck = p.data.meta?.mode === 'existing' ? doc?.requiresAck ?? false : p.data.meta?.requiresAck === true;
  useDependentDefaults(p, `${p.data.meta?.mode}:${doc?.id ?? ''}:${requiresAck}`, () => ({ assign: requiresAck }));
  return (
    <div className="space-y-4">
      <WizardCheckbox step={p} name="assign" label="Assign this as required reading" hint="Members are notified and reminded until they acknowledge it." />
      {assign && (
        <>
          <AudienceFields step={p} choices={c.choices} terms={c.terms} label="Who must read it" />
          <div className="grid gap-4 sm:grid-cols-2">
            <WizardText step={p} name="dueOn" type="date" label="Due by" />
            <WizardText step={p} name="statement" label="Statement they agree to" hint="Blank uses the department's statement." />
          </div>
          <WizardCheckbox step={p} name="requireTypedName" label="They must type their full name to acknowledge" />
        </>
      )}
    </div>
  );
}

// Definition --------------------------------------------------------------------------------

export const publishWizard: WizardDefinition<PublishContext> = {
  key: 'publish-document',
  title: 'Publish a document or SOG',
  description: 'Upload the file, describe it, set the version and who must read it. Nothing is published until the last step.',
  steps: [
    {
      key: 'upload',
      title: 'Upload',
      description: 'The file members will open.',
      schema: publishUploadStepSchema,
      defaults: () => ({ attachmentId: '', fileName: '' }),
      Component: Upload,
      summary: (v) => [{ label: 'File', value: s(v.fileName) || '—' }],
    },
    {
      key: 'meta',
      title: 'Folder and details',
      description: 'Where it lives, what it is called and its number.',
      schema: publishMetaStepSchema,
      defaults: () => ({ mode: 'new', documentId: '', folderId: '', kind: 'sog', title: '', series: '', number: '', requiresAck: true }),
      Component: Meta,
      summary: (v, _d, c) => {
        if (v.mode === 'existing') {
          const doc = c.documents.find((d) => d.id === v.documentId);
          return [{ label: 'New version of', value: doc ? `${doc.number ? `${doc.number} ` : ''}${doc.title}` : '—' }];
        }
        return [
          { label: 'Title', value: s(v.title) },
          { label: 'Kind', value: DOCUMENT_KIND_LABEL[(s(v.kind) || 'document') as keyof typeof DOCUMENT_KIND_LABEL] ?? s(v.kind) },
          { label: 'Folder', value: c.folders.find((f) => f.value === v.folderId)?.label ?? '—' },
          { label: 'Number', value: s(v.number) || 'None' },
          { label: 'Acknowledgement', value: v.requiresAck ? 'Members must acknowledge it' : 'Not required' },
        ];
      },
    },
    {
      key: 'version',
      title: 'Version and effective date',
      description: 'The version label, when it takes effect, and what changed.',
      schema: publishVersionStepSchema,
      defaults: (c, d) => {
        const doc = d.meta?.mode === 'existing' ? c.documents.find((x) => x.id === d.meta?.documentId) : undefined;
        return { label: nextLabel(doc?.latestLabel ?? null), effectiveFrom: '', changeNote: '', major: false, backdateReason: '' };
      },
      Component: Version,
      summary: (v) => [
        { label: 'Version', value: s(v.label) },
        { label: 'Effective', value: s(v.effectiveFrom) || 'Today' },
        { label: 'What changed', value: s(v.changeNote) || '—' },
        ...(v.major ? [{ label: 'Revision', value: 'Major: re-reading required' }] : []),
      ],
    },
    {
      key: 'audience',
      title: 'Who must read it',
      description: 'Assign it as required reading by role, rank, shift or station.',
      schema: publishAudienceStepSchema,
      skipIf: (_d, c) => !c.can.assign,
      defaults: (c, d) => {
        const doc = d.meta?.mode === 'existing' ? c.documents.find((x) => x.id === d.meta?.documentId) : undefined;
        const requiresAck = d.meta?.mode === 'existing' ? doc?.requiresAck ?? false : d.meta?.requiresAck === true;
        return { ...c.ackDefaults, assign: requiresAck, dueOn: addDays(c.today, c.ackDefaults.dueDays), statement: '' };
      },
      Component: Audience,
      summary: (v, _d, c) => v.assign ? [
        { label: 'Must read', value: describeAudienceStep(v, c.choices) },
        { label: 'Due', value: s(v.dueOn) || 'In 14 days' },
        { label: 'Typed name', value: v.requireTypedName ? 'Required' : 'Not required' },
      ] : [{ label: 'Required reading', value: 'Not assigned now' }],
    },
  ],
  review: {
    title: 'Review and publish',
    description: 'Publishing makes this version the one in force from its effective date and marks the previous version superseded. Readers are notified if you assigned it.',
    submitLabel: 'Publish',
  },
  commit: (data) => publishDocumentFromWizard({ upload: data.upload, meta: data.meta, version: data.version, audience: data.audience }),
  Done: function Done({ result, restart }) {
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        <div className="flex flex-wrap gap-3">
          {result.href && <Link className="inline-flex min-h-11 items-center underline" href={result.href}>Open the document</Link>}
          <Button type="button" variant="secondary" onClick={restart}>Publish another</Button>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/sogs">Back to SOGs</Link>
        </div>
      </div>
    );
  },
};

export function PublishWizard({ context, saved }: { context: PublishContext; saved: SavedProgress }) {
  return <Wizard definition={publishWizard} context={context} saved={saved} exitHref="/admin/sogs" />;
}
