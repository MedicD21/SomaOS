'use client';
import { useId, useState } from 'react';
import { uniqueKey, type ChecklistItem, type ChecklistKind, type ChecklistOption, type ChoiceResult } from '@soma/validators';
import { Button } from '@/components/ui/button';

const KINDS: { value: ChecklistKind; label: string }[] = [
  { value: 'pass_fail', label: 'Pass / fail' },
  { value: 'choice', label: 'Multiple choice' },
  { value: 'number', label: 'Number' },
  { value: 'text', label: 'Text' },
];
const RESULTS: { value: ChoiceResult; label: string }[] = [
  { value: 'pass', label: 'Pass' },
  { value: 'warn', label: 'Warn' },
  { value: 'fail', label: 'Fail' },
];

const control = 'block min-h-11 w-full rounded-md border border-line bg-surface px-3 py-2 text-fg';

const starterOptions = (): ChecklistOption[] => [
  { key: 'yes', label: 'Yes', result: 'pass' },
  { key: 'no', label: 'No', result: 'fail', requires_comment: true },
];

/** Keys are derived from labels for new entries and kept for existing ones, so history stays linked. */
function withKeys(items: ChecklistItem[], fixed: Set<string>): ChecklistItem[] {
  const used: string[] = [];
  return items.map((i) => {
    const key = fixed.has(i.key) && !used.includes(i.key) ? i.key : uniqueKey(i.label || 'item', used);
    used.push(key);
    if (i.kind !== 'choice') return { key, label: i.label, kind: i.kind, required: i.required };
    const oused: string[] = [];
    const options = (i.options ?? []).map((o) => {
      const ok = o.key && !oused.includes(o.key) ? o.key : uniqueKey(o.label || 'option', oused);
      oused.push(ok);
      return { ...o, key: ok };
    });
    return { key, label: i.label, kind: i.kind, required: i.required, options };
  });
}

/**
 * Structured checklist builder: one row per item with its answer type, required flag and, for
 * multiple-choice items, the options (each marked pass, warn or fail, optionally asking for a comment).
 * The items travel as JSON in a hidden `items` field.
 */
export function ChecklistBuilder({ initial, error }: { initial: ChecklistItem[]; error?: string }) {
  const id = useId();
  const [fixed] = useState(() => new Set(initial.map((i) => i.key)));
  const [items, setItems] = useState<ChecklistItem[]>(initial.length ? initial : [{ key: '', label: '', kind: 'pass_fail', required: true }]);
  const update = (n: number, patch: Partial<ChecklistItem>) => setItems(items.map((it, i) => (i === n ? { ...it, ...patch } : it)));
  const move = (n: number, d: -1 | 1) => {
    const next = [...items];
    const [x] = next.splice(n, 1);
    next.splice(n + d, 0, x!);
    setItems(next);
  };
  const setOption = (n: number, o: number, patch: Partial<ChecklistOption>) =>
    update(n, { options: (items[n]!.options ?? []).map((op, i) => (i === o ? { ...op, ...patch, key: patch.label !== undefined && !fixed.has(items[n]!.key) ? '' : op.key } : op)) });

  return (
    <fieldset className="space-y-3">
      <legend className="font-semibold">Items</legend>
      <input type="hidden" name="items" value={JSON.stringify(withKeys(items, fixed))} />
      <ol className="space-y-3">
        {items.map((it, n) => {
          const p = `${id}-${n}`;
          return (
            <li key={n} className="space-y-2 rounded-md border border-line p-3">
              <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
                <div>
                  <label htmlFor={`${p}-label`} className="block text-sm font-medium">Item {n + 1}</label>
                  <input id={`${p}-label`} className={control} value={it.label} maxLength={200} onChange={(e) => update(n, { label: e.target.value })} />
                </div>
                <div>
                  <label htmlFor={`${p}-kind`} className="block text-sm font-medium">Answer</label>
                  <select id={`${p}-kind`} className={control} value={it.kind}
                    onChange={(e) => {
                      const kind = e.target.value as ChecklistKind;
                      update(n, { kind, options: kind === 'choice' ? (it.options?.length ? it.options : starterOptions()) : undefined });
                    }}>
                    {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                  </select>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex min-h-11 items-center gap-2">
                  <input type="checkbox" className="h-5 w-5" checked={it.required} onChange={(e) => update(n, { required: e.target.checked })} /> Required
                </label>
                <Button type="button" variant="secondary" disabled={n === 0} onClick={() => move(n, -1)}>Move item {n + 1} up</Button>
                <Button type="button" variant="secondary" disabled={n === items.length - 1} onClick={() => move(n, 1)}>Move item {n + 1} down</Button>
                <Button type="button" variant="secondary" disabled={items.length === 1} onClick={() => setItems(items.filter((_, i) => i !== n))}>Remove item {n + 1}</Button>
              </div>
              {it.kind === 'choice' && (
                <fieldset className="space-y-2 rounded-md bg-bg p-2">
                  <legend className="text-sm font-medium">Options for item {n + 1}</legend>
                  {(it.options ?? []).map((o, oi) => (
                    <div key={oi} className="grid items-end gap-2 sm:grid-cols-[1fr_8rem_auto_auto]">
                      <div>
                        <label htmlFor={`${p}-o${oi}`} className="block text-sm">Option {oi + 1}</label>
                        <input id={`${p}-o${oi}`} className={control} value={o.label} maxLength={100} onChange={(e) => setOption(n, oi, { label: e.target.value })} />
                      </div>
                      <div>
                        <label htmlFor={`${p}-o${oi}-r`} className="block text-sm">Result</label>
                        <select id={`${p}-o${oi}-r`} className={control} value={o.result} onChange={(e) => setOption(n, oi, { result: e.target.value as ChoiceResult })}>
                          {RESULTS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                        </select>
                      </div>
                      <label className="inline-flex min-h-11 items-center gap-2 text-sm">
                        <input type="checkbox" className="h-5 w-5" checked={o.requires_comment === true} onChange={(e) => setOption(n, oi, { requires_comment: e.target.checked })} />
                        Needs a comment
                      </label>
                      <Button type="button" variant="secondary" disabled={(it.options ?? []).length <= 2}
                        onClick={() => update(n, { options: (it.options ?? []).filter((_, i) => i !== oi) })}>
                        Remove option {oi + 1}
                      </Button>
                    </div>
                  ))}
                  <Button type="button" variant="secondary" disabled={(it.options ?? []).length >= 20}
                    onClick={() => update(n, { options: [...(it.options ?? []), { key: '', label: '', result: 'pass' }] })}>
                    Add option to item {n + 1}
                  </Button>
                </fieldset>
              )}
            </li>
          );
        })}
      </ol>
      <Button type="button" variant="secondary" disabled={items.length >= 200} onClick={() => setItems([...items, { key: '', label: '', kind: 'pass_fail', required: true }])}>
        Add item
      </Button>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </fieldset>
  );
}
