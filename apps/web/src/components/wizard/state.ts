import type { FieldErrors, SavedProgress, StepValues, SummaryLine, WizardData, WizardDefinition, WizardStep } from './types';

/**
 * Pure wizard state logic (no React), so it is unit-tested on its own
 * (apps/web/tests/wizard-state.test.ts). <Wizard> wraps these functions in useState.
 */

type Issue = { path: PropertyKey[]; message: string; code: string; input?: unknown; minimum?: unknown; maximum?: unknown; origin?: string };

/**
 * Plain-English field errors. Messages a schema states itself ("Required", "Use YYYY-MM-DD") are kept;
 * zod's developer wording ("Invalid input: expected string") is rewritten.
 */
export function wizardFieldErrors(issues: readonly Issue[]): FieldErrors {
  const out: FieldErrors = {};
  for (const i of issues) out[i.path.map(String).join('.')] ??= plainMessage(i);
  return out;
}

function plainMessage(i: Issue): string {
  if (!/^(Invalid|Too (small|big)|Expected)/.test(i.message)) return i.message;
  if (i.code === 'invalid_type' && (i.input === undefined || i.input === null || i.input === '')) return 'Required';
  if (i.code === 'too_small' && i.origin === 'string') return i.minimum === 1 ? 'Required' : `Use at least ${String(i.minimum)} characters`;
  if (i.code === 'too_big' && i.origin === 'string') return `Use at most ${String(i.maximum)} characters`;
  if (i.code === 'too_small' && i.origin === 'number') return `Enter a number no smaller than ${String(i.minimum)}`;
  if (i.code === 'too_big' && i.origin === 'number') return `Enter a number no larger than ${String(i.maximum)}`;
  if (i.code === 'too_small' && i.origin === 'array') return `Choose at least ${String(i.minimum)}`;
  if (i.code === 'too_big' && i.origin === 'array') return `Choose at most ${String(i.maximum)}`;
  if (i.code === 'invalid_value' || i.code === 'invalid_union') return 'Choose one of the options';
  if (i.code === 'invalid_format') return 'Check the format of this value';
  return 'Check this value';
}

/** Key of the built-in review step; step keys may not use it. */
export const REVIEW = 'review';

export type WizardState = {
  /** Current step key, or REVIEW. */
  current: string;
  data: WizardData;
  /** Steps that passed validation at least once (their Next was pressed). */
  completed: string[];
  /** Errors for the current step. */
  errors: FieldErrors;
};

/** Steps that are not skipped for the current answers. */
export function activeSteps<C>(def: WizardDefinition<C>, context: C, data: WizardData): WizardStep<C>[] {
  return def.steps.filter((s) => !s.skipIf?.(data, context));
}

/** Active step keys followed by the review step. */
export function stepOrder<C>(def: WizardDefinition<C>, context: C, data: WizardData): string[] {
  return [...activeSteps(def, context, data).map((s) => s.key), REVIEW];
}

/** Answers of active steps only; skipped steps' leftovers never reach the commit. */
export function activeData<C>(def: WizardDefinition<C>, context: C, data: WizardData): WizardData {
  return Object.fromEntries(activeSteps(def, context, data).map((s) => [s.key, data[s.key] ?? {}]));
}

/** Throws on a definition mistake (duplicate or reserved keys) so it shows up in development and tests. */
export function assertDefinition<C>(def: WizardDefinition<C>): void {
  const seen = new Set<string>();
  for (const s of def.steps) {
    if (s.key === REVIEW) throw new Error(`${def.key}: step key "${REVIEW}" is reserved`);
    if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(s.key)) throw new Error(`${def.key}: invalid step key "${s.key}"`);
    if (seen.has(s.key)) throw new Error(`${def.key}: duplicate step key "${s.key}"`);
    seen.add(s.key);
  }
  if (def.steps.length === 0) throw new Error(`${def.key}: a wizard needs at least one step`);
}

/**
 * Starting state: saved answers win over defaults; resumes at the saved step when it is still
 * active, otherwise at the first step.
 */
export function initWizardState<C>(def: WizardDefinition<C>, context: C, saved: SavedProgress = null): WizardState {
  assertDefinition(def);
  const data: WizardData = {};
  for (const s of def.steps) {
    const savedValues = saved?.data[s.key];
    data[s.key] = savedValues ? { ...(s.defaults?.(context, data) ?? {}), ...savedValues } : (s.defaults?.(context, data) ?? {});
  }
  const order = stepOrder(def, context, data);
  const completed = (saved?.completed ?? []).filter((k) => def.steps.some((s) => s.key === k));
  const wanted = saved?.step ?? order[0]!;
  const current = order.includes(wanted) && canVisit(order, completed, wanted) ? wanted : (order[0] ?? REVIEW);
  return { current, data, completed, errors: {} };
}

