'use client';
import type { ReactNode } from 'react';
import type { StepProps } from './types';

/**
 * Inputs bound to a wizard step: they read and write `values[name]`, show `errors[name]` inline and
 * wire aria-invalid / aria-describedby. Use them inside a step component: <WizardText step={p} ... />.
 */

const control = 'block w-full min-h-11 rounded-md border border-line bg-surface px-3 py-2 text-fg aria-[invalid=true]:border-danger';

type Base<C> = { step: StepProps<C>; name: string; label: string; hint?: string };

function describedBy(id: string, hint?: string, error?: string): string | undefined {
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean);
  return ids.length ? ids.join(' ') : undefined;
}

function Wrap({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-sm text-muted">{hint}</p>}
      {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
    </div>
  );
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

export function WizardText<C>({ step, name, label, hint, type = 'text', autoComplete, required }: Base<C> & {
  type?: 'text' | 'email' | 'tel' | 'date' | 'number' | 'time';
  autoComplete?: string;
  required?: boolean;
}) {
  const id = `${step.idPrefix}-${name}`;
  const error = step.errors[name];
  return (
    <Wrap id={id} label={required ? label : `${label} (optional)`} hint={hint} error={error}>
      <input
        id={id}
        name={name}
        type={type}
        className={control}
        value={str(step.values[name])}
        onChange={(e) => step.set(name, e.target.value)}
        autoComplete={autoComplete}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, hint, error)}
        aria-required={required || undefined}
      />
    </Wrap>
  );
}

export function WizardSelect<C>({ step, name, label, hint, options, placeholder, required }: Base<C> & {
  options: { value: string; label: string }[];
  /** Label of the empty choice; omit to have no empty choice. */
  placeholder?: string;
  required?: boolean;
}) {
  const id = `${step.idPrefix}-${name}`;
  const error = step.errors[name];
  return (
    <Wrap id={id} label={required || placeholder === undefined ? label : `${label} (optional)`} hint={hint} error={error}>
      <select
        id={id}
        name={name}
        className={control}
        value={str(step.values[name])}
        onChange={(e) => step.set(name, e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, hint, error)}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Wrap>
  );
}

export function WizardCheckbox<C>({ step, name, label, hint }: Base<C>) {
  const id = `${step.idPrefix}-${name}`;
  const error = step.errors[name];
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="inline-flex min-h-11 items-center gap-2">
        <input
          id={id}
          type="checkbox"
          className="h-5 w-5"
          checked={step.values[name] === true}
          onChange={(e) => step.set(name, e.target.checked)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, hint, error)}
        />
        <span>{label}</span>
      </label>
      {hint && <p id={`${id}-hint`} className="text-sm text-muted">{hint}</p>}
      {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
    </div>
  );
}

/** Several choices stored as a string array in `values[name]`. */
export function WizardCheckboxGroup<C>({ step, name, label, hint, options }: Base<C> & { options: { value: string; label: string; hint?: string }[] }) {
  const id = `${step.idPrefix}-${name}`;
  const error = step.errors[name];
  const chosen = Array.isArray(step.values[name]) ? (step.values[name] as string[]) : [];
  const toggle = (v: string, on: boolean) => step.set(name, on ? [...chosen, v] : chosen.filter((x) => x !== v));
  return (
    <fieldset className="space-y-2" aria-describedby={describedBy(id, hint, error)}>
      <legend className="text-sm font-medium">{label}</legend>
      {hint && <p id={`${id}-hint`} className="text-sm text-muted">{hint}</p>}
      <div className="grid gap-1 sm:grid-cols-2">
        {options.map((o) => (
          <label key={o.value} className="inline-flex min-h-11 items-start gap-2 py-2">
            <input type="checkbox" className="mt-0.5 h-5 w-5" checked={chosen.includes(o.value)} onChange={(e) => toggle(o.value, e.target.checked)} />
            <span>
              {o.label}
              {o.hint && <span className="block text-sm text-muted">{o.hint}</span>}
            </span>
          </label>
        ))}
      </div>
      {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
    </fieldset>
  );
}
