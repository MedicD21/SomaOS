'use client';
import Link from 'next/link';
import { docAckStepSchema, docNumberingStepSchema, formatDocNumber } from '@soma/validators';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import {
  IDLE,
  Wizard,
  WizardCheckbox,
  WizardSelect,
  WizardText,
  toFormData,
  type SavedProgress,
  type StepProps,
  type WizardDefinition,
} from '@/components/wizard';
import { FolderForm } from '@/app/(app)/documents/forms';
import { saveFolder } from '@/app/(app)/documents/actions';
import { saveDocumentLibraryPolicy } from '../actions';
import { AudienceFields, describeAudienceStep, type AudienceChoices } from '../audience-fields';

type Folder = { id: string; parentId: string | null; name: string; path: string; viewPermission: string | null };

/** Loaded by page.tsx on every render, so the folder list updates after each embedded save. */
export type LibrarySetupContext = {
  folders: Folder[];
  /** Permission codes a folder can be limited to, with plain labels. */
  viewOptions: { value: string; label: string }[];
  choices: AudienceChoices;
  terms: { station: string; shift: string };
  defaults: { numbering: Record<string, unknown>; ack: Record<string, unknown> };
};
type P = StepProps<LibrarySetupContext>;

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const control = 'block w-full min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg';

// Steps -------------------------------------------------------------------------------------

function Folders(p: P) {
  const { folders } = p.context;
  return (
    <div className="space-y-4">
      {folders.length === 0 ? (
        <p className="text-muted">No folders yet. Most departments start with folders such as Policies, SOGs, Forms and HR.</p>
      ) : (
        <ul aria-label="Folders" className="space-y-1">
          {folders.map((f) => <li key={f.id} className="rounded-md border border-line px-3 py-2 text-sm">{f.path}</li>)}
        </ul>
      )}
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a folder</h3>
        <FolderForm folders={folders.map((f) => ({ id: f.id, label: f.path }))} />
      </div>
      <p className="text-sm text-muted">Rename or archive folders later in the <Link className="underline" href="/documents">document library</Link>.</p>
    </div>
  );
}

function Access(p: P) {
  const { folders, viewOptions } = p.context;
  const access = (p.values.access as Record<string, string> | undefined) ?? {};
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">A limited folder hides everything inside it, including its sub-folders, from people without that permission.</p>
      {folders.map((f) => {
        const id = `${p.idPrefix}-${f.id}`;
        return (
          <div key={f.id} className="space-y-1">
            <label htmlFor={id} className="block text-sm font-medium">Who can see {f.path}</label>
            <select id={id} className={control} value={access[f.id] ?? ''} onChange={(e) => p.set('access', { ...access, [f.id]: e.target.value })}>
              <option value="">Everyone who can use the library</option>
              {viewOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        );
      })}
    </div>
  );
}

type Series = { code: string; label: string };

