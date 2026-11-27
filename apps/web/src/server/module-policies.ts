import 'server-only';
import {
  DEFAULT_DOCUMENT_POLICY,
  custodyPolicySchema,
  documentPolicySchema,
  type CustodyPolicy,
  type DocumentPolicy,
} from '@soma/validators';
import type { Tx } from './db';

/**
 * Department policies saved by the module setup wizards (table `module_policies`, written only by
 * `app.save_module_policy`). Loaders return the saved policy, or the defaults when none is saved
 * (or the caller may not read it).
 */

export const DEFAULT_CUSTODY_POLICY: CustodyPolicy = {
  counts: { frequency: 'shift_change', locationKinds: ['drug_box'] },
  witness: { administer: false, transferToMember: true },
  seals: { drugBoxesSealed: true, checkSealOnCount: true },
};

type Loaded<T> = { policy: T; saved: boolean; version: number | null; updatedAt: Date | null };

async function load(tx: Tx, module: 'documents' | 'custody') {
  const [row] = await tx<{ data: unknown; version: number; updated_at: Date }[]>`
    select data, version, updated_at from module_policies where module = ${module}`;
  return row ?? null;
}

export async function loadDocumentPolicy(tx: Tx): Promise<Loaded<DocumentPolicy>> {
  const row = await load(tx, 'documents');
  const parsed = row ? documentPolicySchema.safeParse(row.data) : null;
  return parsed?.success
    ? { policy: parsed.data, saved: true, version: row!.version, updatedAt: row!.updated_at }
    : { policy: DEFAULT_DOCUMENT_POLICY, saved: false, version: null, updatedAt: null };
}

export async function loadCustodyPolicy(tx: Tx): Promise<Loaded<CustodyPolicy>> {
  const row = await load(tx, 'custody');
  const parsed = row ? custodyPolicySchema.safeParse(row.data) : null;
  return parsed?.success
    ? { policy: parsed.data, saved: true, version: row!.version, updatedAt: row!.updated_at }
    : { policy: DEFAULT_CUSTODY_POLICY, saved: false, version: null, updatedAt: null };
}

export async function saveModulePolicy(tx: Tx, module: 'documents' | 'custody', data: DocumentPolicy | CustodyPolicy): Promise<void> {
  await tx`select app.save_module_policy(${module}, ${tx.json(data as never)})`;
}

/** Plain-language summary of a reading audience, given name lookups. */
export function describeAudience(
  a: DocumentPolicy['ack']['audience'],
  names: { units: Map<string, string>; roles: Map<string, string>; ranks: Map<string, string>; shifts: Map<string, string> },
): string {
  if ('all' in a) return 'Everyone';
  const part = (ids: string[], m: Map<string, string>) => ids.map((id) => m.get(id) ?? 'unknown');
  const bits = [
    ...part(a.org_unit_ids, names.units),
    ...part(a.role_ids, names.roles),
    ...part(a.rank_ids, names.ranks),
    ...part(a.shift_ids, names.shifts),
  ];
  return bits.length ? bits.join(', ') : 'Nobody chosen';
}
