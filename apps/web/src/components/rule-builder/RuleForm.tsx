'use client';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';
import { getAt, removeAt, setAt, type Doc } from './path';
import { SECTIONS, type FieldSpec, type RuleKindKey, type SectionSpec } from './specs';

export type Suggestions = { payCodes: string[]; banks: string[] };

type Props = {
  kind: RuleKindKey;
  doc: Doc;
  onChange: (next: Doc) => void;
  /** Field errors by dotted path (from the schema, live, plus any the server returned). */
  errors: Record<string, string>;
  suggestions: Suggestions;
};

const idOf = (prefix: string, path: string): string => `${prefix}-${path.replace(/[^a-zA-Z0-9]+/g, '-')}`;

function applyText(doc: Doc, spec: FieldSpec, raw: string): Doc {
  if (spec.set) return spec.set(doc, raw);
  if (raw === '') return spec.blank === 'remove' ? removeAt(doc, spec.path) : setAt(doc, spec.path, spec.blank === 'null' ? null : '');
  if (spec.input === 'number') {
    const n = Number(raw);
    return setAt(doc, spec.path, Number.isFinite(n) ? n : raw);
  }
  return setAt(doc, spec.path, raw);
}

function FieldView({ spec, doc, onChange, error, prefix }: { spec: FieldSpec; doc: Doc; onChange: (d: Doc) => void; error: string | undefined; prefix: string }) {
  const id = idOf(prefix, spec.path);
  const value = getAt(doc, spec.path);
  const describedBy = `${id}-hint${error ? ` ${id}-error` : ''}`;
  const listId = spec.suggest ? `${prefix}-list-${spec.suggest}` : undefined;
  const text = value === null || value === undefined ? '' : String(value);
  const help = (
    <>
      <p id={`${id}-hint`} className="text-sm text-muted">
        {spec.help}
        {spec.advice && <span className="block">{spec.advice}</span>}
      </p>
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-danger">{error}</p>}
    </>
  );

  if (spec.input === 'toggle') {
    // An optional toggle that is absent behaves as "on" for countsTowardFlsa; show that honestly.
    const checked = spec.path.endsWith('countsTowardFlsa') ? value !== false : value === true;
    return (
      <div className="space-y-1">
        <label htmlFor={id} className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input
            id={id}
            type="checkbox"
            checked={checked}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            onChange={(e) => onChange(spec.blank === 'remove' && e.target.checked ? removeAt(doc, spec.path) : setAt(doc, spec.path, e.target.checked))}
          />
          {spec.label}
        </label>
        {help}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {spec.label}
        {spec.unit && <span className="font-normal text-muted"> ({spec.unit})</span>}
      </label>
      {spec.input === 'select' ? (
        <Select id={id} value={text} aria-describedby={describedBy} aria-invalid={error ? true : undefined} onChange={(e) => onChange(applyText(doc, spec, e.target.value))}>
          {spec.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      ) : (
        <Input
          id={id}
          type={spec.input === 'number' ? 'number' : spec.input === 'date' ? 'date' : 'text'}
          inputMode={spec.input === 'number' ? 'decimal' : undefined}
          value={text}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          list={listId}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange(applyText(doc, spec, e.target.value))}
        />
      )}
      {help}
    </div>
  );
}

const EARN_DEFAULTS: Record<string, Record<string, unknown>> = {
  per_period: { method: 'per_period', hours: 0 },
  per_hours_worked: { method: 'per_hours_worked', perHours: 40, earnHours: 1 },
  annual_front_load: { method: 'annual_front_load', hours: 0 },
  manual: { method: 'manual' },
};

function NumberCell({ id, label, value, onSet, error, step = 1, min = 0 }: { id: string; label: string; value: unknown; onSet: (v: number | string) => void; error?: string | undefined; step?: number; min?: number }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      <Input id={id} type="number" inputMode="decimal" value={typeof value === 'number' || typeof value === 'string' ? value : ''} min={min} step={step} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => { const n = Number(e.target.value); onSet(e.target.value !== '' && Number.isFinite(n) ? n : e.target.value); }} />
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}

