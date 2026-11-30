import { EMPLOYMENT_TYPES, memberSchema } from '@soma/validators';
import type { ImportTarget, RawRow, RowValues, Validated } from '../types';
import { blank, changedKeys, impossibleDate, issuesToErrors, norm, normalizeDate, snapshot } from '../util';
import { findMember } from './find-member';

type Refs = { ranks: Map<string, string> };

/** Stored columns this target writes (values use these keys). */
const COLUMNS = ['first_name', 'last_name', 'preferred_name', 'employee_number', 'email', 'phone', 'rank_id', 'employment_type', 'hire_date', 'seniority_date'] as const;

/** Field key → column; and the schema key used by memberSchema. */
const FIELDS: Record<string, { column: (typeof COLUMNS)[number]; schema: string }> = {
  firstName: { column: 'first_name', schema: 'firstName' },
  lastName: { column: 'last_name', schema: 'lastName' },
  preferredName: { column: 'preferred_name', schema: 'preferredName' },
  employeeNumber: { column: 'employee_number', schema: 'employeeNumber' },
  email: { column: 'email', schema: 'email' },
  phone: { column: 'phone', schema: 'phone' },
  rank: { column: 'rank_id', schema: 'rankId' },
  employmentType: { column: 'employment_type', schema: 'employmentType' },
  hireDate: { column: 'hire_date', schema: 'hireDate' },
  seniorityDate: { column: 'seniority_date', schema: 'seniorityDate' },
};

const EMPLOYMENT_WORDS: Record<string, (typeof EMPLOYMENT_TYPES)[number]> = {
  'career full time': 'career_full_time', 'full time': 'career_full_time', fulltime: 'career_full_time', ft: 'career_full_time', career: 'career_full_time',
  'career part time': 'career_part_time', 'part time': 'career_part_time', parttime: 'career_part_time', pt: 'career_part_time',
  volunteer: 'volunteer', vol: 'volunteer', 'per diem': 'per_diem', perdiem: 'per_diem', prn: 'per_diem', other: 'other',
};

function employmentType(v: string): string {
  const k = norm(v).replace(/[-_]/g, ' ');
  return EMPLOYMENT_WORDS[k] ?? (EMPLOYMENT_TYPES as readonly string[]).find((t) => t === v.trim()) ?? v;
}

const schemaToField = Object.fromEntries(Object.entries(FIELDS).map(([field, f]) => [f.schema, field]));

function validate(raw: RawRow, refs: Refs): Validated {
  const errors: { field: string; message: string }[] = [];
  let rankId: string | null = null;
  if (!blank(raw.rank)) {
    rankId = refs.ranks.get(norm(raw.rank!)) ?? null;
    if (!rankId) errors.push({ field: 'rank', message: `No rank called "${raw.rank!.trim()}". Add it under Ranks first.` });
  }
  for (const f of ['hireDate', 'seniorityDate']) if (impossibleDate(normalizeDate(raw[f] ?? ''))) errors.push({ field: f, message: 'Not a real date' });
  const parsed = memberSchema.safeParse({
    firstName: raw.firstName ?? '',
    lastName: raw.lastName ?? '',
    preferredName: raw.preferredName ?? '',
    employeeNumber: raw.employeeNumber ?? '',
    email: (raw.email ?? '').trim(),
    phone: raw.phone ?? '',
    rankId: rankId ?? '',
    // A blank type is only a placeholder here; it is not written (see below).
    employmentType: blank(raw.employmentType) ? 'other' : employmentType(raw.employmentType!),
    hireDate: normalizeDate(raw.hireDate ?? ''),
    seniorityDate: normalizeDate(raw.seniorityDate ?? ''),
  });
  if (!parsed.success) errors.push(...issuesToErrors(parsed.error.issues, (p) => schemaToField[p] ?? p).filter((e) => !errors.some((x) => x.field === e.field)));
  if (errors.length || !parsed.success) return { ok: false, errors };
  // Only non-blank cells become values: a blank cell never erases what is stored.
  const values: RowValues = {};
  const out = parsed.data as Record<string, unknown>;
  for (const [field, f] of Object.entries(FIELDS)) {
    if (blank(raw[field])) continue;
    values[f.column] = (out[f.schema] ?? null) as string | null;
  }
  return { ok: true, values };
}

async function current(tx: Parameters<ImportTarget['plan']>[0], id: string) {
  const [row] = await tx<Record<string, unknown>[]>`
    select first_name, last_name, preferred_name, employee_number, email, phone, rank_id, employment_type,
           to_char(hire_date, 'YYYY-MM-DD') as hire_date, to_char(seniority_date, 'YYYY-MM-DD') as seniority_date,
           user_id, status
    from members where id = ${id} and tenant_id = app.tenant_id()`;
  return row ?? null;
}

