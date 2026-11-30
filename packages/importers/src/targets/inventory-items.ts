import type { STOCK_CATEGORIES } from '@soma/validators';
import { itemSchema } from '@soma/validators';
import type { ImportTarget, RawRow, RowValues, Tx, Validated } from '../types';
import { blank, changedKeys, issuesToErrors, norm, snapshot } from '../util';

const COLUMNS = ['name', 'sku', 'category', 'unit'] as const;

const CATEGORY_WORDS: Record<string, (typeof STOCK_CATEGORIES)[number]> = {
  medical: 'medical', 'medical supply': 'medical', 'medical supplies': 'medical', ems: 'medical',
  'station supply': 'station_supply', 'station supplies': 'station_supply', station: 'station_supply',
  ppe: 'ppe', 'personal protective equipment': 'ppe', other: 'other',
};

function validate(raw: RawRow): Validated {
  const category = blank(raw.category) ? 'medical' : (CATEGORY_WORDS[norm(raw.category!).replace(/_/g, ' ')] ?? raw.category!.trim());
  const parsed = itemSchema.safeParse({
    name: raw.name ?? '',
    sku: raw.sku ?? '',
    category,
    unit: blank(raw.unit) ? 'each' : raw.unit,
  });
  if (!parsed.success) {
    const errors = issuesToErrors(parsed.error.issues).map((e) =>
      e.field === 'category' ? { ...e, message: 'Use medical, station supply, PPE or other' } : e);
    return { ok: false, errors };
  }
  const values: RowValues = { name: parsed.data.name };
  for (const k of ['sku', 'category', 'unit'] as const) if (!blank(raw[k])) values[k] = parsed.data[k];
  return { ok: true, values };
}

type Item = Record<string, unknown> & { id: string; archived: boolean };

async function find(tx: Tx, v: RowValues): Promise<{ ok: true; item: Item | null } | { ok: false; message: string }> {
  const cols = tx`id, name, sku, category, unit, archived_at is not null as archived`;
  if (typeof v.sku === 'string') {
    const [bySku] = await tx<Item[]>`select ${cols} from items where tenant_id = app.tenant_id() and sku = ${v.sku}`;
    if (bySku) return { ok: true, item: bySku };
  }
  const byName = await tx<Item[]>`
    select ${cols} from items where tenant_id = app.tenant_id() and lower(name) = lower(${v.name as string}) and archived_at is null limit 2`;
  if (byName.length > 1) return { ok: false, message: `More than one item is called ${v.name}. Add a SKU column.` };
  const item = byName[0] ?? null;
  // A name match with a different SKU is a different item.
  if (item && typeof v.sku === 'string' && item.sku && item.sku !== v.sku) return { ok: true, item: null };
  return { ok: true, item };
}

const itemTarget: ImportTarget = {
  key: 'inventory_items',
  label: 'Inventory items',
  description: 'Add supply items or update them (name, SKU, category, unit). Stock counts are not imported.',
  permission: 'inventory.stock.manage',
  module: 'inventory',
  matchHelp: 'A row updates the item with the same SKU, or else the same name; otherwise it adds an item.',
  fields: [
    { key: 'name', label: 'Item name', required: true, aliases: ['item', 'description', 'item name', 'part', 'part name', 'product'] },
    { key: 'sku', label: 'SKU', aliases: ['part number', 'part #', 'item number', 'item #', 'catalog number', 'product code', 'code'] },
    { key: 'category', label: 'Category', aliases: ['type', 'item type', 'category name'], hint: 'Medical, station supply, PPE or other. Blank means medical for new items.' },
    { key: 'unit', label: 'Unit', aliases: ['uom', 'unit of measure', 'units'], hint: 'Each, box, case… Blank means each for new items.' },
  ],

  loadRefs: async () => ({}),
  validate,
  fileKeys: (v) => [typeof v.sku === 'string' ? `sku ${v.sku}` : `item name ${String(v.name).toLowerCase()}`],

  async plan(tx, v) {
    const f = await find(tx, v);
    if (!f.ok) return { action: 'error', entityId: null, message: f.message };
    if (!f.item) return { action: 'create', entityId: null, message: null };
    if (f.item.archived) return { action: 'error', entityId: f.item.id, message: 'That SKU belongs to an archived item.' };
    const changed = changedKeys(f.item, v, COLUMNS);
    return changed.length
      ? { action: 'update', entityId: f.item.id, message: `Changes ${changed.join(', ')}` }
      : { action: 'skip', entityId: f.item.id, message: 'No changes' };
  },

  async write(tx, v) {
    const p = await itemTarget.plan(tx, v);
    if (p.action === 'error') throw new Error(p.message ?? 'Cannot import this row');
    if (p.action === 'skip') return { status: 'skipped', entityId: p.entityId, before: null, after: null, message: p.message };
    if (p.action === 'create') {
      // Same statement as the Items page (RLS: department-wide inventory.stock.manage).
      const [row] = await tx<Item[]>`
        insert into items (tenant_id, name, sku, category, unit)
        values (app.tenant_id(), ${v.name as string}, ${(v.sku ?? null) as string | null}, ${(v.category ?? 'medical') as string}, ${(v.unit ?? 'each') as string})
        returning id, name, sku, category, unit`;
      return { status: 'created', entityId: row!.id, before: null, after: snapshot(row!, COLUMNS), message: null };
    }
    const f = await find(tx, v);
    const cur = (f.ok ? f.item : null)!;
    const keys = changedKeys(cur, v, COLUMNS);
    const patch = Object.fromEntries(keys.map((k) => [k, v[k] ?? null]));
    await tx`update items set ${tx(patch, keys)} where id = ${cur.id} and tenant_id = app.tenant_id()`;
    return { status: 'updated', entityId: cur.id, before: snapshot(cur, keys), after: snapshot(patch, keys), message: p.message };
  },

  async undo(tx, row) {
    const [cur] = await tx<Item[]>`select id, name, sku, category, unit, archived_at is not null as archived from items where id = ${row.entityId} and tenant_id = app.tenant_id()`;
    if (!cur) return { status: 'undo_skipped', message: 'The item was not found.' };
    if (cur.archived) return { status: 'undo_skipped', message: 'Already archived.' };
    if (row.status === 'created') {
      await tx`update items set archived_at = now() where id = ${row.entityId} and tenant_id = app.tenant_id()`;
      return { status: 'undone', message: 'Item archived (items are never deleted).' };
    }
    const keys = Object.keys(row.after ?? {});
    if (changedKeys(cur, (row.after ?? {}) as RowValues, keys).length) return { status: 'undo_skipped', message: 'Changed again since the import; left as it is.' };
    const restore = Object.fromEntries(keys.map((k) => [k, (row.before ?? {})[k] ?? null]));
    await tx`update items set ${tx(restore, keys)} where id = ${row.entityId} and tenant_id = app.tenant_id()`;
    return { status: 'undone', message: 'Previous values restored.' };
  },
};

export default itemTarget;
