'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition, type FormEvent } from 'react';
import { completeWizardProgress, discardWizardProgress, saveWizardProgress } from '@/app/(app)/admin/wizard-actions';
import { Button } from '@/components/ui/button';
import {
  REVIEW,
  activeData,
  activeSteps,
  applyServerErrors,
  back,
  canGoTo,
  firstInvalid,
  goTo,
  initWizardState,
  next,
  position,
  progressPayload,
  reviewSections,
  setValue,
  type WizardState,
} from './state';
import type { SavedProgress, StepProps, WizardCommitResult, WizardDefinition } from './types';

type Notice = { ok: boolean; text: string } | null;

/**
 * Generic step-by-step wizard. Steps are data (see types.ts); this component handles Back / Next,
 * per-step validation with inline errors, the review step, the final commit, and saving progress
 * server-side (setup_progress) so the wizard resumes where the user stopped.
 *
 *   <Wizard definition={addMemberWizard} context={ctx} saved={saved} exitHref="/admin/members" />
 *
 * `definition` must be a module-level constant in a client module (it holds components and functions);
 * `context` and `saved` come from the server page.
 */
export function Wizard<C>({
  definition: def,
  context,
  saved = null,
  subjectId = null,
  persist = true,
  exitHref = '/admin',
}: {
  definition: WizardDefinition<C>;
  context: C;
  saved?: SavedProgress;
  /** The record the wizard is about, when it edits one (stored as setup_progress.subject_id). */
  subjectId?: string | null;
  /** Save progress server-side (default). Turn off for throwaway wizards. */
  persist?: boolean;
  /** Where "Save and exit" goes. */
  exitHref?: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<WizardState>(() => initWizardState(def, context, saved));
  const [result, setResult] = useState<WizardCommitResult | null>(null);
  const [notice, setNotice] = useState<Notice>(saved ? { ok: true, text: 'Welcome back. Your saved answers are filled in.' } : null);
  const [pending, startTransition] = useTransition();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);

  // Move focus to the new step's heading so keyboard and screen-reader users start at the top.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [state.current, result]);

  const steps = activeSteps(def, context, state.data);
  const step = steps.find((s) => s.key === state.current) ?? null;
  const pos = position(def, context, state);
  const errorCount = Object.keys(state.errors).length;
  const formId = `${def.key}-form`;

  const stepProps: StepProps<C> | null = useMemo(
    () =>
      step && {
        values: state.data[step.key] ?? {},
        data: state.data,
        errors: state.errors,
        context,
        idPrefix: `${def.key}-${step.key}`,
        set: (name: string, value: unknown) => setState((s) => setValue(s, step.key, name, value)),
      },
    [step, state.data, state.errors, context, def.key],
  );

  const persistProgress = async (s: WizardState) => {
    if (!persist) return;
    const r = await saveWizardProgress(def.key, subjectId, progressPayload(s));
    if (!r.ok) setNotice({ ok: false, text: r.message ?? 'Could not save your progress.' });
  };

  const onNext = () =>
    startTransition(async () => {
      setNotice(null);
      const r = next(def, context, state);
      if (!r.ok || !step) {
        setState(r.state);
        requestAnimationFrame(() => errorRef.current?.focus());
        return;
      }
      if (step.save) {
        const res = await step.save(state.data[step.key] ?? {}, state.data, context);
        if (!res.ok) {
          setState({ ...state, errors: res.fieldErrors ?? {} });
          setNotice({ ok: false, text: res.message ?? 'Could not save this step.' });
          return;
        }
        if (res.message) setNotice({ ok: true, text: res.message });
      }
      setState(r.state);
      await persistProgress(r.state);
    });

  const onBack = () => {
    setNotice(null);
    setState((s) => back(def, context, s));
  };

  const onJump = (key: string) => {
    setNotice(null);
    setState((s) => goTo(def, context, s, key));
  };

  const onSaveAndExit = () =>
    startTransition(async () => {
      await persistProgress(state);
      router.push(exitHref);
    });

  const onStartOver = () =>
    startTransition(async () => {
      if (persist) await discardWizardProgress(def.key, subjectId);
      setResult(null);
      setNotice(null);
      setState(initWizardState(def, context, null));
    });

  const onCommit = () =>
    startTransition(async () => {
      setNotice(null);
      const bad = firstInvalid(def, context, state.data);
      if (bad) {
        setState({ ...state, current: bad.step, errors: bad.errors });
        setNotice({ ok: false, text: 'Some answers need fixing before you can save.' });
        return;
      }
      const r = await def.commit(activeData(def, context, state.data), context);
      if (!r.ok) {
        setState(applyServerErrors(def, context, state, r.fieldErrors));
        setNotice({ ok: false, text: r.message ?? 'Something went wrong saving.' });
        return;
      }
      if (persist) await completeWizardProgress(def.key, subjectId);
      setResult(r);
    });

  const onSubmitStep = (e: FormEvent) => {
    e.preventDefault();
    onNext();
  };

  if (result) {
    const Done = def.Done;
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold">{def.title}</h1>
        <section aria-labelledby={`${def.key}-done`} className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 id={`${def.key}-done`} ref={headingRef} tabIndex={-1} className="text-lg font-semibold">Done</h2>
          {Done ? (
            <Done result={result} context={context} restart={onStartOver} />
          ) : (
            <>
              <p role="status">{result.message}</p>
              {result.href && <Link className="underline" href={result.href}>Open it</Link>}
            </>
          )}
        </section>
      </div>
    );
  }

  const sections = state.current === REVIEW ? reviewSections(def, context, state.data) : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">{def.title}</h1>
        {def.description && <p className="mt-1 text-muted">{def.description}</p>}
      </div>

      <nav aria-label="Wizard steps">
        <ol className="flex flex-wrap gap-2 text-sm">
          {[...steps.map((s) => ({ key: s.key, title: s.title })), { key: REVIEW, title: def.review.title }].map((s, i) => {
            const current = s.key === state.current;
            const done = state.completed.includes(s.key);
            const reachable = canGoTo(def, context, state, s.key);
            const label = (
              <>
                <span aria-hidden className="mr-1 inline-flex h-6 w-6 items-center justify-center rounded-full border border-line text-xs">
                  {done && !current ? '✓' : i + 1}
                </span>
                {s.title}
                {done && <span className="sr-only"> (done)</span>}
              </>
            );
            const cls = `inline-flex min-h-11 items-center rounded-md border px-3 ${current ? 'border-brand bg-surface font-semibold' : 'border-line'}`;
            return (
              <li key={s.key}>
                {reachable && !current ? (
                  <button type="button" className={`${cls} hover:bg-surface`} onClick={() => onJump(s.key)} disabled={pending}>
                    {label}
                  </button>
                ) : (
                  <span className={`${cls} ${reachable ? '' : 'text-muted'}`} aria-current={current ? 'step' : undefined}>
                    {label}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      <section aria-labelledby={`${def.key}-heading`} className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        {step && stepProps ? (
          <>
            <div>
              <p className="text-sm text-muted">Step {pos.index + 1} of {pos.total}</p>
              <h2 id={`${def.key}-heading`} ref={headingRef} tabIndex={-1} className="text-lg font-semibold">{step.title}</h2>
              {step.description && <p className="mt-1">{step.description}</p>}
            </div>
            {step.help && (
              <details className="rounded-md border border-line p-3 text-sm">
                <summary className="cursor-pointer font-medium">Help</summary>
                <p className="mt-2 whitespace-pre-line">{step.help}</p>
              </details>
            )}
            {errorCount > 0 && (
              <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md border border-danger p-3 text-sm text-danger">
                {errorCount === 1 ? 'One answer needs fixing.' : `${errorCount} answers need fixing.`} See the highlighted fields.
              </div>
            )}
            {step.form === false ? (
              <step.Component {...stepProps} />
            ) : (
              <form id={formId} onSubmit={onSubmitStep} noValidate aria-labelledby={`${def.key}-heading`} className="space-y-4">
                <step.Component {...stepProps} />
              </form>
            )}
          </>
        ) : (
          <>
            <div>
              <h2 id={`${def.key}-heading`} ref={headingRef} tabIndex={-1} className="text-lg font-semibold">{def.review.title}</h2>
              <p className="mt-1">{def.review.description}</p>
            </div>
            {errorCount > 0 && (
              <div role="alert" className="rounded-md border border-danger p-3 text-sm text-danger">
                {Object.values(state.errors).join(' ')}
              </div>
            )}
            <div className="space-y-4">
              {sections.map((s) => (
                <div key={s.key} className="border-t border-line pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold">{s.title}</h3>
                    <Button type="button" variant="secondary" onClick={() => onJump(s.key)} disabled={pending} aria-label={`Edit ${s.title}`}>
                      Edit
                    </Button>
                  </div>
                  {s.lines.length === 0 ? (
                    <p className="text-sm text-muted">Nothing entered.</p>
                  ) : (
                    <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[12rem_1fr]">
                      {s.lines.map((l, i) => (
                        <div key={i} className="contents">
                          <dt className="text-muted">{l.label}</dt>
                          <dd>{l.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button type="button" variant="secondary" onClick={onBack} disabled={pending || pos.index === 0}>
            Back
          </Button>
          {step ? (
            step.form === false ? (
              <Button type="button" onClick={onNext} disabled={pending}>
                {pos.index + 1 === pos.total ? 'Review' : 'Next'}
              </Button>
            ) : (
              <Button type="submit" form={formId} disabled={pending}>
                {pos.index + 1 === pos.total ? 'Review' : 'Next'}
              </Button>
            )
          ) : (
            <Button type="button" onClick={onCommit} disabled={pending}>
              {def.review.submitLabel}
            </Button>
          )}
          {persist && (
            <Button type="button" variant="secondary" onClick={onSaveAndExit} disabled={pending}>
              Save and exit
            </Button>
          )}
          <button type="button" className="ml-auto min-h-11 text-sm underline" onClick={onStartOver} disabled={pending}>
            Start over
          </button>
        </div>
        {notice && (
          <p role={notice.ok ? 'status' : 'alert'} className={`text-sm font-medium ${notice.ok ? '' : 'text-danger'}`}>
            {notice.text}
          </p>
        )}
      </section>
    </div>
  );
}