const memberTarget: ImportTarget<Refs> = {
  key: 'members',
  label: 'Members',
  description: 'Add members or update their details (names, contact details, rank, employment type, dates).',
  permission: 'admin.members.manage',
  module: 'admin',
  matchAnyOf: ['employeeNumber', 'email'],
  matchHelp: 'A row updates the member with the same employee number, or else the same email; otherwise it adds a new member.',
  fields: [
    { key: 'firstName', label: 'First name', required: true, aliases: ['first', 'firstname', 'given name', 'fname'] },
    { key: 'lastName', label: 'Last name', required: true, aliases: ['last', 'lastname', 'surname', 'family name', 'lname'] },
    { key: 'preferredName', label: 'Preferred name', aliases: ['nickname', 'goes by'] },
    { key: 'employeeNumber', label: 'Employee number', aliases: ['employee id', 'employee no', 'employee #', 'emp id', 'emp no', 'badge', 'badge number', 'id number', 'staff id'] },
    { key: 'email', label: 'Email', aliases: ['email address', 'e-mail', 'work email'] },
    { key: 'phone', label: 'Phone', aliases: ['phone number', 'mobile', 'cell', 'cell phone'] },
    { key: 'rank', label: 'Rank', aliases: ['title', 'rank name'], hint: 'The rank name as set up under Ranks.' },
    { key: 'employmentType', label: 'Employment type', aliases: ['type', 'employment', 'employee type', 'status type'], hint: 'Full time, part time, volunteer, per diem or other. Blank means other for new members.' },
    { key: 'hireDate', label: 'Hire date', aliases: ['date hired', 'start date', 'hired'], hint: 'YYYY-MM-DD or M/D/YYYY.' },
    { key: 'seniorityDate', label: 'Seniority date', aliases: ['seniority'], hint: 'YYYY-MM-DD or M/D/YYYY.' },
  ],

  async loadRefs(tx) {
    const rows = await tx<{ id: string; key: string; label: string }[]>`select id, key, label from ranks where tenant_id = app.tenant_id()`;
    const ranks = new Map<string, string>();
    for (const r of rows) {
      ranks.set(norm(r.label), r.id);
      ranks.set(norm(r.key), r.id);
    }
    return { ranks };
  },

  validate,

  fileKeys: (v) => [
    ...(typeof v.employee_number === 'string' ? [`employee number ${v.employee_number}`] : []),
    ...(typeof v.email === 'string' ? [`email ${v.email.toLowerCase()}`] : []),
  ],

  async plan(tx, v) {
    const m = await findMember(tx, v);
    if (!m.ok) return { action: 'error', entityId: null, message: m.message };
    if (!m.id) return { action: 'create', entityId: null, message: null };
    const cur = await current(tx, m.id);
    const changed = cur ? changedKeys(cur, v, COLUMNS) : [];
    return changed.length
      ? { action: 'update', entityId: m.id, message: `Changes ${changed.join(', ').replaceAll('_', ' ')}` }
      : { action: 'skip', entityId: m.id, message: 'No changes' };
  },

  async write(tx, v) {
    const p = await memberTarget.plan(tx, v);
    if (p.action === 'error') throw new Error(p.message ?? 'Cannot import this row');
    if (p.action === 'skip') return { status: 'skipped', entityId: p.entityId, before: null, after: null, message: p.message };
    const s = (k: string) => (v[k] ?? null) as string | null;
    if (p.action === 'create') {
      const [row] = await tx<{ id: string }[]>`
        insert into members (tenant_id, first_name, last_name, preferred_name, employee_number, email, phone, rank_id,
          employment_type, hire_date, seniority_date)
        values (app.tenant_id(), ${s('first_name')}, ${s('last_name')}, ${s('preferred_name')}, ${s('employee_number')}, ${s('email')},
          ${s('phone')}, ${s('rank_id')}, ${s('employment_type') ?? 'other'}, ${s('hire_date')}, ${s('seniority_date')})
        returning id`;
      const after = snapshot((await current(tx, row!.id))!, COLUMNS);
      return { status: 'created', entityId: row!.id, before: null, after, message: null };
    }
    const id = p.entityId!;
    const cur = (await current(tx, id))!;
    const keys = changedKeys(cur, v, COLUMNS);
    const before = snapshot(cur, keys);
    const patch = Object.fromEntries(keys.map((k) => [k, v[k] ?? null]));
    await tx`update members set ${tx(patch, keys)} where id = ${id} and tenant_id = app.tenant_id()`;
    return { status: 'updated', entityId: id, before, after: snapshot(patch, keys), message: p.message };
  },

  async undo(tx, row) {
    const cur = await current(tx, row.entityId);
    if (!cur) return { status: 'undo_skipped', message: 'The member was not found.' };
    if (row.status === 'created') {
      if (cur.user_id) return { status: 'undo_skipped', message: 'The member has signed in; separate them on their page instead.' };
      if (cur.status === 'separated') return { status: 'undo_skipped', message: 'Already separated.' };
      // Members are never deleted: an imported member is marked separated today.
      await tx`update members set status = 'separated', separated_on = current_date where id = ${row.entityId} and tenant_id = app.tenant_id()`;
      return { status: 'undone', message: 'Marked separated (members are never deleted).' };
    }
    const keys = Object.keys(row.after ?? {});
    if (changedKeys(cur, (row.after ?? {}) as RowValues, keys).length) return { status: 'undo_skipped', message: 'Changed again since the import; left as it is.' };
    const restore = Object.fromEntries(keys.map((k) => [k, (row.before ?? {})[k] ?? null]));
    await tx`update members set ${tx(restore, keys)} where id = ${row.entityId} and tenant_id = app.tenant_id()`;
    return { status: 'undone', message: 'Previous values restored.' };
  },
};

export default memberTarget;
