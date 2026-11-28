import { ActionError } from '@/server/errors';

/** Messages the CE functions word for people (see 20261128000600_ce_renewal.sql). */
const CE_MESSAGES =
  /^(Rules must|Total hours|Add between|Add at least one|Unknown (component|topic|renewal profile)|unknown (renewal profile|class record|or archived credit bucket|credit bucket|override|or archived training course)|Component ".+" is listed|Topic ".+" is listed|Hours for|Topics must|Limits must|A limit needs|Format ".+" has|The limit for|The overflow component|Choose an active credential type|This profile belongs|That profile is archived|Only a draft can be approved|Choose when this version|Say where these hour|Fill in every hour|That date overlaps another approved|An approved profile version|Credit lines must|At most 20 credit|Credit hours must|You cannot change how your own CE|explain why|not allowed: (department-wide training\.attendance\.manage|training\.course\.manage))/;

/** Re-throw a database error as a message safe to show, when it is one of ours; otherwise leave it for friendlyDbError. */
export function ceError(e: unknown): unknown {
  const msg = e instanceof Error ? e.message : String(e);
  if (CE_MESSAGES.test(msg)) return new ActionError(msg.charAt(0).toUpperCase() + msg.slice(1));
  if (/ce_profiles_one_draft/.test(msg)) return new ActionError('This profile already has a draft; edit that draft instead.');
  if (/ce_buckets_tenant_id_key_key|ce_profiles_tenant_id_key_version_key/.test(msg)) return new ActionError('That key or name is already in use.');
  if (/delivery_format_check/.test(msg)) return new ActionError('Use letters, digits, - or _ for the delivery format.');
  return e;
}

/** Runs a CE database call and turns our own messages into ActionErrors. */
export async function ceCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw ceError(e);
  }
}
