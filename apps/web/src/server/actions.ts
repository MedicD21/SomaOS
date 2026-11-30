import 'server-only';
import { revalidatePath } from 'next/cache';
import type { Permission } from '@soma/auth';
import type { RequestContext } from './context';
import { check, getRequestContext, hasAny, withCtxDb } from './context';
import type { Tx } from './db';
import { ActionError } from './errors';

export { ActionError };

export type ActionResult = { ok: boolean | null; message: string | null; fieldErrors?: Record<string, string> };
export const IDLE: ActionResult = { ok: null, message: null };

/** Maps database errors to messages a department admin can act on. */
const LEAVE_MESSAGES =
  /^(No scheduled shifts|insufficient balance|lead time:|not in your scope|the end date is before|that leave has already started|A seat was refilled|this request is already|a reason is required|unknown leave type|not a member of this department|explain the adjustment|enter a non-zero|leave limit:|an override reason|not allowed: overriding a leave limit)/i;

/** Plain-English messages raised by the asset, checklist and inventory functions. */
const INVENTORY_MESSAGES =
  /^(Enter a (name|quantity|change)|Unknown (or archived asset type|location|asset|item|parent|station|checklist|asset type|checklist item|asset field)|Missing required asset field|This asset|The asset is already|Choose a (status|location|new location)|Explain (why|the adjustment)|Add a note|Retire the asset|Answer (every|pass)|Enter (a number|text)|This checklist|Checklist items|Invalid checklist key|Not enough stock|Choose two different|That (item|location) is archived|Par must|Asset added|not allowed: (you cannot|inventory))/i;

