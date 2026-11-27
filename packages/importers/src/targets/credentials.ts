import { credentialExpiry, type Validity } from '@soma/schedule-engine';
import { memberCredentialRowSchema } from '@soma/validators';
import type { ImportTarget, RawRow, RowValues, Validated } from '../types';
import { blank, impossibleDate, issuesToErrors, norm, normalizeDate } from '../util';
import { findMember } from './find-member';

type Refs = { types: Map<string, string> };

const schemaToField: Record<string, string> = { typeId: 'type', number: 'number', issuedOn: 'issuedOn' };

function validate(raw: RawRow, refs: Refs): Validated {
  const errors: { field: string; message: string }[] = [];
  if (blank(raw.employeeNumber) && blank(raw.email)) errors.push({ field: blank(raw.employeeNumber) ? 'email' : 'employeeNumber', message: 'Give an employee number or an email to find the member' });
  let typeId = '';
  if (blank(raw.type)) errors.push({ field: 'type', message: 'Required' });
  else {
    typeId = refs.types.get(norm(raw.type!)) ?? '';
    if (!typeId) errors.push({ field: 'type', message: `No credential type called "${raw.type!.trim()}". Add it under Credential types first.` });
  }
  if (impossibleDate(normalizeDate(raw.issuedOn ?? ''))) errors.push({ field: 'issuedOn', message: 'Not a real date' });
  const parsed = memberCredentialRowSchema.safeParse({ typeId: typeId || undefined, number: raw.number ?? '', issuedOn: normalizeDate(raw.issuedOn ?? '') });
  if (!parsed.success) for (const e of issuesToErrors(parsed.error.issues, (p) => schemaToField[p] ?? p)) if (!errors.some((x) => x.field === e.field)) errors.push(e);
  if (errors.length || !parsed.success) return { ok: false, errors };
  const values: RowValues = { type_id: parsed.data.typeId, number: parsed.data.number, issued_on: parsed.data.issuedOn };
  if (!blank(raw.employeeNumber)) values.employee_number = raw.employeeNumber!.trim();
  if (!blank(raw.email)) values.email = raw.email!.trim();
  return { ok: true, values };
}

const credentialTarget: ImportTarget<Refs> = {
  key: 'credentials',
  label: 'Credentials',
  description: "Record members' certifications and licences. Expiry dates are calculated from the credential type.",
  permission: 'credentials.manage',
  // Finding a credential already recorded reads member_credentials, which needs credentials.view.
  alsoNeeds: ['credentials.view'],
  module: 'admin',
  matchAnyOf: ['employeeNumber', 'email'],
  matchHelp: 'Each row is matched to a member by employee number or email. A credential of the same type issued on the same date is skipped; a newer one is added as a renewal.',
  fields: [
    { key: 'employeeNumber', label: 'Employee number', aliases: ['employee id', 'employee no', 'employee #', 'emp id', 'badge', 'id number', 'staff id'] },
    { key: 'email', label: 'Member email', aliases: ['email', 'email address', 'e-mail'] },
    { key: 'type', label: 'Credential type', required: true, aliases: ['credential', 'certification', 'cert', 'license', 'licence', 'credential name', 'certification name'], hint: 'The name as set up under Credential types.' },
    { key: 'number', label: 'Number', aliases: ['credential number', 'license number', 'licence number', 'cert number', 'certificate number'] },
    { key: 'issuedOn', label: 'Issued on', required: true, aliases: ['issued', 'issue date', 'date issued', 'certified on', 'effective date'], hint: 'YYYY-MM-DD or M/D/YYYY. The expiry is calculated, never read from the file.' },
  ],

  async loadRefs(tx) {
    const rows = await tx<{ id: string; key: string; label: string }[]>`
      select id, key, label from credential_types where tenant_id = app.tenant_id() and status = 'active'`;
    const types = new Map<string, string>();
    for (const r of rows) {
      types.set(norm(r.label), r.id);
      types.set(norm(r.key), r.id);
    }
    return { types };
  },

  validate,

  fileKeys: (v) => [`credential ${String(v.employee_number ?? v.email ?? '').toLowerCase()} ${v.type_id} ${v.issued_on}`],

  async plan(tx, v) {
    const m = await findMember(tx, v);
    if (!m.ok) return { action: 'error', entityId: null, message: m.message };
    if (!m.id) return { action: 'error', entityId: null, message: 'No member has that employee number or email.' };
    const [same] = await tx<{ id: string }[]>`
      select id from member_credentials
      where tenant_id = app.tenant_id() and member_id = ${m.id} and type_id = ${v.type_id as string}
        and issued_on = ${v.issued_on as string}::date and status = 'active' limit 1`;
    return same ? { action: 'skip', entityId: same.id, message: 'Already recorded' } : { action: 'create', entityId: null, message: null };
  },

  async write(tx, v) {
    const p = await credentialTarget.plan(tx, v);
    if (p.action === 'error') throw new Error(p.message ?? 'Cannot import this row');
    if (p.action === 'skip') return { status: 'skipped', entityId: p.entityId, before: null, after: null, message: p.message };
    const m = await findMember(tx, v);
    const memberId = m.ok ? m.id : null;
    const [type] = await tx<{ validity: Validity }[]>`
      select validity from credential_types where id = ${v.type_id as string} and tenant_id = app.tenant_id() and status = 'active'`;
    if (!type || !memberId) throw new Error('That credential type is not available.');
    const expiresOn = credentialExpiry(type.validity, v.issued_on as string);
    // The id is chosen here rather than RETURNed: reading credentials back needs credentials.view.
    const id = crypto.randomUUID();
    await tx`
      insert into member_credentials (id, tenant_id, member_id, type_id, number, issued_on, expires_on)
      values (${id}, app.tenant_id(), ${memberId}, ${v.type_id as string}, ${(v.number ?? null) as string | null}, ${v.issued_on as string}, ${expiresOn})`;
    return { status: 'created', entityId: id, before: null, after: { status: 'active', expires_on: expiresOn }, message: expiresOn ? `Expires ${expiresOn}` : 'Does not expire' };
  },

  async undo(tx, row) {
    if (row.status !== 'created') return { status: 'undo_skipped', message: 'Nothing to undo.' };
    const done = await tx`update member_credentials set status = 'revoked'
                          where id = ${row.entityId} and tenant_id = app.tenant_id() and status = 'active'`;
    return done.count
      ? { status: 'undone', message: 'Credential revoked (credentials are never deleted).' }
      : { status: 'undo_skipped', message: 'Already revoked.' };
  },
};

export default credentialTarget;
