'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { addMemberWizardSchema, assignmentSchema, memberCredentialSchema, memberSchema, standingSeatSchema } from '@soma/validators';
import { z } from 'zod';
import type { ActionResult } from '@/server/actions';
import { ActionError, friendlyDbError, runAdmin, zodFieldErrors } from '@/server/actions';
import type { WizardCommitResult } from '@/components/wizard/types';
import { check, getRequestContext, hasAny, withCtxDb } from '@/server/context';
import { changeStandingSeat } from '@/server/scheduling/standing';
import { insertCredential, insertGrant, insertMember, insertPrimaryAssignment, queueInvite } from '@/server/members';
import { customFromForm, customFromValues, loadFieldDefs, validateCustom } from '@/server/custom-fields';

function readMember(form: FormData) {
  return memberSchema.safeParse({
    firstName: form.get('firstName'), lastName: form.get('lastName'), preferredName: form.get('preferredName'),
    employeeNumber: form.get('employeeNumber'), email: form.get('email'), phone: form.get('phone'),
    rankId: form.get('rankId'), employmentType: form.get('employmentType'),
    hireDate: form.get('hireDate'), seniorityDate: form.get('seniorityDate'),
  });
}

async function customValues(form: FormData, existing: Record<string, unknown> = {}) {
  const ctx = await getRequestContext();
  const canSeeSensitive = hasAny(ctx, 'admin.members.manage');
  const defs = (await withCtxDb(ctx, (tx) => loadFieldDefs(tx, 'member'))).filter((d) => canSeeSensitive || !d.sensitivity);
  return validateCustom(defs, customFromForm(defs, form), existing);
}

export async function createMember(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = readMember(form);
  const custom = await customValues(form);
  if (!parsed.success || !custom.ok) {
    const base = parsed.success ? { fieldErrors: {} } : zodFieldErrors(parsed.error.issues);
    return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors: { ...base.fieldErrors, ...(custom.ok ? {} : custom.fieldErrors) } };
  }
  const m = parsed.data;
  return runAdmin('admin.members.manage', form, async (tx) => {
    await insertMember(tx, m, custom.value);
    return `Added ${m.firstName} ${m.lastName}`;
  });
}

export async function updateMember(id: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = readMember(form);
  const ctx = await getRequestContext();
  const [existing] = await withCtxDb(ctx, (tx) => tx<{ custom: Record<string, unknown> }[]>`select custom from members where id = ${id}`);
  const custom = await customValues(form, existing?.custom ?? {});
  if (!parsed.success || !custom.ok) {
    const base = parsed.success ? { fieldErrors: {} } : zodFieldErrors(parsed.error.issues);
    return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors: { ...base.fieldErrors, ...(custom.ok ? {} : custom.fieldErrors) } };
  }
  const m = parsed.data;
  const status = String(form.get('status') ?? 'active');
  return runAdmin('admin.members.manage', form, async (tx) => {
    await tx`update members set first_name = ${m.firstName}, last_name = ${m.lastName}, preferred_name = ${m.preferredName},
               employee_number = ${m.employeeNumber}, email = ${m.email}, phone = ${m.phone}, rank_id = ${m.rankId},
               employment_type = ${m.employmentType}, hire_date = ${m.hireDate}, seniority_date = ${m.seniorityDate},
               status = ${status}, custom = ${tx.json(custom.value as never)}
             where id = ${id}`;
    return 'Saved';
  });
}

export async function addAssignment(memberId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = assignmentSchema.safeParse({ orgUnitId: form.get('orgUnitId'), shiftId: form.get('shiftId'), effectiveFrom: form.get('effectiveFrom') });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const a = parsed.data;
  return runAdmin('admin.members.manage', form, async (tx) => {
    await insertPrimaryAssignment(tx, memberId, a);
    return 'Assignment added';
  });
}

export async function openMember(form: FormData): Promise<void> {
  redirect(`/admin/members/${String(form.get('id'))}`);
}

export async function sendInvite(memberId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  return runAdmin('admin.members.manage', form, async (tx) => {
    await queueInvite(tx, memberId);
    return 'Invitation queued — it will be emailed shortly.';
  });
}

const uuid = z.uuid();