/** When a yearly front-load is credited: a month and day, or each hire anniversary. */
function FrontLoadDate({ id, value, error, onSet }: { id: string; value: unknown; error?: string | undefined; onSet: (v: string) => void }) {
  const current = typeof value === 'string' ? value : '01-01';
  const anniversary = current === 'anniversary';
  return (
    <div className="space-y-1">
      <label htmlFor={`${id}-kind`} className="block text-sm font-medium">Credited on</label>
      <Select id={`${id}-kind`} value={anniversary ? 'anniversary' : 'date'} onChange={(e) => onSet(e.target.value === 'anniversary' ? 'anniversary' : '01-01')}>
        <option value="date">A fixed date each year</option>
        <option value="anniversary">Each hire anniversary</option>
      </Select>
      {!anniversary && (
        <>
          <label htmlFor={id} className="block text-sm font-medium">Month and day (MM-DD)</label>
          <Input id={id} value={current} placeholder="01-01" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} onChange={(e) => onSet(e.target.value)} />
        </>
      )}
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}

function GrantsEditor({ doc, onChange, errors, prefix }: { doc: Doc; onChange: (d: Doc) => void; errors: Record<string, string>; prefix: string }) {
  const grants = (Array.isArray(doc.anniversaryGrants) ? doc.anniversaryGrants : []) as { years?: unknown; hours?: unknown }[];
  const write = (next: unknown[]) => onChange(next.length ? setAt(doc, 'anniversaryGrants', next) : removeAt(doc, 'anniversaryGrants'));
  return (
    <div className="space-y-3">
      {grants.length === 0 && <p className="text-sm text-muted">No anniversary grants.</p>}
      {errors.anniversaryGrants && <p role="alert" className="text-sm text-danger">{errors.anniversaryGrants}</p>}
      <ul aria-label="Anniversary grants" className="space-y-3">
        {grants.map((g, i) => (
          <li key={i} className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-2">
            <NumberCell id={idOf(prefix, `anniversaryGrants.${i}.years`)} label="On completing this many years" value={g.years} min={1} error={errors[`anniversaryGrants.${i}.years`]}
              onSet={(v) => onChange(setAt(doc, `anniversaryGrants.${i}.years`, v))} />
            <NumberCell id={idOf(prefix, `anniversaryGrants.${i}.hours`)} label="Hours granted once" value={g.hours} step={0.5} error={errors[`anniversaryGrants.${i}.hours`]}
              onSet={(v) => onChange(setAt(doc, `anniversaryGrants.${i}.hours`, v))} />
            <Button type="button" variant="secondary" onClick={() => write(grants.filter((_, n) => n !== i))}>Remove grant {i + 1}</Button>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          const last = grants[grants.length - 1];
          write([...grants, { years: typeof last?.years === 'number' ? last.years + 1 : 1, hours: 0 }]);
        }}
      >
        Add an anniversary grant
      </Button>
    </div>
  );
}

function TiersEditor({ doc, onChange, errors, prefix }: { doc: Doc; onChange: (d: Doc) => void; errors: Record<string, string>; prefix: string }) {
  const tiers = (Array.isArray(doc.tiers) ? doc.tiers : []) as { fromYears?: unknown; earn?: { method?: string } }[];
  return (
    <div className="space-y-3">
      {errors.tiers && <p role="alert" className="text-sm text-danger">{errors.tiers}</p>}
      <ul aria-label="Tiers" className="space-y-3">
        {tiers.map((t, i) => {
          const base = `tiers.${i}`;
          const method = t.earn?.method ?? 'per_period';
          return (
            <li key={i} className="space-y-3 rounded-lg border border-line p-3">
              <p className="text-sm font-semibold">Tier {i + 1}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <NumberCell id={idOf(prefix, `${base}.fromYears`)} label="From (years of service)" value={t.fromYears} error={errors[`${base}.fromYears`]} onSet={(v) => onChange(setAt(doc, `${base}.fromYears`, v))} />
                <div className="space-y-1">
                  <label htmlFor={idOf(prefix, `${base}.method`)} className="block text-sm font-medium">How leave is earned</label>
                  <Select id={idOf(prefix, `${base}.method`)} value={method} onChange={(e) => onChange(setAt(doc, `${base}.earn`, EARN_DEFAULTS[e.target.value] ?? EARN_DEFAULTS.per_period))}>
                    <option value="per_period">A set number of hours each period</option>
                    <option value="per_hours_worked">Hours earned per hours worked</option>
                    <option value="annual_front_load">A yearly amount credited up front</option>
                    <option value="manual">Not automatic (adjusted by hand)</option>
                  </Select>
                </div>
                {(method === 'per_period' || method === 'annual_front_load') && (
                  <NumberCell id={idOf(prefix, `${base}.earn.hours`)} label={method === 'per_period' ? 'Hours earned each period' : 'Hours credited each year'} value={(t.earn as { hours?: unknown } | undefined)?.hours} step={0.5} error={errors[`${base}.earn.hours`]} onSet={(v) => onChange(setAt(doc, `${base}.earn.hours`, v))} />
                )}
                {method === 'annual_front_load' && (
                  <FrontLoadDate id={idOf(prefix, `${base}.earn.on`)} value={(t.earn as { on?: unknown } | undefined)?.on} error={errors[`${base}.earn.on`]}
                    onSet={(v) => onChange(v === '01-01' ? removeAt(doc, `${base}.earn.on`) : setAt(doc, `${base}.earn.on`, v))} />
                )}
                {method === 'per_hours_worked' && (
                  <>
                    <NumberCell id={idOf(prefix, `${base}.earn.earnHours`)} label="Hours earned" value={(t.earn as { earnHours?: unknown } | undefined)?.earnHours} step={0.25} error={errors[`${base}.earn.earnHours`]} onSet={(v) => onChange(setAt(doc, `${base}.earn.earnHours`, v))} />
                    <NumberCell id={idOf(prefix, `${base}.earn.perHours`)} label="For every this many hours" value={(t.earn as { perHours?: unknown } | undefined)?.perHours} step={1} min={1} error={errors[`${base}.earn.perHours`]} onSet={(v) => onChange(setAt(doc, `${base}.earn.perHours`, v))} />
                    <div className="space-y-1">
                      <label htmlFor={idOf(prefix, `${base}.earn.basis`)} className="block text-sm font-medium">Hours that count</label>
                      <Select id={idOf(prefix, `${base}.earn.basis`)} value={(t.earn as { basis?: string } | undefined)?.basis ?? 'worked'}
                        onChange={(e) => onChange(e.target.value === 'worked' ? removeAt(doc, `${base}.earn.basis`) : setAt(doc, `${base}.earn.basis`, e.target.value))}>
                        <option value="worked">Hours worked</option>
                        <option value="paid_status">Hours in paid status (worked plus paid leave)</option>
                      </Select>
                    </div>
                  </>
                )}
              </div>
              <Button type="button" variant="secondary" disabled={tiers.length <= 1} onClick={() => onChange(removeAt(doc, base))}>Remove tier {i + 1}</Button>
            </li>
          );
        })}
      </ul>
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          const last = tiers[tiers.length - 1];
          const from = typeof last?.fromYears === 'number' ? last.fromYears + 1 : 0;
          onChange(setAt(doc, 'tiers', [...tiers, { fromYears: from, earn: { method: 'per_period', hours: 0 } }]));
        }}
      >
        Add a tier
      </Button>
    </div>
  );
}

