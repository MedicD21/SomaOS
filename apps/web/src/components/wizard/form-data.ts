/**
 * Builds FormData for an EXISTING server action from wizard answers, so a wizard step or commit
 * reuses the same action (validation, permission check, SQL) as the plain admin form:
 *
 *   await createOrgUnit(IDLE, toFormData({ name, typeId, parentId: '' }));
 *
 * Arrays become repeated keys (form.getAll), booleans become "on" when true and are left out when
 * false (like a checkbox), null and undefined are left out.
 */
export function toFormData(values: Record<string, unknown>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) append(form, key, value);
  return form;
}

function append(form: FormData, key: string, value: unknown): void {
  if (value === null || value === undefined || value === false) return;
  if (value === true) form.append(key, 'on');
  else if (Array.isArray(value)) for (const v of value) append(form, key, v);
  else if (typeof value === 'object') throw new Error(`toFormData: ${key} is an object; flatten it to "${key}.<field>" keys`);
  else form.append(key, String(value));
}

/** The idle result server actions expect as their first argument. */
export const IDLE = { ok: null, message: null } as const;