/** Sets one answer and clears that field's error. */
export function setValue(state: WizardState, stepKey: string, name: string, value: unknown): WizardState {
  const values: StepValues = { ...(state.data[stepKey] ?? {}), [name]: value };
  const errors = { ...state.errors };
  for (const k of Object.keys(errors)) if (k === name || k.startsWith(`${name}.`)) delete errors[k];
  return { ...state, data: { ...state.data, [stepKey]: values }, errors };
}

/** Field errors for one step ({} when valid or when the step has no schema). */
export function validateStep<C>(step: WizardStep<C>, context: C, data: WizardData): FieldErrors {
  if (!step.schema) return {};
  const schema = typeof step.schema === 'function' ? step.schema(context, data) : step.schema;
  const r = schema.safeParse(data[step.key] ?? {});
  return r.success ? {} : wizardFieldErrors(r.error.issues);
}

/** A step can be opened when it is done, or it is the first step not yet done (no skipping ahead). */
function canVisit(order: string[], completed: string[], key: string): boolean {
  const firstOpen = order.find((k) => k === REVIEW || !completed.includes(k));
  return completed.includes(key) || key === firstOpen;
}

export function canGoTo<C>(def: WizardDefinition<C>, context: C, state: WizardState, key: string): boolean {
  const order = stepOrder(def, context, state.data);
  return order.includes(key) && canVisit(order, state.completed, key);
}

export function goTo<C>(def: WizardDefinition<C>, context: C, state: WizardState, key: string): WizardState {
  return canGoTo(def, context, state, key) ? { ...state, current: key, errors: {} } : state;
}

/** Validates the current step; on success marks it done and moves to the next active step (or review). */
export function next<C>(def: WizardDefinition<C>, context: C, state: WizardState): { state: WizardState; ok: boolean } {
  if (state.current === REVIEW) return { state, ok: false };
  const step = def.steps.find((s) => s.key === state.current);
  if (!step) return { state: { ...state, current: stepOrder(def, context, state.data)[0]! }, ok: false };
  const errors = validateStep(step, context, state.data);
  if (Object.keys(errors).length > 0) return { state: { ...state, errors }, ok: false };
  const completed = state.completed.includes(step.key) ? state.completed : [...state.completed, step.key];
  const order = stepOrder(def, context, state.data);
  const i = order.indexOf(step.key);
  return { state: { ...state, completed, errors: {}, current: order[i + 1] ?? REVIEW }, ok: true };
}

/** Moves to the previous active step (keeps answers, clears errors). */
export function back<C>(def: WizardDefinition<C>, context: C, state: WizardState): WizardState {
  const order = stepOrder(def, context, state.data);
  const i = order.indexOf(state.current);
  return i > 0 ? { ...state, current: order[i - 1]!, errors: {} } : state;
}

/** Re-validates every active step before committing; returns the first failing step. */
export function firstInvalid<C>(def: WizardDefinition<C>, context: C, data: WizardData): { step: string; errors: FieldErrors } | null {
  for (const s of activeSteps(def, context, data)) {
    const errors = validateStep(s, context, data);
    if (Object.keys(errors).length > 0) return { step: s.key, errors };
  }
  return null;
}

/**
 * Server field errors keyed "<step>.<field>" send the user back to that step with the error
 * shown. Unprefixed errors stay on the review step.
 */
export function applyServerErrors<C>(def: WizardDefinition<C>, context: C, state: WizardState, fieldErrors: FieldErrors = {}): WizardState {
  const keys = activeSteps(def, context, state.data).map((s) => s.key);
  for (const stepKey of keys) {
    const prefix = `${stepKey}.`;
    const mine = Object.entries(fieldErrors).filter(([k]) => k.startsWith(prefix));
    if (mine.length > 0) return { ...state, current: stepKey, errors: Object.fromEntries(mine.map(([k, v]) => [k.slice(prefix.length), v])) };
  }
  return { ...state, errors: fieldErrors };
}

export type ReviewSection = { key: string; title: string; lines: SummaryLine[] };

/** What the review step lists: each active step's summary lines. */
export function reviewSections<C>(def: WizardDefinition<C>, context: C, data: WizardData): ReviewSection[] {
  return activeSteps(def, context, data)
    .filter((s) => s.summary)
    .map((s) => ({ key: s.key, title: s.title, lines: s.summary!(data[s.key] ?? {}, data, context) }));
}

/** What is saved in setup_progress. */
export function progressPayload(state: WizardState): { step: string; completed: string[]; data: WizardData } {
  return { step: state.current, completed: state.completed, data: state.data };
}

/** "Step 2 of 6" (the review step is not counted). */
export function position<C>(def: WizardDefinition<C>, context: C, state: WizardState): { index: number; total: number } {
  const keys = activeSteps(def, context, state.data).map((s) => s.key);
  const i = keys.indexOf(state.current);
  return { index: i === -1 ? keys.length : i, total: keys.length };
}