function FractionsEditor({ doc, onChange, errors, prefix }: { doc: Doc; onChange: (d: Doc) => void; errors: Record<string, string>; prefix: string }) {
  const map = (typeof doc.fractionByEmploymentType === 'object' && doc.fractionByEmploymentType !== null ? doc.fractionByEmploymentType : {}) as Record<string, unknown>;
  const entries = Object.entries(map);
  const write = (next: [string, unknown][]) => onChange(setAt(doc, 'fractionByEmploymentType', Object.fromEntries(next)));
  return (
    <div className="space-y-3">
      {entries.length === 0 && <p className="text-sm text-muted">Everyone earns the full amount.</p>}
      <ul aria-label="Part-time fractions" className="space-y-3">
        {entries.map(([type, f], i) => (
          <li key={i} className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor={idOf(prefix, `fraction-${i}-type`)} className="block text-sm font-medium">Employment type</label>
              <Input id={idOf(prefix, `fraction-${i}-type`)} value={type} onChange={(e) => write(entries.map(([k, v], n) => (n === i ? [e.target.value, v] : [k, v])))} />
            </div>
            <NumberCell
              id={idOf(prefix, `fraction-${i}-pct`)}
              label="Earns this percent of the normal amount"
              value={typeof f === 'number' ? Math.round(f * 10000) / 100 : f}
              min={1}
              error={errors[`fractionByEmploymentType.${type}`]}
              onSet={(v) => write(entries.map(([k, old], n) => (n === i ? [k, typeof v === 'number' ? v / 100 : v] : [k, old])))}
            />
            <Button type="button" variant="secondary" onClick={() => write(entries.filter((_, n) => n !== i))}>Remove {type || 'row'}</Button>
          </li>
        ))}
      </ul>
      <Button type="button" variant="secondary" onClick={() => write([...entries, [entries.some(([k]) => k === 'career_part_time') ? `type_${entries.length + 1}` : 'career_part_time', 0.5]])}>
        Add a part-time fraction
      </Button>
    </div>
  );
}

