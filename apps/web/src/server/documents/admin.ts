import 'server-only';
import type { Tx } from '@/server/db';

export type Opt = { value: string; label: string };

/** Choices for audiences: stations and units, roles, ranks and shifts (bounded lists, RLS applies). */
export async function loadAudienceChoices(tx: Tx): Promise<{ units: Opt[]; roles: Opt[]; ranks: Opt[]; shifts: Opt[] }> {
  const [units, roles, ranks, shifts] = await Promise.all([
    tx<{ value: string; label: string }[]>`select id as value, name as label from org_units where status = 'active' order by path limit 500`,
    tx<{ value: string; label: string }[]>`select id as value, label from roles order by label limit 200`,
    tx<{ value: string; label: string }[]>`select id as value, label from ranks order by sort limit 200`,
    tx<{ value: string; label: string }[]>`select id as value, label from shifts order by sort, label limit 100`,
  ]);
  return { units: [...units], roles: [...roles], ranks: [...ranks], shifts: [...shifts] };
}

export type FolderRow = { id: string; parentId: string | null; name: string; path: string; viewPermission: string | null };

/** Folders with their full path ("Policies / HR"), in tree order. */
export async function loadFolderTree(tx: Tx): Promise<FolderRow[]> {
  const rows = await tx<{ id: string; parentId: string | null; name: string; viewPermission: string | null }[]>`
    select id, parent_id as "parentId", name, view_permission as "viewPermission"
    from document_folders where archived_at is null order by lower(name) limit 1000`;
  const out: FolderRow[] = [];
  const walk = (parent: string | null, prefix: string) => {
    for (const f of rows.filter((r) => r.parentId === parent)) {
      out.push({ ...f, path: `${prefix}${f.name}` });
      walk(f.id, `${prefix}${f.name} / `);
    }
  };
  walk(null, '');
  return out;
}

export type DocRow = { id: string; title: string; kind: string; number: string | null; folder: string; requiresAck: boolean; latestLabel: string | null; versions: number };

/** Documents that are not archived, with their latest version label (for "new version of"). */
export async function loadDocumentsForPublish(tx: Tx): Promise<DocRow[]> {
  const rows = await tx<DocRow[]>`
    select d.id, d.title, d.kind, d.number, f.name as folder, d.requires_ack as "requiresAck",
           (select v.label from document_versions v where v.document_id = d.id order by v.version_no desc limit 1) as "latestLabel",
           (select count(*)::int from document_versions v where v.document_id = d.id) as versions
    from documents d join document_folders f on f.id = d.folder_id
    where d.archived_at is null
    order by coalesce(d.number, ''), lower(d.title) limit 1000`;
  return [...rows];
}

export type SogRow = {
  id: string;
  title: string;
  kind: string;
  number: string | null;
  label: string | null;
  effectiveFrom: string | null;
  drafts: number;
  assigned: number;
  acknowledged: number;
  dueOn: string | null;
};

/** SOGs and policies with their published version and the open reading's progress. */
export async function loadSogOverview(tx: Tx): Promise<SogRow[]> {
  const rows = await tx<SogRow[]>`
    select d.id, d.title, d.kind, d.number, v.label, v.effective_from::text as "effectiveFrom",
           (select count(*)::int from document_versions x where x.document_id = d.id and x.status = 'draft') as drafts,
           coalesce(r.assigned, 0) as assigned, coalesce(r.acknowledged, 0) as acknowledged, r.due_on as "dueOn"
    from documents d
    left join document_versions v on v.document_id = d.id and v.status = 'published'
    left join lateral (
      select rr.due_on::text as due_on,
             (select count(*)::int from reading_assignees a where a.reading_id = rr.id) as assigned,
             (select count(*)::int from acknowledgements k where k.reading_id = rr.id) as acknowledged
      from required_readings rr where rr.document_id = d.id and rr.closed_at is null
      order by rr.created_at desc limit 1
    ) r on true
    where d.archived_at is null and d.kind in ('sog', 'policy')
    order by coalesce(d.number, ''), lower(d.title) limit 1000`;
  return [...rows];
}
