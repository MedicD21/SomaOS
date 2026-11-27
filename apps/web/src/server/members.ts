import 'server-only';
import { credentialExpiry, type Validity } from '@soma/schedule-engine';
import type { MemberInput } from '@soma/validators';
import type { Tx } from './db';
import { ActionError } from './errors';

/**
 * Member writes shared by the plain admin forms (admin/members/actions.ts, admin/grants/actions.ts)
 * and the add-member wizard. All run as the signed-in user inside withCtxDb, so RLS applies; callers
 * check the app-level permission first.
 */

export async function insertMember(tx: Tx, m: MemberInput, custom: Record<string, unknown>): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into members (tenant_id, first_name, last_name, preferred_name, employee_number, email, phone, rank_id,
      employment_type, hire_date, seniority_date, custom)
    values (app.tenant_id(), ${m.firstName}, ${m.lastName}, ${m.preferredName}, ${m.employeeNumber}, ${m.email}, ${m.phone},
      ${m.rankId}, ${m.employmentType}, ${m.hireDate}, ${m.seniorityDate}, ${tx.json(custom as never)})
    returning id`;
  return row!.id;
}

/** Starts a primary assignment, closing the member's open-ended current one the day the new one starts. */
export async function insertPrimaryAssignment(tx: Tx, memberId: string, a: { orgUnitId: string; shiftId: string | null; effectiveFrom: string }): Promise<void> {
  await tx`update member_assignments set effective = daterange(lower(effective), ${a.effectiveFrom}::date)
           where member_id = ${memberId} and is_primary and upper_inf(effective) and lower(effective) < ${a.effectiveFrom}::date`;
  await tx`insert into member_assignments (tenant_id, member_id, org_unit_id, shift_id, effective)
           values (app.tenant_id(), ${memberId}, ${a.orgUnitId}, ${a.shiftId}, daterange(${a.effectiveFrom}::date, null))`;
}

/** Records a credential; the expiry is computed from the type's validity, never taken from input. */
export async function insertCredential(tx: Tx, memberId: string, c: { typeId: string; number: string | null; issuedOn: string }): Promise<{ id: string; label: string; expiresOn: string | null }> {
  const [type] = await tx<{ label: string; validity: Validity }[]>`
    select label, validity from credential_types where id = ${c.typeId} and tenant_id = app.tenant_id() and status = 'active'`;
  if (!type) throw new ActionError('That credential type is not available.');
  const expiresOn = credentialExpiry(type.validity, c.issuedOn);
  const [row] = await tx<{ id: string }[]>`
    insert into member_credentials (tenant_id, member_id, type_id, number, issued_on, expires_on)
    values (app.tenant_id(), ${memberId}, ${c.typeId}, ${c.number}, ${c.issuedOn}, ${expiresOn}) returning id`;
  return { id: row!.id, label: type.label, expiresOn };
}

export type GrantInput = {
  memberId: string;
  roleId: string;
  scopeKind: 'self' | 'org_unit' | 'department';
  scopeOrgUnitId: string | null;
  scopeShiftId: string | null;
  validFrom: string | null;
  validTo: string | null;
  reason: string | null;
};

/** Grants a role; dates are local dates in the department's time zone (no start date = now). */
export async function insertGrant(tx: Tx, timezone: string, g: GrantInput): Promise<void> {
  await tx`
    insert into role_grants (tenant_id, member_id, role_id, scope_kind, scope_org_unit_id, scope_shift_id, valid, reason, granted_by)
    values (app.tenant_id(), ${g.memberId}, ${g.roleId}, ${g.scopeKind}, ${g.scopeOrgUnitId}, ${g.scopeShiftId},
      tstzrange(
        coalesce((${g.validFrom}::date)::timestamp at time zone ${timezone}, now()),
        (${g.validTo}::date)::timestamp at time zone ${timezone}),
      ${g.reason}, auth.uid())`;
}

/** Queues the sign-in invitation email (app.enqueue_invite checks the member has an email and no login). */
export async function queueInvite(tx: Tx, memberId: string): Promise<void> {
  await tx`select app.enqueue_invite(${memberId})`;
}
