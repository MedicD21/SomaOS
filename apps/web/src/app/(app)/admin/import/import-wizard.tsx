'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Wizard, WizardCheckbox, type SavedProgress, type StepProps, type WizardData, type WizardDefinition } from '@/components/wizard';
import {
  commitImport,
  dryRunImport,
  previewImport,
  saveImportTemplate,
  uploadImportFile,
  type DryRunResult,
  type PreviewResult,
} from './actions';

/** Serialisable facts about each target the caller may import, loaded by page.tsx. */
export type ImportTargetOption = {
  key: string;
  label: string;
  description: string;
  matchHelp: string;
  fields: { key: string; label: string; required: boolean; hint: string | null; aliases: string[] }[];
  matchAnyOf: string[];
};
export type ImportContext = {
  targets: ImportTargetOption[];
  templates: { id: string; target: string; name: string; mapping: Record<string, string> }[];
  maxMb: number;
  maxRows: number;
};
type P = StepProps<ImportContext>;
type Mapping = Record<string, string>;

const control = 'block w-full min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg';
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const targetOf = (c: ImportContext, data: WizardData) => c.targets.find((t) => t.key === data.target?.target);
const mappingOf = (data: WizardData): Mapping => (data.mapping?.mapping ?? {}) as Mapping;
const headersOf = (data: WizardData): string[] => (Array.isArray(data.upload?.headers) ? (data.upload!.headers as string[]) : []);
/** Identifies one file + column choice, so a check or dry run is redone after either changes. */
const runKey = (data: WizardData) => `${s(data.upload?.batchId)}|${JSON.stringify(mappingOf(data))}`;
const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Same rule as suggestMapping in @soma/importers, kept here so the client bundle stays small. */
function suggest(t: ImportTargetOption, headers: string[]): Mapping {
  const used = new Set<string>();
  const out: Mapping = {};
  for (const h of headers) {
    const f = t.fields.find((x) => !used.has(x.key) && [x.key, x.label, ...x.aliases].some((a) => norm(a) === norm(h)));
    out[h] = f?.key ?? '';
    if (f) used.add(f.key);
  }
  return out;
}

// 1. Target ------------------------------------------------------------------------------------

function TargetStep(p: P) {
  const id = `${p.idPrefix}-target`;
  const error = p.errors.target;
  return (
    <fieldset className="space-y-2" aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="text-sm font-medium">What are you importing?</legend>
      {p.context.targets.map((t) => (
        <label key={t.key} className="flex min-h-11 items-start gap-3 rounded-md border border-line p-3">
          <input type="radio" name="target" className="mt-1 h-5 w-5" value={t.key} checked={p.values.target === t.key}
            onChange={() => p.set('target', t.key)} aria-invalid={error ? true : undefined} />
          <span>
            <span className="font-medium">{t.label}</span>
            <span className="block text-sm text-muted">{t.description}</span>
          </span>
        </label>
      ))}
      {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
    </fieldset>
  );
}

// 2. Upload ------------------------------------------------------------------------------------

function UploadStep(p: P) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const target = targetOf(p.context, p.data);
  const id = `${p.idPrefix}-file`;
  const error = p.errors.batchId;
  const upload = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    form.set('target', target?.key ?? '');
    setBusy(true);
    const r = await uploadImportFile(form);
    setBusy(false);
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok) {
      p.set('batchId', r.batchId);
      p.set('fileName', r.fileName);
      p.set('headers', r.headers);
      p.set('rowCount', r.rowCount);
      p.set('target', target?.key ?? '');
      p.set('suggested', r.mapping);
    }
  };
  return (
    <div className="space-y-4">
      <p className="text-sm">
        Save the sheet as <strong>CSV</strong> with one heading row. Up to {p.context.maxRows} rows and {p.context.maxMb} MB.
        Columns for {target?.label.toLowerCase() ?? 'this import'}: {target?.fields.map((f) => f.label).join(', ')}.
      </p>
      <form onSubmit={upload} className="space-y-3" aria-label="Upload a CSV file">
        <div className="space-y-1">
          <label htmlFor={id} className="block text-sm font-medium">CSV file</label>
          <input id={id} name="file" type="file" accept=".csv,text/csv" required className={control}
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
          {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
        </div>
        <Button type="submit" variant="secondary" disabled={busy}>{busy ? 'Reading the file…' : 'Upload and read'}</Button>
      </form>
      <div aria-live="polite">
        {msg && <p className={msg.ok ? 'text-sm' : 'text-sm text-danger'}>{msg.text}</p>}
      </div>
      {s(p.values.batchId) && (
        <p className="text-sm text-muted">
          Using <strong>{s(p.values.fileName)}</strong>: {s(p.values.rowCount)} rows, columns {(Array.isArray(p.values.headers) ? (p.values.headers as string[]) : []).join(', ')}.
        </p>
      )}
    </div>
  );
}

