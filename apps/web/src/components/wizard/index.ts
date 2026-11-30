/**
 * Wizard framework. See docs/DEVELOPMENT.md, "Wizards and admin navigation", for the recipe.
 *   - types.ts     WizardDefinition, WizardStep, StepProps
 *   - state.ts     pure state logic (unit-tested)
 *   - wizard.tsx   <Wizard> component
 *   - fields.tsx   inputs bound to a step (WizardText, WizardSelect, WizardCheckbox, WizardCheckboxGroup)
 *   - form-data.ts toFormData / IDLE for calling existing server actions
 *   - registry.ts  WIZARDS: key → title, page, permission, progress scope
 */
export { Wizard } from './wizard';
export { WizardCheckbox, WizardCheckboxGroup, WizardSelect, WizardText } from './fields';
export { IDLE, toFormData } from './form-data';
export { WIZARDS, isWizardKey, type WizardKey, type WizardMeta } from './registry';
export type {
  FieldErrors,
  SavedProgress,
  StepProps,
  StepValues,
  SummaryLine,
  WizardActionResult,
  WizardCommitResult,
  WizardData,
  WizardDefinition,
  WizardStep,
} from './types';
