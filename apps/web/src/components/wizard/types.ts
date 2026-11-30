import type { ComponentType } from 'react';
import type { ZodType } from 'zod';

/** One step's answers, as the browser holds them (strings from inputs, booleans, arrays). */
export type StepValues = Record<string, unknown>;

/** Every step's answers, keyed by step key. This is what is saved in setup_progress.data. */
export type WizardData = Record<string, StepValues>;

/** Field errors for one step, keyed by field path ("firstName", "credentials.0.typeId"). */
export type FieldErrors = Record<string, string>;

/** Result of a server action; the same shape as ActionResult in src/server/actions.ts. */
export type WizardActionResult = { ok: boolean | null; message: string | null; fieldErrors?: Record<string, string> };

/**
 * What the final commit returns. `fieldErrors` keys may be prefixed with a step key
 * ("identity.email") to send the user back to that step with the error shown.
 */
export type WizardCommitResult = WizardActionResult & {
  /** Id of what was created (e.g. the new member), for the done screen. */
  id?: string;
  /** Where the done screen links to. */
  href?: string;
  /** Anything else the done screen needs (serialisable). */
  details?: Record<string, unknown>;
};

/** A line on the review step: "Rank: Captain". */
export type SummaryLine = { label: string; value: string };

/** What a step component receives. */
export type StepProps<C> = {
  /** This step's answers. */
  values: StepValues;
  /** Every step's answers (read-only). */
  data: WizardData;
  /** This step's field errors from the last Next. */
  errors: FieldErrors;
  /** Sets one answer on this step. */
  set: (name: string, value: unknown) => void;
  /** Server-loaded options and flags (ranks, units, can.*). Re-read on every render. */
  context: C;
  /** Unique prefix for element ids on this step. */
  idPrefix: string;
};

export type WizardStep<C> = {
  /** Stable key; also the key of this step's answers in WizardData and in setup_progress. */
  key: string;
  title: string;
  /** One sentence under the title: what this step is for. */
  description?: string;
  /** Longer help, shown in a "Help" disclosure. */
  help?: string;
  /** Validates this step's answers before Next. Prefer a schema from @soma/validators. */
  schema?: ZodType | ((context: C, data: WizardData) => ZodType);
  /** Sensible starting answers, used when the step has no saved answers yet. */
  defaults?: (context: C, data: WizardData) => StepValues;
  /** Skip this step entirely (e.g. the caller lacks the permission or the module is off). */
  skipIf?: (data: WizardData, context: C) => boolean;
  /** Renders the step's inputs. */
  Component: ComponentType<StepProps<C>>;
  /** Lines for the review step. Omit to leave the step off the review. */
  summary?: (values: StepValues, data: WizardData, context: C) => SummaryLine[];
  /**
   * Optional save-as-you-go: runs after the step validates and before moving on (call an EXISTING
   * server action). A failed result keeps the user on the step with its message and field errors.
   */
  save?: (values: StepValues, data: WizardData, context: C) => Promise<WizardActionResult>;
  /**
   * Set to false when the step embeds its own forms (an existing ActionForm such as AddUnitForm), so
   * the wizard does not wrap it in a <form>. Enter then submits the embedded form, not Next.
   */
  form?: false;
};

export type WizardDefinition<C> = {
  /** Wizard registry key (src/components/wizard/registry.ts). */
  key: string;
  title: string;
  description?: string;
  steps: WizardStep<C>[];
  /** Review step text; the review lists every step's summary and what will be saved. */
  review: { title: string; description: string; submitLabel: string };
  /**
   * The final write, through EXISTING server actions or SQL functions (never a direct table write
   * that bypasses RLS). Runs only after every active step validates.
   */
  commit: (data: WizardData, context: C) => Promise<WizardCommitResult>;
  /** Shown after a successful commit. Defaults to the commit message and a link to result.href. */
  Done?: ComponentType<{ result: WizardCommitResult; context: C; restart: () => void }>;
};

/** Saved progress handed to <Wizard> by the page (from setup_progress). */
export type SavedProgress = { step: string; completed: string[]; data: WizardData } | null;
