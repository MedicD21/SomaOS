import { trainingCourseSchema } from '@soma/validators';
import type { ImportTarget, RawRow, RowValues, Tx, Validated } from '../types';
import { blank, changedKeys, issuesToErrors, norm, snapshot } from '../util';

type Refs = { categories: Map<string, string>; credentialTypes: Map<string, string> };

const COLUMNS = ['label', 'category_id', 'default_hours', 'credential_type_id', 'min_hours_pct', 'description'] as const;
const schemaToField: Record<string, string> = {
  label: 'label', key: 'key', categoryId: 'category', defaultHours: 'defaultHours', credentialTypeId: 'credentialType',
  minHoursPct: 'minHoursPct', description: 'description',
};

function validate(raw: RawRow, refs: Refs): Validated {
  const errors: { field: string; message: string }[] = [];
  const lookup = (field: string, map: Map<string, string>, what: string, where: string) => {
    if (blank(raw[field])) return '';
    const id = map.get(norm(raw[field]!));
    if (!id) errors.push({ field, message: `No ${what} called "${raw[field]!.trim()}". Add it under ${where} first.` });
    return id ?? '';
  };
  const categoryId = lookup('category', refs.categories, 'training category', 'Training catalog');
  const credentialTypeId = lookup('credentialType', refs.credentialTypes, 'credential type', 'Credential types');
  const parsed = trainingCourseSchema.safeParse({
    label: raw.label ?? '',
    key: (raw.key ?? '').trim(),
    categoryId: categoryId || undefined,
    defaultHours: blank(raw.defaultHours) ? undefined : raw.defaultHours!.trim(),
    credentialTypeId,
    minHoursPct: blank(raw.minHoursPct) ? undefined : raw.minHoursPct!.trim().replace(/%$/, ''),
    description: raw.description ?? '',
  });
  if (!parsed.success) for (const e of issuesToErrors(parsed.error.issues, (p) => schemaToField[p] ?? p)) if (!errors.some((x) => x.field === e.field)) errors.push(e);
  if (errors.length || !parsed.success) return { ok: false, errors };
  const d = parsed.data;
  const values: RowValues = { key: d.key, label: d.label, category_id: d.categoryId, default_hours: d.defaultHours };
  if (!blank(raw.credentialType)) values.credential_type_id = d.credentialTypeId;
  if (!blank(raw.minHoursPct)) values.min_hours_pct = d.minHoursPct;
  if (!blank(raw.description)) values.description = d.description;
  return { ok: true, values };
}

type Course = Record<string, unknown> & { id: string; key: string; archived: boolean };

async function byKey(tx: Tx, key: string): Promise<Course | null> {
  const [row] = await tx<Course[]>`
    select id, key, label, category_id, default_hours::text as default_hours, credential_type_id,
           (completion_rule->>'minHoursPct') as min_hours_pct, description, archived_at is not null as archived
    from training_courses where tenant_id = app.tenant_id() and key = ${key}`;
  return row ?? null;
}