function Numbering(p: P) {
  const series = (Array.isArray(p.values.series) ? p.values.series : []) as Series[];
  const update = (i: number, patch: Partial<Series>) => p.set('series', series.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const sep = (s(p.values.separator) || '.') as '.' | '-';
  const example = formatDocNumber({ prefix: s(p.values.prefix).trim(), separator: sep }, series[0]?.code || '3', '4');
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <WizardText step={p} name="prefix" label="Prefix" hint="Shown before every number, for example SOG or P. Leave blank for none." />
        <WizardSelect step={p} name="separator" label="Between series and number" options={[{ value: '.', label: 'A dot (3.4)' }, { value: '-', label: 'A dash (3-4)' }]} />
      </div>
      <p aria-live="polite">Numbers will look like <strong>{example}</strong>.</p>
      <fieldset className="space-y-3">
        <legend className="font-semibold">Series</legend>
        <p className="text-sm text-muted">Group your SOGs into series (for example 1 Administration, 3 Fire operations). The publish wizard suggests the next free number in a series.</p>
        {series.map((r, i) => {
          const id = `${p.idPrefix}-series-${i}`;
          const err = (f: string) => p.errors[`series.${i}.${f}`];
          return (
            <div key={i} className="grid items-end gap-3 sm:grid-cols-[8rem_1fr_auto]">
              <div className="space-y-1">
                <label htmlFor={`${id}-code`} className="block text-sm font-medium">Series {i + 1} code</label>
                <input id={`${id}-code`} className={control} value={r.code} maxLength={8} onChange={(e) => update(i, { code: e.target.value })}
                  aria-invalid={err('code') ? true : undefined} aria-describedby={err('code') ? `${id}-code-error` : undefined} />
                {err('code') && <p id={`${id}-code-error`} className="text-sm text-danger">{err('code')}</p>}
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-label`} className="block text-sm font-medium">Series {i + 1} name</label>
                <input id={`${id}-label`} className={control} value={r.label} maxLength={80} onChange={(e) => update(i, { label: e.target.value })}
                  aria-invalid={err('label') ? true : undefined} aria-describedby={err('label') ? `${id}-label-error` : undefined} />
                {err('label') && <p id={`${id}-label-error`} className="text-sm text-danger">{err('label')}</p>}
              </div>
              <Button type="button" variant="secondary" onClick={() => p.set('series', series.filter((_, n) => n !== i))}>Remove series {i + 1}</Button>
            </div>
          );
        })}
        <Button type="button" variant="secondary" onClick={() => p.set('series', [...series, { code: '', label: '' }])} disabled={series.length >= 50}>Add a series</Button>
      </fieldset>
    </div>
  );
}

function Ack(p: P) {
  const { choices, terms } = p.context;
  return (
    <div className="space-y-4">
      <AudienceFields step={p} choices={choices} terms={terms} label="Who must read new SOGs" />
      <div className="grid gap-4 sm:grid-cols-3">
        <WizardText step={p} name="dueDays" type="number" label="Days to read it" required hint="From the day it is assigned." />
        <WizardText step={p} name="remindBeforeDays" type="number" label="Remind this many days before it is due" required hint="0 turns this reminder off." />
        <WizardText step={p} name="overdueEveryDays" type="number" label="When overdue, remind every" required hint="Days between reminders." />
      </div>
      <WizardText step={p} name="statement" label="Statement members agree to" required hint="Shown next to the acknowledge button." />
      <WizardCheckbox step={p} name="requireTypedName" label="Members must type their full name to acknowledge" />
      <p className="text-sm text-muted">Members are also reminded on the due date. These are defaults: each SOG can choose its own readers and due date when it is published.</p>
    </div>
  );
}

// Definition --------------------------------------------------------------------------------

export const librarySetupWizard: WizardDefinition<LibrarySetupContext> = {
  key: 'document-library-setup',
  title: 'Document library setup',
  description: 'Set up folders, who sees them, how SOGs are numbered and who must read them. Progress is saved after every step.',
  steps: [
    {
      key: 'folders',
      title: 'Folder structure',
      description: 'The folders your documents live in.',
      help: 'Folders can nest. Each folder you add here is saved right away.',
      form: false,
      Component: Folders,
      summary: (_v, _d, c) => [{ label: 'Folders', value: c.folders.length ? c.folders.map((f) => f.path).join(', ') : 'None yet' }],
    },
    {
      key: 'access',
      title: 'Who can see each folder',
      description: 'Limit sensitive folders, such as HR, to the people who need them.',
      schema: z.object({ access: z.record(z.string(), z.string()).default({}) }),
      defaults: (c) => ({ access: Object.fromEntries(c.folders.map((f) => [f.id, f.viewPermission ?? ''])) }),
      skipIf: (_d, c) => c.folders.length === 0,
      Component: Access,
      save: async (v, _d, c) => {
        const access = (v.access as Record<string, string> | undefined) ?? {};
        for (const f of c.folders) {
          const want = access[f.id] ?? '';
          if (want === (f.viewPermission ?? '')) continue;
          const r = await saveFolder(IDLE, toFormData({ id: f.id, parentId: f.parentId ?? '', name: f.name, viewPermission: want }));
          if (!r.ok) return r;
        }
        return { ok: true, message: null };
      },
      summary: (v, _d, c) => {
        const access = (v.access as Record<string, string> | undefined) ?? {};
        const limited = c.folders.filter((f) => access[f.id]);
        return [{ label: 'Limited folders', value: limited.length ? limited.map((f) => `${f.path} (${c.viewOptions.find((o) => o.value === access[f.id])?.label ?? access[f.id]})`).join('; ') : 'None: everyone with library access sees every folder' }];
      },
    },
    {
      key: 'numbering',
      title: 'SOG numbering',
      description: 'How SOGs and policies are numbered.',
      schema: docNumberingStepSchema,
      defaults: (c) => c.defaults.numbering,
      Component: Numbering,
      summary: (v) => {
        const series = (v.series as Series[] | undefined) ?? [];
        return [
          { label: 'Example number', value: formatDocNumber({ prefix: s(v.prefix).trim(), separator: (s(v.separator) || '.') as '.' | '-' }, series[0]?.code || '3', '4') },
          { label: 'Series', value: series.length ? series.map((x) => `${x.code} ${x.label}`).join(', ') : 'None' },
        ];
      },
    },
    {
      key: 'ack',
      title: 'Acknowledgement rules',
      description: 'Who must read new SOGs, by when, and how they are reminded.',
      schema: docAckStepSchema,
      defaults: (c) => c.defaults.ack,
      Component: Ack,
      summary: (v, _d, c) => [
        { label: 'Must read', value: describeAudienceStep(v, c.choices) },
        { label: 'Due', value: `${s(v.dueDays)} days after it is assigned` },
        { label: 'Reminders', value: `${Number(v.remindBeforeDays) > 0 ? `${s(v.remindBeforeDays)} days before, ` : ''}on the due date, then every ${s(v.overdueEveryDays)} days while overdue` },
        { label: 'Typed name', value: v.requireTypedName ? 'Required' : 'Not required' },
        { label: 'Statement', value: s(v.statement) },
      ],
    },
  ],
  review: {
    title: 'Review and save',
    description: 'Folders and folder access are already saved. Saving now stores the numbering scheme and acknowledgement rules for the department.',
    submitLabel: 'Save library settings',
  },
  commit: (data) => saveDocumentLibraryPolicy({ numbering: data.numbering, ack: data.ack }),
  Done: function Done({ result }) {
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        <div className="flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/documents/publish">Publish a document or SOG</Link>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/documents">Back to the document library overview</Link>
        </div>
      </div>
    );
  },
};

export function LibrarySetupWizard({ context, saved }: { context: LibrarySetupContext; saved: SavedProgress }) {
  return <Wizard definition={librarySetupWizard} context={context} saved={saved} exitHref="/admin/documents" />;
}