type Column = { key: string; label: string; kind: 'text' | 'number' | 'toggle' | 'list'; hint?: string; step?: number; optional?: boolean };

const ADDER_COLUMNS: Column[] = [
  { key: 'label', label: 'Name', kind: 'text' },
  { key: 'key', label: 'Key', kind: 'text', hint: 'Lowercase letters, digits and _.' },
  { key: 'code', label: 'Pay code', kind: 'text' },
  { key: 'amountPerHour', label: 'Dollars per hour', kind: 'number', step: 0.01 },
  { key: 'workTypes', label: 'Only on these shift types', kind: 'list', optional: true, hint: 'Comma separated (regular, acting, training...). Empty: every type.' },
  { key: 'minConsecutiveHours', label: 'After this many hours in a row', kind: 'number', step: 0.5, optional: true, hint: 'Empty: from the first hour.' },
  { key: 'ranks', label: 'Only these ranks', kind: 'list', optional: true, hint: 'Rank keys, comma separated. Empty: any rank.' },
  { key: 'roles', label: 'Only these roles', kind: 'list', optional: true, hint: 'Role keys, comma separated. Empty: any role.' },
  { key: 'includeInOvertimeRate', label: 'Part of the overtime rate', kind: 'toggle' },
];
const BLANK_ADDER = { key: 'addon', label: 'New add-on', code: '', amountPerHour: 1, includeInOvertimeRate: false };

const SUPPLEMENT_COLUMNS: Column[] = [
  { key: 'label', label: 'Name', kind: 'text' },
  { key: 'key', label: 'Key', kind: 'text', hint: 'Lowercase letters, digits and _.' },
  { key: 'code', label: 'Pay code', kind: 'text' },
  { key: 'credentialType', label: 'Credential type key', kind: 'text' },
  { key: 'amountPerYear', label: 'Dollars a year', kind: 'number', step: 0.01 },
  { key: 'installments', label: 'Installments a year', kind: 'number', step: 1, hint: 'For example 26 for every two weeks.' },
];
const BLANK_SUPPLEMENT = { key: 'supplement', label: 'New supplement', code: '', credentialType: '', amountPerYear: 0, installments: 26 };