/** Starts a standing seat; see changeStandingSeat. Also supersedes the member's future generated shifts. */
export async function saveStandingSeat(memberId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const kelly = String(form.get('kellyGroup') ?? '').trim();
  const parsed = standingSeatSchema.safeParse({
    memberId,
    seatId: form.get('seatId'),
    platoonShiftId: form.get('platoonShiftId'),
    kellyGroup: kelly === '' ? undefined : kelly,
    effectiveFrom: form.get('effectiveFrom'),
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const ctx = await getRequestContext();
  // Superseding the member's generated shifts (incl. seatless Kelly days) needs department roster edit.
  const roster = check(ctx, 'scheduling.roster.edit');
  if (!roster.allowed) return { ok: false, message: `Not allowed: ${roster.reason}` };
  return runAdmin('scheduling.config.manage', form, async (tx) => {
    const r = await changeStandingSeat(tx, parsed.data);
    return `Standing seat saved from ${parsed.data.effectiveFrom}` + (r.superseded ? `; ${r.superseded} future generated shifts withdrawn — regenerate the schedule.` : '');
  });
}

/** Records a credential; the expiry is computed here from the type's validity, never taken from the form. */
export async function addCredential(memberId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  const number = String(form.get('number') ?? '').trim();
  const parsed = memberCredentialSchema.safeParse({
    memberId,
    typeId: form.get('typeId'),
    issuedOn: form.get('issuedOn'),
    number: number || undefined,
  });
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const c = parsed.data;
  return runAdmin('credentials.manage', form, async (tx) => {
    const added = await insertCredential(tx, c.memberId, { typeId: c.typeId, number: c.number ?? null, issuedOn: c.issuedOn });
    return `Added ${added.label}`;
  });
}

export async function revokeCredential(credentialId: string, _prev: ActionResult, form: FormData): Promise<ActionResult> {
  if (!uuid.safeParse(credentialId).success) return { ok: false, message: 'That credential was not found.' };
  return runAdmin('credentials.manage', form, async (tx) => {
    const rows = await tx`update member_credentials set status = 'revoked'
                          where id = ${credentialId} and tenant_id = app.tenant_id() and status = 'active' returning id`;
    if (rows.length === 0) throw new ActionError('That credential was not found or is already revoked.');
    return 'Credential revoked';
  });
}

/**
 * Commit of the add-member wizard (admin/members/new). One transaction, as the signed-in user (RLS
 * applies): the member, their primary assignment, role grants, credentials and the invitation, using
 * the same helpers as the single-purpose actions above. Each optional part needs its own permission;
 * nothing is written unless all of it succeeds. Field errors are keyed "<step>.<field>".
 */
export async function addMemberFromWizard(input: unknown): Promise<WizardCommitResult> {
  const ctx = await getRequestContext();
  const allowed = check(ctx, 'admin.members.manage');
  if (!allowed.allowed) return { ok: false, message: `Not allowed: ${allowed.reason}` };
  const parsed = addMemberWizardSchema.safeParse(input);
  if (!parsed.success) return zodFieldErrors(parsed.error.issues);
  const w = parsed.data;
  for (const [needed, used] of [
    ['admin.roles.manage', w.roles.roleIds.length > 0],
    ['credentials.manage', w.credentials.credentials.length > 0],
  ] as const) {
    const d = check(ctx, needed);
    if (used && !d.allowed) return { ok: false, message: `Not allowed: ${d.reason}` };
  }

  try {
    const done = await withCtxDb(ctx, async (tx) => {
      const defs = await loadFieldDefs(tx, 'member');
      const custom = validateCustom(defs, customFromValues(defs, w.custom));
      if (!custom.ok) return { ok: false as const, fieldErrors: custom.fieldErrors };
      await tx`select set_config('app.reason', 'Added with the add-member wizard', true)`;
      const id = await insertMember(tx, { ...w.identity, rankId: w.placement.rankId }, custom.value);
      const orgUnitId = w.placement.orgUnitId;
      if (orgUnitId) await insertPrimaryAssignment(tx, id, { orgUnitId, shiftId: w.placement.shiftId, effectiveFrom: w.placement.effectiveFrom! });
      for (const roleId of w.roles.roleIds) {
        const station = w.roles.scope === 'station' && orgUnitId;
        await insertGrant(tx, ctx.tenant.timezone, {
          memberId: id, roleId, scopeKind: station ? 'org_unit' : 'department', scopeOrgUnitId: station ? orgUnitId : null,
          scopeShiftId: null, validFrom: null, validTo: null, reason: 'Added with the add-member wizard',
        });
      }
      const credentials = [];
      for (const c of w.credentials.credentials) credentials.push(await insertCredential(tx, id, c));
      if (w.invite.sendInvite) await queueInvite(tx, id);
      return { ok: true as const, id, credentials };
    });
    if (!done.ok) return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors: done.fieldErrors };
    revalidatePath('/', 'layout');
    const name = `${w.identity.firstName} ${w.identity.lastName}`;
    return {
      ok: true,
      message: `Added ${name}${w.invite.sendInvite ? '. The sign-in invitation will be emailed shortly.' : '.'}`,
      id: done.id,
      href: `/admin/members/${done.id}`,
      details: { name, credentials: done.credentials.map((c) => ({ id: c.id, label: c.label, expiresOn: c.expiresOn })) },
    };
  } catch (e) {
    return { ok: false, message: friendlyDbError(e) };
  }
}
