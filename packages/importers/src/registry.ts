import credentials from './targets/credentials';
import inventoryItems from './targets/inventory-items';
import members from './targets/members';
import trainingCourses from './targets/training-courses';
import type { ImportTarget } from './types';

/**
 * Every import target, in the order the wizard offers them. To add one, write a module like
 * `targets/inventory-items.ts` (fields, validate with the app's zod schema, plan, write, undo) and
 * append it here. Nothing else changes: the wizard, the database tables and the worker are generic.
 */
export const IMPORT_TARGETS: readonly ImportTarget[] = [members, credentials, trainingCourses, inventoryItems] as ImportTarget[];

export function importTarget(key: string): ImportTarget | null {
  return IMPORT_TARGETS.find((t) => t.key === key) ?? null;
}