// 3. Mapping -----------------------------------------------------------------------------------

function MappingStep(p: P) {
  const target = targetOf(p.context, p.data);
  const headers = headersOf(p.data);
  const mapping = (p.values.mapping ?? {}) as Mapping;
  const templates = p.context.templates.filter((t) => t.target === target?.key);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const setOne = (h: string, f: string) => p.set('mapping', { ...mapping, [h]: f });
  // Defaults are worked out before the file is uploaded, and a new upload brings new headings: suggest
  // whenever the saved choices do not cover the current file's headings.
  const setRef = useRef(p.set);
  setRef.current = p.set;
  const stale = !!target && headers.length > 0 && headers.some((h) => !(h in mapping));
  useEffect(() => {
    if (stale && target) setRef.current('mapping', (p.data.upload?.suggested as Mapping | undefined) ?? suggest(target, headers));
  }, [stale, target, headers, p.data.upload?.suggested]);
  const apply = (id: string) => {
    const t = templates.find((x) => x.id === id);
    p.set('templateId', id);
    if (t) p.set('mapping', Object.fromEntries(headers.map((h) => [h, t.mapping[h] ?? ''])));
  };
  const save = async () => {
    const r = await saveImportTemplate({ batchId: s(p.data.upload?.batchId), name, mapping });
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok && r.id) p.set('templateId', r.id);
  };
  if (!target) return <p>Choose what to import first.</p>;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{target.matchHelp} Blank cells never erase a value already stored.</p>
      {templates.length > 0 && (
        <div className="space-y-1">
          <label htmlFor={`${p.idPrefix}-tpl`} className="block text-sm font-medium">Use a saved template (optional)</label>
          <select id={`${p.idPrefix}-tpl`} className={control} value={s(p.values.templateId)} onChange={(e) => apply(e.target.value)}>
            <option value="">— None —</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
      )}
      {p.errors.mapping && <p id={`${p.idPrefix}-mapping-error`} className="text-sm text-danger" role="alert">{p.errors.mapping}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Which field each column of the file fills</caption>
          <thead><tr><th scope="col" className="py-2 pr-3">Column in the file</th><th scope="col" className="py-2">Field</th></tr></thead>
          <tbody>
            {headers.map((h, i) => (
              <tr key={h} className="border-t border-line">
                <th scope="row" className="py-2 pr-3 font-normal"><label htmlFor={`${p.idPrefix}-col-${i}`}>{h}</label></th>
                <td className="py-2">
                  <select id={`${p.idPrefix}-col-${i}`} className={control} value={mapping[h] ?? ''} onChange={(e) => setOne(h, e.target.value)}
                    aria-describedby={p.errors.mapping ? `${p.idPrefix}-mapping-error` : undefined}>
                    <option value="">— Ignore this column —</option>
                    {target.fields.map((f) => <option key={f.key} value={f.key}>{f.label}{f.required ? ' (required)' : ''}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" onClick={() => p.set('mapping', suggest(target, headers))}>Suggest from headings</Button>
      </div>
      <div className="flex flex-wrap items-end gap-2 border-t border-line pt-3">
        <div className="min-w-56 flex-1 space-y-1">
          <label htmlFor={`${p.idPrefix}-tplname`} className="block text-sm font-medium">Save these choices as a template (optional)</label>
          <input id={`${p.idPrefix}-tplname`} className={control} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Roster export" />
        </div>
        <Button type="button" variant="secondary" onClick={save} disabled={!name.trim()}>Save template</Button>
      </div>
      <div aria-live="polite">{msg && <p className={msg.ok ? 'text-sm' : 'text-sm text-danger'}>{msg.text}</p>}</div>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">What goes in each field</summary>
        <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[12rem_1fr]">
          {target.fields.map((f) => (
            <div key={f.key} className="contents"><dt className="font-medium">{f.label}{f.required ? ' (required)' : ''}</dt><dd className="text-muted">{f.hint ?? '—'}</dd></div>
          ))}
        </dl>
      </details>
    </div>
  );
}

// 4. Check -------------------------------------------------------------------------------------

function useServerRun<T>(key: string, enabled: boolean, run: () => Promise<T>): T | null {
  const [result, setResult] = useState<{ key: string; value: T } | null>(null);
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void runRef.current().then((value) => live && setResult({ key, value }));
    return () => {
      live = false;
    };
  }, [key, enabled]);
  return result && result.key === key ? result.value : null;
}

function CheckStep(p: P) {
  const key = runKey(p.data);
  const r = useServerRun<PreviewResult>(key, true, () => previewImport(s(p.data.upload?.batchId), mappingOf(p.data)));
  const setRef = useRef(p.set);
  setRef.current = p.set;
  useEffect(() => {
    if (r?.ok) {
      setRef.current('checkedFor', key);
      setRef.current('invalid', r.invalid);
    }
  }, [r, key]);
  const target = targetOf(p.context, p.data);
  const label = (f: string) => target?.fields.find((x) => x.key === f)?.label ?? f;
  if (!r) return <p aria-live="polite">Checking every row…</p>;
  if (!r.ok) return <div role="alert" className="text-sm text-danger"><p>{r.message}</p>{r.problems?.map((x) => <p key={x}>{x}</p>)}</div>;
  return (
    <div className="space-y-4">
      <p aria-live="polite">
        <strong>{r.valid}</strong> of {r.total} rows are ready. {r.invalid > 0 ? <><strong>{r.invalid}</strong> have problems and will be skipped unless you fix the file.</> : 'No problems found.'}
      </p>
      {r.problems.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Problems by row and cell</caption>
            <thead><tr><th scope="col" className="py-1 pr-3">Row</th><th scope="col" className="py-1 pr-3">Column</th><th scope="col" className="py-1 pr-3">Value</th><th scope="col" className="py-1">Problem</th></tr></thead>
            <tbody>
              {r.problems.map((x, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-1 pr-3">{x.row}</td>
                  <td className="py-1 pr-3">{x.column || label(x.field) || '—'}</td>
                  <td className="py-1 pr-3 break-all">{x.value || <span className="text-muted">(blank)</span>}</td>
                  <td className="py-1 text-danger">{x.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.problems.length >= 300 && <p className="text-sm text-muted">Showing the first 300 problems.</p>}
        </div>
      )}
      {r.invalid > 0 && <WizardCheckbox step={p} name="skipInvalid" label={`Import the ${r.valid} valid rows and skip the ${r.invalid} with problems`} />}
    </div>
  );
}

// 5. Dry run -----------------------------------------------------------------------------------

const ACTION_LABEL: Record<string, string> = { create: 'Add', update: 'Update', skip: 'Skip', error: 'Cannot import' };

function DryRunStep(p: P) {
  const key = runKey(p.data);
  const r = useServerRun<DryRunResult>(key, true, () => dryRunImport(s(p.data.upload?.batchId), mappingOf(p.data)));
  const setRef = useRef(p.set);
  setRef.current = p.set;
  useEffect(() => {
    if (r?.ok) {
      setRef.current('ranFor', key);
      for (const [k, v] of Object.entries(r.counts)) setRef.current(k, v);
    }
  }, [r, key]);
  if (!r) return <p aria-live="polite">Working out what would change… Nothing is saved yet.</p>;
  if (!r.ok) return <div role="alert" className="text-sm text-danger"><p>{r.message}</p>{r.problems?.map((x) => <p key={x}>{x}</p>)}</div>;
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-live="polite">
        {(['create', 'update', 'skip', 'error'] as const).map((k) => (
          <div key={k} className="rounded-md border border-line p-3">
            <dt className="text-sm text-muted">{ACTION_LABEL[k]}</dt>
            <dd className="text-2xl font-semibold">{r.counts[k]}</dd>
          </div>
        ))}
      </dl>
      {r.rows.length > 0 && (
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Rows that are not simply added</caption>
            <thead><tr><th scope="col" className="py-1 pr-3">Row</th><th scope="col" className="py-1 pr-3">Action</th><th scope="col" className="py-1">Why</th></tr></thead>
            <tbody>
              {r.rows.map((x) => (
                <tr key={x.row} className="border-t border-line"><td className="py-1 pr-3">{x.row}</td><td className="py-1 pr-3">{ACTION_LABEL[x.planned]}</td><td className="py-1">{x.message ?? ''}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Definition -----------------------------------------------------------------------------------

function Done({ result }: { result: { message: string | null; href?: string } }) {
  return (
    <div className="space-y-3">
      <p>{result.message}</p>
      {result.href && (
        <Link href={result.href} className="inline-flex min-h-11 items-center rounded-md bg-brand px-4 py-2 text-sm font-semibold text-on-brand hover:opacity-90">
          Follow the import and download the report
        </Link>
      )}
    </div>
  );
}

export const importWizard: WizardDefinition<ImportContext> = {
  key: 'csv-import',
  title: 'Import from a spreadsheet',
  description: 'Bring records in from a CSV file. Nothing is saved until the last step, and an import can be undone.',
  steps: [
    {
      key: 'target',
      title: 'What to import',
      description: 'Choose the kind of record the file holds.',
      schema: (c) => z.object({ target: z.string().refine((v) => c.targets.some((t) => t.key === v), 'Choose what to import') }),
      defaults: (c) => ({ target: c.targets.length === 1 ? c.targets[0]!.key : '' }),
      Component: TargetStep,
      summary: (v, _d, c) => [{ label: 'Importing', value: c.targets.find((t) => t.key === v.target)?.label ?? '—' }],
    },
    {
      key: 'upload',
      title: 'Upload the file',
      description: 'The file is read on the server and kept as a draft until you start the import.',
      help: 'Export from your current system as CSV (comma-separated) with a heading row. Excel: File → Save As → CSV UTF-8. Google Sheets: File → Download → CSV. Formulas are not run; cells are imported as text.',
      form: false,
      schema: (_c, data) =>
        z.object({ batchId: z.string().min(1, 'Upload a file first'), target: z.string() })
          .refine((v) => !v.batchId || v.target === data.target?.target, { path: ['batchId'], message: 'You chose a different kind of record. Upload the file again.' }),
      defaults: () => ({ batchId: '', target: '' }),
      Component: UploadStep,
      summary: (v) => [{ label: 'File', value: `${s(v.fileName)} (${s(v.rowCount)} rows)` }],
    },
    {
      key: 'mapping',
      title: 'Match the columns',
      description: 'Tell us which field each column fills. Suggestions come from the headings.',
      schema: (c, data) => {
        const t = targetOf(c, data);
        const headers = headersOf(data);
        return z.object({ mapping: z.record(z.string(), z.string()) }).superRefine((v, ctx) => {
          if (!t) return;
          const counts = new Map<string, number>();
          for (const [h, f] of Object.entries(v.mapping)) if (f && headers.includes(h)) counts.set(f, (counts.get(f) ?? 0) + 1);
          const problems: string[] = [];
          for (const [f, n] of counts) if (n > 1) problems.push(`${t.fields.find((x) => x.key === f)?.label ?? f} is chosen for ${n} columns.`);
          for (const f of t.fields) if (f.required && !counts.has(f.key)) problems.push(`Choose the column that holds ${f.label}.`);
          if (t.matchAnyOf.length && !t.matchAnyOf.some((k) => counts.has(k))) {
            problems.push(`Choose a column for ${t.matchAnyOf.map((k) => t.fields.find((x) => x.key === k)?.label ?? k).join(' or ')}.`);
          }
          if (problems.length) ctx.addIssue({ code: 'custom', path: ['mapping'], message: problems.join(' ') });
        });
      },
      defaults: (c, data) => {
        const t = targetOf(c, data);
        const suggested = (data.upload?.suggested ?? (t ? suggest(t, headersOf(data)) : {})) as Mapping;
        return { mapping: suggested, templateId: '' };
      },
      Component: MappingStep,
      summary: (v, data, c) => {
        const t = targetOf(c, data);
        return Object.entries((v.mapping ?? {}) as Mapping).filter(([, f]) => f).map(([h, f]) => ({ label: h, value: t?.fields.find((x) => x.key === f)?.label ?? f }));
      },
    },
    {
      key: 'check',
      title: 'Check every row',
      description: 'Each row is checked with the same rules as the forms in SomaOS.',
      schema: (_c, data) =>
        z.object({ checkedFor: z.string(), invalid: z.coerce.number().default(0), skipInvalid: z.boolean().optional() }).superRefine((v, ctx) => {
          if (v.checkedFor !== runKey(data)) ctx.addIssue({ code: 'custom', path: ['checkedFor'], message: 'Wait for the check to finish.' });
          else if (v.invalid > 0 && !v.skipInvalid) ctx.addIssue({ code: 'custom', path: ['skipInvalid'], message: 'Tick the box to skip the rows with problems, or fix the file and upload it again.' });
        }),
      defaults: () => ({ checkedFor: '', invalid: 0, skipInvalid: false }),
      Component: CheckStep,
      summary: (v) => [{ label: 'Rows with problems', value: `${s(v.invalid) || '0'}${Number(v.invalid) > 0 ? ' (skipped)' : ''}` }],
    },
    {
      key: 'dryrun',
      title: 'Dry run',
      description: 'What the import would do right now. Nothing has been saved.',
      schema: (_c, data) => z.object({ ranFor: z.string() }).refine((v) => v.ranFor === runKey(data), { path: ['ranFor'], message: 'Wait for the dry run to finish.' }),
      defaults: () => ({ ranFor: '' }),
      Component: DryRunStep,
      summary: (v) => [
        { label: 'Add', value: s(v.create) || '0' },
        { label: 'Update', value: s(v.update) || '0' },
        { label: 'Skip (no changes)', value: s(v.skip) || '0' },
        { label: 'Cannot import', value: s(v.error) || '0' },
      ],
    },
  ],
  review: {
    title: 'Start the import',
    description: 'The import runs in the background, as you, with your permissions. Every change is in the audit log, you get a per-row report, and you can undo it.',
    submitLabel: 'Start the import',
  },
  commit: (data) => commitImport({ batchId: s(data.upload?.batchId), mapping: mappingOf(data), templateId: s(data.mapping?.templateId) }),
  Done,
};

export function ImportWizard({ context, saved, persist }: { context: ImportContext; saved: SavedProgress; persist: boolean }) {
  return <Wizard definition={importWizard} context={context} saved={saved} persist={persist} exitHref="/admin/import" />;
}
