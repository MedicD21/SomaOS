import { z } from 'zod';
import { labelSchema, optionalUuid, timezoneSchema } from './common';
import { memberSchema } from './people';
import { MODULE_KEYS, TERMINOLOGY_KEYS } from './tenant-settings';

/**
 * Step schemas for the guided wizards (apps/web/src/components/wizard). Each validates one step's
 * answers as the browser holds them (strings from inputs, "" for "none"). The server re-validates
 * the whole submission with the combined schema before it writes anything.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const blankDate = z.union([isoDate, z.literal(''), z.null()]).optional().transform((v) => v || null);

// Add member -------------------------------------------------------------------------------

/** Who the member is. Same rules as the member form. */
export const memberIdentityStepSchema = memberSchema.omit({ rankId: true });

/** Rank, and where and on which shift (platoon) they work. A station needs a start date. */
export const memberPlacementStepSchema = z
  .object({
    rankId: optionalUuid,
    orgUnitId: optionalUuid,
    shiftId: optionalUuid,
    effectiveFrom: blankDate,
  })
  .superRefine((v, ctx) => {
    if (v.orgUnitId && !v.effectiveFrom) ctx.addIssue({ code: 'custom', path: ['effectiveFrom'], message: 'Choose the date the assignment starts' });
    if (v.shiftId && !v.orgUnitId) ctx.addIssue({ code: 'custom', path: ['orgUnitId'], message: 'Choose a station for this shift' });
  });

/** Roles to grant, for the whole department or only the member's station (and below). */
export const memberRolesStepSchema = z
  .object({
    roleIds: z.array(z.uuid()).max(20, 'Choose at most 20 roles').default([]),
    scope: z.enum(['department', 'station']).default('department'),
  });

export const memberCredentialRowSchema = z.object({
  typeId: z.uuid('Choose a credential type'),
  number: z.string().trim().max(60).optional().transform((v) => v || null),
  issuedOn: isoDate,
});

/** Credentials the member already holds; the expiry is always calculated from the type. */
export const memberCredentialsStepSchema = z.object({
  credentials: z.array(memberCredentialRowSchema).max(30, 'Add at most 30 credentials').default([]),
});

export const memberInviteStepSchema = z.object({
  sendInvite: z.boolean().default(false),
});

/** The whole add-member submission, as the server receives it. */
export const addMemberWizardSchema = z
  .object({
    identity: memberIdentityStepSchema,
    placement: memberPlacementStepSchema,
    roles: memberRolesStepSchema.default({ roleIds: [], scope: 'department' }),
    credentials: memberCredentialsStepSchema.default({ credentials: [] }),
    custom: z.record(z.string(), z.unknown()).default({}),
    invite: memberInviteStepSchema.default({ sendInvite: false }),
  })
  .superRefine((v, ctx) => {
    if (v.roles.scope === 'station' && v.roles.roleIds.length > 0 && !v.placement.orgUnitId)
      ctx.addIssue({ code: 'custom', path: ['roles', 'scope'], message: 'Choose a station first, or grant the roles department-wide' });
    if (v.invite.sendInvite && !v.identity.email)
      ctx.addIssue({ code: 'custom', path: ['invite', 'sendInvite'], message: 'Add an email address to send an invitation' });
  });
export type AddMemberWizardInput = z.infer<typeof addMemberWizardSchema>;

// Department setup -------------------------------------------------------------------------

/** Department name, time zone and the words the department uses. */
export const departmentBasicsStepSchema = z.object({
  name: labelSchema,
  timezone: timezoneSchema,
  terminology: z
    .partialRecord(z.enum(TERMINOLOGY_KEYS), z.string().trim().max(40))
    .default({}),
});

/** Modules to turn on ('admin' is always on). */
export const departmentModulesStepSchema = z.object({
  modules: z.array(z.enum(MODULE_KEYS)).default([]),
});

// Leave setup -------------------------------------------------------------------------------
// The leave setup steps embed the existing leave forms (they save as you go), so each step only
// checks that its section has what the next step needs. Counts come from the page's context.

const needs = (ok: boolean, message: string) =>
  z.looseObject({}).superRefine((_v, ctx) => {
    if (!ok) ctx.addIssue({ code: 'custom', path: [], message });
  });

/** Banks step: at least one active leave bank. */
export const leaveSetupBanksStepSchema = (activeBanks: number) => needs(activeBanks > 0, 'Add at least one leave bank');

/** Leave types step: at least one active leave type. */
export const leaveSetupTypesStepSchema = (activeTypes: number) => needs(activeTypes > 0, 'Add at least one leave type');

/** Policies step: every active bank has a saved draft or an approved accrual policy. */
export const leaveSetupPoliciesStepSchema = (banksWithoutPolicy: string[]) =>
  needs(banksWithoutPolicy.length === 0, `Save a policy for: ${banksWithoutPolicy.join(', ')}`);