/** Saves through app.save_training_course (which checks training.course.manage in SQL). */
async function save(tx: Tx, id: string | null, key: string, c: Record<string, unknown>): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    select app.save_training_course(${id}::uuid, ${key}, ${c.label as string}, ${c.category_id as string}::uuid,
      ${String(c.default_hours)}::numeric, ${(c.credential_type_id ?? null) as string | null}::uuid,
      ${c.min_hours_pct === null || c.min_hours_pct === undefined ? null : String(c.min_hours_pct)}::numeric,
      ${(c.description ?? null) as string | null}) as id`;
  return row!.id;
}

const courseTarget: ImportTarget<Refs> = {
  key: 'training_courses',
  label: 'Training courses',
  description: 'Add courses to the training catalog or update them (name, hour category, default hours, credential granted).',
  permission: 'training.course.manage',
  module: 'training',
  matchHelp: 'A row updates the course with the same key (made from the name when there is no key column); otherwise it adds a course.',
  fields: [
    { key: 'label', label: 'Course name', required: true, aliases: ['name', 'course', 'title', 'course title', 'class', 'class name'] },
    { key: 'key', label: 'Key', aliases: ['code', 'course code', 'course key', 'course id'], hint: 'Lowercase letters, numbers and _. Made from the name when blank.' },
    { key: 'category', label: 'Hour category', required: true, aliases: ['category', 'training category', 'hours category', 'type'], hint: 'The category name as set up in the Training catalog.' },
    { key: 'defaultHours', label: 'Default hours', required: true, aliases: ['hours', 'credit hours', 'credit', 'ce hours', 'duration'] },
    { key: 'credentialType', label: 'Credential granted', aliases: ['credential', 'certification', 'grants credential'] },
    { key: 'minHoursPct', label: 'Minimum attendance %', aliases: ['min hours pct', 'minimum percent', 'completion percent'], hint: '0 to 100. Blank means 100 for new courses.' },
    { key: 'description', label: 'Description', aliases: ['details', 'summary', 'notes'] },
  ],

  async loadRefs(tx) {
    const map = (rows: { id: string; key: string; label: string }[]) => {
      const m = new Map<string, string>();
      for (const r of rows) {
        m.set(norm(r.label), r.id);
        m.set(norm(r.key), r.id);
      }
      return m;
    };
    return {
      categories: map(await tx`select id, key, label from training_categories where tenant_id = app.tenant_id() and archived_at is null`),
      credentialTypes: map(await tx`select id, key, label from credential_types where tenant_id = app.tenant_id() and status = 'active'`),
    };
  },

  validate,
  fileKeys: (v) => [`course key ${v.key}`],

  async plan(tx, v) {
    const cur = await byKey(tx, v.key as string);
    if (!cur) return { action: 'create', entityId: null, message: null };
    if (cur.archived) return { action: 'error', entityId: cur.id, message: `The course with key ${cur.key} is archived.` };
    const changed = changedKeys(cur, v, COLUMNS);
    return changed.length
      ? { action: 'update', entityId: cur.id, message: `Changes ${changed.join(', ').replaceAll('_', ' ')}` }
      : { action: 'skip', entityId: cur.id, message: 'No changes' };
  },

  async write(tx, v) {
    const p = await courseTarget.plan(tx, v);
    if (p.action === 'error') throw new Error(p.message ?? 'Cannot import this row');
    if (p.action === 'skip') return { status: 'skipped', entityId: p.entityId, before: null, after: null, message: p.message };
    if (p.action === 'create') {
      const id = await save(tx, null, v.key as string, v);
      return { status: 'created', entityId: id, before: null, after: snapshot((await byKey(tx, v.key as string))!, COLUMNS), message: null };
    }
    const cur = (await byKey(tx, v.key as string))!;
    const keys = changedKeys(cur, v, COLUMNS);
    const merged = { ...snapshot(cur, COLUMNS), ...Object.fromEntries(keys.map((k) => [k, v[k] ?? null])) };
    await save(tx, cur.id, cur.key, merged);
    return { status: 'updated', entityId: cur.id, before: snapshot(cur, keys), after: snapshot(merged, keys), message: p.message };
  },

  async undo(tx, row) {
    const [cur] = await tx<Course[]>`
      select id, key, label, category_id, default_hours::text as default_hours, credential_type_id,
             (completion_rule->>'minHoursPct') as min_hours_pct, description, archived_at is not null as archived
      from training_courses where id = ${row.entityId} and tenant_id = app.tenant_id()`;
    if (!cur) return { status: 'undo_skipped', message: 'The course was not found.' };
    if (cur.archived) return { status: 'undo_skipped', message: 'Already archived.' };
    if (row.status === 'created') {
      await tx`select app.archive_training_course(${row.entityId}::uuid, 'Undo of a CSV import')`;
      return { status: 'undone', message: 'Course archived (courses are never deleted).' };
    }
    const keys = Object.keys(row.after ?? {});
    if (changedKeys(cur, (row.after ?? {}) as RowValues, keys).length) return { status: 'undo_skipped', message: 'Changed again since the import; left as it is.' };
    await save(tx, cur.id, cur.key, { ...snapshot(cur, COLUMNS), ...(row.before ?? {}) });
    return { status: 'undone', message: 'Previous values restored.' };
  },
};

export default courseTarget;