/** Rows of objects (add-ons, supplements): one card per row, one input per column. */
function RowsEditor({ list, columns, blank, noun, doc, onChange, errors, prefix }: { list: string; columns: Column[]; blank: Record<string, unknown>; noun: string; doc: Doc; onChange: (d: Doc) => void; errors: Record<string, string>; prefix: string }) {
  const rows = (Array.isArray(doc[list]) ? doc[list] : []) as Record<string, unknown>[];
  const write = (next: Record<string, unknown>[]) => onChange(next.length ? setAt(doc, list, next) : removeAt(doc, list));
  const setCell = (i: number, c: Column, raw: string | boolean) => {
    const row = { ...rows[i] };
    if (c.kind === 'toggle') row[c.key] = raw === true;
    else if (raw === '' && c.optional) delete row[c.key];
    else if (c.kind === 'number') { const n = Number(raw); row[c.key] = raw !== '' && Number.isFinite(n) ? n : raw; }
    else if (c.kind === 'list') row[c.key] = String(raw).split(',').map((x) => x.trim()).filter(Boolean);
    else row[c.key] = raw;
    write(rows.map((r, n) => (n === i ? row : r)));
  };
  return (
    <div className="space-y-3">
      {rows.length === 0 && <p className="text-sm text-muted">None yet.</p>}
      <ul aria-label={list} className="space-y-3">
        {rows.map((row, i) => (
          <li key={i} className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-2">
            {columns.map((c) => {
              const id = idOf(prefix, `${list}-${i}-${c.key}`);
              const error = errors[`${list}.${i}.${c.key}`];
              const v = row[c.key];
              if (c.kind === 'toggle') {
                return (
                  <label key={c.key} htmlFor={id} className="flex min-h-11 items-center gap-2 text-sm font-medium">
                    <input id={id} type="checkbox" checked={v === true} onChange={(e) => setCell(i, c, e.target.checked)} />
                    {c.label}
                  </label>
                );
              }
              const text = Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v);
              return (
                <div key={c.key} className="space-y-1">
                  <label htmlFor={id} className="block text-sm font-medium">{c.label}</label>
                  <Input id={id} type={c.kind === 'number' ? 'number' : 'text'} inputMode={c.kind === 'number' ? 'decimal' : undefined} step={c.step} value={text}
                    aria-invalid={error ? true : undefined} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
                    onChange={(e) => setCell(i, c, e.target.value)} />
                  <p id={`${id}-hint`} className="text-sm text-muted">{c.hint ?? ''}</p>
                  {error && <p id={`${id}-error`} role="alert" className="text-sm text-danger">{error}</p>}
                </div>
              );
            })}
            <Button type="button" variant="secondary" onClick={() => write(rows.filter((_, n) => n !== i))}>Remove {String(row.label ?? noun)}</Button>
          </li>
        ))}
      </ul>
      <Button type="button" variant="secondary" onClick={() => write([...rows, { ...blank, key: `${String(blank.key)}_${rows.length + 1}` }])}>Add a {noun}</Button>
    </div>
  );
}

const LEAVE_MODE_OPTIONS = [
  { value: 'none', label: 'Does not count toward overtime' },
  { value: 'all', label: 'Counts like time worked' },
  { value: 'scheduled_only', label: 'Counts only toward scheduled overtime' },
];

