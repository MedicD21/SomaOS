import { career3Platoon } from './career-3-platoon';
import { volunteer } from './volunteer';

export type { DepartmentTemplate } from './types';
export { applyTemplate } from './apply';
export type { FirstAdmin } from './apply';
export { DEFAULT_ROLES } from './roles';
export type { LeaveTemplate } from './leave';
export type { PayTemplate } from './pay';
export type { DocumentsTemplate, FormTemplate } from './documents';
export { STARTER_DOCUMENTS } from './documents';
export { EXAMPLE_CE, STARTER_TRAINING } from './training';
export type { CeTemplate, TrainingTemplate } from './training';
export { STARTER_INVENTORY } from './inventory';
export type { InventoryTemplate, ChecklistItemTemplate } from './inventory';

export const TEMPLATES = {
  'career-3-platoon': career3Platoon,
  volunteer,
} as const;