/** Cabinets, kits, counts, supply requests, check schedules and maintenance (inventory depth). */
const INVENTORY_DEPTH_MESSAGES =
  /^(Enter a name for the (cabinet|kit type|maintenance type)|Every item needs a PAR|An item is listed twice|Contents must be|A cabinet is listed twice|Unknown (cabinet type|kit type|kit|or archived kit type|or retired unit|member|supply request|schedule|maintenance type|or archived asset type)|Assign the kit to|Enter the (kit's ID|seal number|new seal number)|The kit is already there|This kit (is archived|type is verified only)|The seal number does not match|Count every item|Enter how many are on hand|Use YYYY-MM-DD|Keep the (lot number|comment)|That item is not part of|Nothing to count|This unit does not carry|This supply request is already|Choose (filled or cancelled|how often|the day of the week|the month and day|how the schedule repeats|the date it was done|one of the options)|Add (at least one item|a comment for)|Enter every how many days|That date does not exist|Invalid key|not allowed: (department-wide inventory|you cannot (add kits|move this kit|archive this kit|inspect this kit|verify this kit|request supplies|close this supply)))/i;

const TIME_MESSAGES =
  /^(That pay period|That time entry|not allowed: you cannot|not allowed: pay\.manage|hours must be|unknown work type|choose the date|explain the time|explain why|unknown member|unknown time entry|unknown pay period|unknown leave bank|invalid pay period|that is not one of|that shift was not found|choose a shift|only upcoming|one of those shifts|that member has separated|only the member asked|this trade|that trade|only the members in|not in your scope|an override reason|overriding needs|that seat is not available|open shifts can only|the end must be after|only upcoming times|an open shift can be|explain the open shift|explain the cancellation|that open shift is|that seat is already filled|that seat and time is already|you are already scheduled|you already have a claim|only the member who claimed|this claim is|unknown open shift|unknown claim)/i;

/** Mandate lists: the functions word their own errors for people. */
const MANDATE_MESSAGES =
  /^(not allowed: department-wide scheduling\.mandate\.manage|unknown mandate list|That member (is already on|is not on|is not exempt|is already scheduled)|explain the (removal|new order|exemption|skip)|The new order must|Choose the date the member|Name the list|A list with that name|A mandated shift can be|keep the reason under|Only upcoming times can be mandated)/i;

/** Documents, readings and forms: the database functions word their own errors for people. */
const DOC_MESSAGES =
  /^(That document is archived|Upload the file first|That file is already used|Enter a |A folder cannot|Choose who|No active members|The due date|That version already|Only a (published|draft) version|That reading|You have already|A newer version|Type your full name|Draw your signature|Choose how to sign|This form must be signed|That form is not|You can only correct|That submission|A correction must|The form |Unknown (field|approval)|Answers must|Explain |Choose approve|unknown (form|submission|version|reading|document|folder)|not allowed: (documents|sog|forms)\.|not allowed: only the submitter|.+ is required$|.+ must (be|only|not)\b)/;

/** Controlled-substance custody: the functions word their own errors for people. */
const CUSTODY_MESSAGES =
  /^(Not enough on hand|That (lot|location|box|seal number|medication|discrepancy|witness request|member cannot witness|request)|This (request is already|witness request)|A witness is required|The witness (has not|must)|only the named witness|Use at most|Enter (a|the|an|your)|Choose two|Count every lot|Each (lot|line)|The counter and|Only a (drug box|quantity)|Unknown (lot|medication|witnessed action|discrepancy|witness request|stock location|location kind|member)|Missing details|Archive its lots|explain (the|why|what)|A member location|Only a member|not allowed: custody\.)/i;

/** Training: the functions word their own errors for people. */
const TRAINING_MESSAGES =
  /^(not allowed: (training\.|scheduling\.roster\.edit required to use|credentials\.manage required to award)|unknown (training|enrollment|audience|attendance)|explain why|choose when the requirement|That training |That requirement overlaps|Only a (draft|scheduled) session|That session|You are (already|not) signed|The session has not|The correction window|Only enrolled|Enter the hours attended|Add a note explaining|Hours cannot be more|The end must|The roster time|.+ did not complete the required hours|the expiry cannot|the audience must)/i;

/** Trade rules and trade no-shows: the functions word their own errors for people. */
const TRADE_RULE_MESSAGES = /^(Trade rules?: |No-show: |Choose shifts worked by two different members)/;

export function friendlyDbError(e: unknown): string {
  if (e instanceof ActionError) return e.message;
  const msg = e instanceof Error ? e.message : String(e);
  if (TRADE_RULE_MESSAGES.test(msg)) return msg;
  if (/org unit cycle/.test(msg)) return 'A unit cannot be moved under itself or one of its own sub-units.';
  if (/cannot grant permissions you do not hold/.test(msg)) return 'You can only grant roles whose permissions you hold department-wide yourself.';
  if (/cannot remove last admin/.test(msg)) return 'cannot remove last admin: the department must keep at least one department-wide admin.';
  if (/duplicate key/.test(msg)) return 'That key or name is already in use.';
  if (/member_assignments_no_overlap/.test(msg)) return 'That member already has a primary assignment for those dates.';
  if (/shift_assignments_seat_no_overlap/.test(msg)) return 'That seat is already filled for that time.';
  if (/shift_assignments_member_no_overlap/.test(msg)) return 'That member is already scheduled during that time.';
  if (/standing_seats_member_no_overlap/.test(msg)) return 'That member already has a regular seat for those dates.';
  if (/row-level security|permission denied/.test(msg)) return 'You do not have permission to make that change.';
  if (/unknown timezone/.test(msg)) return 'Unknown time zone.';
  if (/member_pay_rates_member_no_overlap/.test(msg)) return 'That rate overlaps another rate for the same member. Choose a later start date.';
  if (/leave_requests_member_no_overlap/.test(msg)) return 'You already have leave requested for some of those dates.';
  // The leave functions raise plain-English messages meant for people; pass them through.
  if (TIME_MESSAGES.test(msg) || MANDATE_MESSAGES.test(msg) || INVENTORY_MESSAGES.test(msg) || INVENTORY_DEPTH_MESSAGES.test(msg) || CUSTODY_MESSAGES.test(msg) || TRAINING_MESSAGES.test(msg) || /^Unknown leave bank/.test(msg)) return msg.charAt(0).toUpperCase() + msg.slice(1);
  if (LEAVE_MESSAGES.test(msg)) return msg.charAt(0).toUpperCase() + msg.slice(1);
  if (DOC_MESSAGES.test(msg)) return msg.charAt(0).toUpperCase() + msg.slice(1);
  if (/config_versions_no_overlap/.test(msg)) return 'That effective date overlaps another approved version.';
  console.error(e);
  return 'Something went wrong saving your change.';
}

/**
 * Runs an admin mutation: checks permission, runs fn as the signed-in user (RLS applies),
 * records an optional change reason for the audit log, and revalidates admin pages.
 */
export async function runAdmin(
  permission: Permission,
  form: FormData | null,
  fn: (tx: Tx, ctx: RequestContext) => Promise<string>,
): Promise<ActionResult> {
  const ctx = await getRequestContext();
  const decision = check(ctx, permission);
  if (!decision.allowed) return { ok: false, message: `Not allowed: ${decision.reason}` };
  try {
    const reason = form?.get('reason');
    const message = await withCtxDb(ctx, async (tx) => {
      if (typeof reason === 'string' && reason.trim()) await tx`select set_config('app.reason', ${reason.trim()}, true)`;
      return fn(tx, ctx);
    });
    revalidatePath('/', 'layout');
    return { ok: true, message };
  } catch (e) {
    return { ok: false, message: friendlyDbError(e) };
  }
}

/**
 * Like runAdmin, but the caller needs any one of several permissions in any scope; the database
 * functions decide whether the specific member or date is within the caller's scope.
 */
export async function runScoped(
  permissions: Permission[],
  fn: (tx: Tx, ctx: RequestContext) => Promise<string>,
): Promise<ActionResult> {
  const ctx = await getRequestContext();
  if (!permissions.some((p) => hasAny(ctx, p))) return { ok: false, message: 'Not allowed.' };
  try {
    const message = await withCtxDb(ctx, (tx) => fn(tx, ctx));
    revalidatePath('/', 'layout');
    return { ok: true, message };
  } catch (e) {
    return { ok: false, message: friendlyDbError(e) };
  }
}

export function zodFieldErrors(issues: { path: PropertyKey[]; message: string }[]): ActionResult {
  const fieldErrors: Record<string, string> = {};
  for (const i of issues) fieldErrors[i.path.join('.')] ??= i.message;
  return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors };
}