/** Per leave type key: mode and overtime-portion code. */
function LeaveOvertimeEditor({ doc, onChange, errors, prefix }: { doc: Doc; onChange: (d: Doc) => void; errors: Record<string, string>; prefix: string }) {
  const map = (typeof doc.leaveOvertime === 'object' && doc.leaveOvertime !== null ? doc.leaveOvertime : {}) as Record<string, Record<string, unknown>>;
  const entries = Object.entries(map);
  const write = (next: [string, Record<string, unknown>][]) => onChange(next.length ? setAt(doc, 'leaveOvertime', Object.fromEntries(next)) : removeAt(doc, 'leaveOvertime'));
  return (
    <div className="space-y-3">
      {entries.length === 0 && <p className="text-sm text-muted">Every leave type follows its own “counts as time worked” setting.</p>}
      <ul aria-label="Leave and overtime" className="space-y-3">
        {entries.map(([key, rule], i) => {
          const base = idOf(prefix, `lot-${i}`);
          const set = (k: string, v: unknown) => write(entries.map(([kk, r], n) => (n === i ? [kk, v === '' || v === null ? Object.fromEntries(Object.entries(r).filter(([x]) => x !== k)) : { ...r, [k]: v }] : [kk, r])));
          return (
            <li key={i} className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor={`${base}-key`} className="block text-sm font-medium">Leave type key</label>
                <Input id={`${base}-key`} value={key} onChange={(e) => write(entries.map(([k, r], n) => (n === i ? [e.target.value, r] : [k, r])))} />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${base}-mode`} className="block text-sm font-medium">Toward overtime</label>
                <Select id={`${base}-mode`} value={String(rule.mode ?? 'none')} aria-invalid={errors[`leaveOvertime.${key}.mode`] ? true : undefined} onChange={(e) => set('mode', e.target.value)}>
                  {LEAVE_MODE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
                {errors[`leaveOvertime.${key}.mode`] && <p role="alert" className="text-sm text-danger">{errors[`leaveOvertime.${key}.mode`]}</p>}
              </div>
              <div className="space-y-1">
                <label htmlFor={`${base}-code`} className="block text-sm font-medium">Pay code for hours above the threshold</label>
                <Input id={`${base}-code`} value={String(rule.overtimePortionCode ?? '')} aria-describedby={`${base}-code-hint`} onChange={(e) => set('overtimePortionCode', e.target.value)} />
                <p id={`${base}-code-hint`} className="text-sm text-muted">Empty: the whole leave is paid straight.</p>
              </div>
              <Button type="button" variant="secondary" onClick={() => write(entries.filter((_, n) => n !== i))}>Remove {key || 'row'}</Button>
            </li>
          );
        })}
      </ul>
      <Button type="button" variant="secondary" onClick={() => write([...entries, [`leave_${entries.length + 1}`, { mode: 'scheduled_only' }]])}>Add a leave type</Button>
    </div>
  );
}

function SectionView({ section, ...p }: { section: SectionSpec } & Omit<Props, 'kind'> & { prefix: string }) {
  const visible = section.fields.filter((f) => {
    if (!f.when) return true;
    const v = getAt(p.doc, f.when.path);
    return f.when.present ? v !== null && v !== undefined : v === f.when.equals;
  });
  const heading = `${p.prefix}-sec-${section.id}`;
  return (
    <section aria-labelledby={heading} className="space-y-3 rounded-lg border border-line p-4">
      <h4 id={heading} className="text-base font-semibold">{section.title}</h4>
      {section.intro && <p className="text-sm text-muted">{section.intro}</p>}
      {section.custom === 'tiers' && <TiersEditor doc={p.doc} onChange={p.onChange} errors={p.errors} prefix={p.prefix} />}
      {section.custom === 'fractions' && <FractionsEditor doc={p.doc} onChange={p.onChange} errors={p.errors} prefix={p.prefix} />}
      {section.custom === 'grants' && <GrantsEditor doc={p.doc} onChange={p.onChange} errors={p.errors} prefix={p.prefix} />}
      {section.custom === 'leaveOvertime' && <LeaveOvertimeEditor doc={p.doc} onChange={p.onChange} errors={p.errors} prefix={p.prefix} />}
      {section.custom === 'adders' && <RowsEditor list="adders" columns={ADDER_COLUMNS} blank={BLANK_ADDER} noun="add-on" doc={p.doc} onChange={p.onChange} errors={p.errors} prefix={p.prefix} />}
      {section.custom === 'supplements' && <RowsEditor list="supplements" columns={SUPPLEMENT_COLUMNS} blank={BLANK_SUPPLEMENT} noun="supplement" doc={p.doc} onChange={p.onChange} errors={p.errors} prefix={p.prefix} />}
      {visible.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          {visible.map((f) => (
            <FieldView key={f.path} spec={f} doc={p.doc} onChange={p.onChange} error={p.errors[f.path]} prefix={p.prefix} />
          ))}
        </div>
      )}
    </section>
  );
}

/** Guided form for one rule document. Edits the same JSON the Advanced view shows. */
export function RuleForm({ kind, doc, onChange, errors, suggestions }: Props) {
  const prefix = useId().replace(/:/g, '');
  return (
    <div className="space-y-4">
      {SECTIONS[kind].map((s) => <SectionView key={s.id} section={s} doc={doc} onChange={onChange} errors={errors} suggestions={suggestions} prefix={prefix} />)}
      <datalist id={`${prefix}-list-payCodes`}>{suggestions.payCodes.map((c) => <option key={c} value={c} />)}</datalist>
      <datalist id={`${prefix}-list-banks`}>{suggestions.banks.map((c) => <option key={c} value={c} />)}</datalist>
    </div>
  );
}
