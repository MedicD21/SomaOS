import postgres from 'postgres';
import { importTarget, planRows, validateRows, type ImportTarget, type Mapping, type Tx } from '@soma/importers';
import { afterAll, describe, expect, it } from 'vitest';
import { runCsvImport, runCsvImportUndo } from '../../src/jobs/csv-import';

const sql = postgres(process.env.SOMA_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', { onnotice: () => undefined });
afterAll(async () => {
  await sql.end();
});

const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** A department with an admin holding `perms` department-wide (committed: the job uses its own transactions). */
async function department(perms: string[], modules = ['admin', 'training', 'inventory']) {
  const [t] = await sql`insert into tenants (name, slug, timezone, department_type) values ('Import Test', ${`imp-${uid()}`}, 'America/Chicago', 'career') returning id`;
  const tenant = t!.id as string;
  await sql`insert into tenant_settings (tenant_id, enabled_modules) values (${tenant}, ${modules})`;
  const [u] = await sql`
    insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`imp-${uid()}@test.local`}, '{}', '{}', now(), now())
    returning id`;
  const user = u!.id as string;
  await sql`insert into memberships (tenant_id, user_id, status) values (${tenant}, ${user}, 'active')`;
  const [m] = await sql`insert into members (tenant_id, user_id, first_name, last_name, employment_type) values (${tenant}, ${user}, 'Ada', 'Admin', 'career_full_time') returning id`;
  const [r] = await sql`insert into roles (tenant_id, key, label) values (${tenant}, 'importer', 'Importer') returning id`;
  for (const p of perms) await sql`insert into role_permissions (tenant_id, role_id, permission) values (${tenant}, ${r!.id}, ${p})`;
  const [g] = await sql`insert into role_grants (tenant_id, member_id, role_id, scope_kind, valid) values (${tenant}, ${m!.id}, ${r!.id}, 'department', '[2020-01-01,)') returning id`;
  return { tenant, user, grant: g!.id as string };
}

type Dept = Awaited<ReturnType<typeof department>>;

/** What the web server does for the wizard: upload a draft, validate, dry-run and queue — as the user. */
async function stage(d: Dept, targetKey: string, headers: string[], rows: string[][], mapping: Mapping): Promise<string> {
  const target = importTarget(targetKey) as ImportTarget;
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: d.user, tenant_id: d.tenant, role: 'authenticated' })}, true)`;
    await tx`set local role authenticated`;
    const [b] = await tx`select app.create_import_draft(${targetKey}, ${target.permission}, 'file.csv', ${'b'.repeat(64)}, ${headers}::text[], ${tx.json(rows)}) as id`;
    const checks = validateRows(target, headers, rows, mapping, await target.loadRefs(tx as Tx));
    const plan = await planRows(tx as Tx, target, checks);
    await tx`select app.queue_import_batch(${b!.id}::uuid, ${tx.json(mapping)}, null,
      ${tx.json(plan.map((p) => ({ row: p.row, planned: p.planned, data: p.values, message: p.message })) as never)})`;
    return b!.id as string;
  }) as Promise<string>;
}

async function undo(d: Dept, batch: string) {
  await sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: d.user, tenant_id: d.tenant, role: 'authenticated' })}, true)`;
    await tx`set local role authenticated`;
    await tx`select app.request_import_undo(${batch}::uuid)`;
  });
  await runCsvImportUndo(sql, { batch_id: batch });
}

const results = (batch: string) =>
  sql<{ row_number: number; status: string; message: string | null }[]>`
    select row_number, status, message from import_rows where batch_id = ${batch} order by row_number`;
const batchRow = async (batch: string) => (await sql`select status, counts, error from import_batches where id = ${batch}`)[0]!;

const MEMBER_MAP = { First: 'firstName', Last: 'lastName', Emp: 'employeeNumber', Email: 'email', Phone: 'phone' };
const MEMBER_HEADERS = ['First', 'Last', 'Emp', 'Email', 'Phone'];

describe('csv-import job: members', () => {
  it('creates and updates as the user, records each row, is idempotent, and audits as the user', async () => {
    const d = await department(['admin.members.manage']);
    await sql`insert into members (tenant_id, first_name, last_name, employee_number, email, employment_type)
              values (${d.tenant}, 'Old', 'Name', 'E2', 'old@x.test', 'volunteer')`;
    const batch = await stage(d, 'members', MEMBER_HEADERS, [
      ['Ana', 'Diaz', 'E1', 'ana@x.test', '555-0100'],
      ['Bob', 'Name', 'E2', '', ''],                // updates E2's first name; blank cells erase nothing
      ['', 'Missing', 'E3', '', ''],                // invalid: first name required
    ], MEMBER_MAP);
    await runCsvImport(sql, { batch_id: batch });
    expect((await results(batch)).map((r) => r.status)).toEqual(['created', 'updated', 'invalid']);
    expect(await batchRow(batch)).toMatchObject({ status: 'committed', counts: { created: 1, updated: 1, invalid: 1 } });
    const people = await sql`select first_name, email, employment_type from members where tenant_id = ${d.tenant} and employee_number in ('E1','E2') order by employee_number`;
    expect(people).toEqual([
      { first_name: 'Ana', email: 'ana@x.test', employment_type: 'other' },
      { first_name: 'Bob', email: 'old@x.test', employment_type: 'volunteer' },
    ]);
    const [audit] = await sql`select actor_user_id, reason from audit_log where tenant_id = ${d.tenant} and table_name = 'members' and action = 'insert' and after->>'employee_number' = 'E1'`;
    expect(audit).toMatchObject({ actor_user_id: d.user, reason: 'CSV import: file.csv' });

    // Running the job again (a retry) touches nothing.
    await sql`update import_batches set status = 'queued' where id = ${batch}`;
    await runCsvImport(sql, { batch_id: batch });
    expect(await sql`select 1 from members where tenant_id = ${d.tenant} and employee_number = 'E1'`).toHaveLength(1);

    // Undo: the created member is separated (never deleted), the update is reversed.
    await undo(d, batch);
    expect((await results(batch)).map((r) => r.status)).toEqual(['undone', 'undone', 'invalid']);
    const after = await sql`select first_name, status from members where tenant_id = ${d.tenant} and employee_number in ('E1','E2') order by employee_number`;
    expect(after).toEqual([{ first_name: 'Ana', status: 'separated' }, { first_name: 'Old', status: 'active' }]);
    expect((await batchRow(batch)).status).toBe('undone');
  });

  it('leaves a record that changed again since the import when undoing', async () => {
    const d = await department(['admin.members.manage']);
    await sql`insert into members (tenant_id, first_name, last_name, employee_number, employment_type) values (${d.tenant}, 'Old', 'Name', 'E9', 'other')`;
    const batch = await stage(d, 'members', MEMBER_HEADERS, [['New', 'Name', 'E9', '', '']], MEMBER_MAP);
    await runCsvImport(sql, { batch_id: batch });
    await sql`update members set first_name = 'Edited' where tenant_id = ${d.tenant} and employee_number = 'E9'`;
    await undo(d, batch);
    expect((await results(batch))[0]).toMatchObject({ status: 'undo_skipped', message: 'Changed again since the import; left as it is.' });
    expect((await sql`select first_name from members where tenant_id = ${d.tenant} and employee_number = 'E9'`)[0]!.first_name).toBe('Edited');
  });

  it('stops when the user no longer holds the permission department-wide', async () => {
    const d = await department(['admin.members.manage']);
    const batch = await stage(d, 'members', MEMBER_HEADERS, [['A', 'B', 'X1', '', ''], ['C', 'D', 'X2', '', '']], MEMBER_MAP);
    await sql`update role_grants set valid = tstzrange(lower(valid), now()) where id = ${d.grant}`;
    await runCsvImport(sql, { batch_id: batch });
    expect((await results(batch)).map((r) => r.status)).toEqual(['failed', 'failed']);
    expect((await batchRow(batch)).status).toBe('failed');
    expect(await sql`select 1 from members where tenant_id = ${d.tenant} and employee_number in ('X1', 'X2')`).toHaveLength(0);
  });
});

describe('csv-import job: other targets', () => {
  it('credentials: calculates expiry, skips a repeat, and undo revokes', async () => {
    const d = await department(['admin.members.manage', 'credentials.manage', 'credentials.view']);
    await sql`insert into members (tenant_id, first_name, last_name, employee_number, employment_type) values (${d.tenant}, 'Cy', 'Medic', 'C1', 'other')`;
    await sql`insert into credential_types (tenant_id, key, label, validity) values (${d.tenant}, 'emt', 'EMT', ${sql.json({ kind: 'months', months: 24 })})`;
    const map = { Emp: 'employeeNumber', Cert: 'type', Issued: 'issuedOn' };
    const batch = await stage(d, 'credentials', ['Emp', 'Cert', 'Issued'], [['C1', 'EMT', '1/15/2025'], ['C404', 'EMT', '2025-01-15']], map);
    await runCsvImport(sql, { batch_id: batch });
    expect((await results(batch)).map((r) => `${r.status} ${r.message}`)).toEqual(['created Expires 2027-01-15', expect.stringMatching(/^invalid No member/)]);
    expect(await sql`select issued_on::text, expires_on::text, status from member_credentials where tenant_id = ${d.tenant}`).toEqual([
      { issued_on: '2025-01-15', expires_on: '2027-01-15', status: 'active' },
    ]);
    const again = await stage(d, 'credentials', ['Emp', 'Cert', 'Issued'], [['C1', 'EMT', '2025-01-15']], map);
    await runCsvImport(sql, { batch_id: again });
    expect((await results(again))[0]!.status).toBe('skipped');
    await undo(d, batch);
    expect((await sql`select status from member_credentials where tenant_id = ${d.tenant}`)[0]!.status).toBe('revoked');
  });

  it('training courses go through app.save_training_course, and undo archives', async () => {
    const d = await department(['training.course.manage']);
    await sql`insert into training_categories (tenant_id, key, label) values (${d.tenant}, 'ems', 'EMS')`;
    const batch = await stage(d, 'training_courses', ['Course', 'Category', 'Hours'], [['CPR Renewal', 'EMS', '4']],
      { Course: 'label', Category: 'category', Hours: 'defaultHours' });
    await runCsvImport(sql, { batch_id: batch });
    expect(await sql`select key, default_hours::text from training_courses where tenant_id = ${d.tenant}`).toEqual([{ key: 'cpr_renewal', default_hours: '4.00' }]);
    await undo(d, batch);
    expect((await sql`select archived_at is not null as a from training_courses where tenant_id = ${d.tenant}`)[0]!.a).toBe(true);
  });

  it('inventory items: create, update by SKU, and undo archives or restores', async () => {
    const d = await department(['inventory.stock.manage']);
    await sql`insert into items (tenant_id, name, sku, unit) values (${d.tenant}, 'Gauze', 'G1', 'each')`;
    const batch = await stage(d, 'inventory_items', ['Item', 'SKU', 'UOM'], [['Gauze 4x4', 'G1', 'box'], ['Gloves', 'GL', '']],
      { Item: 'name', SKU: 'sku', UOM: 'unit' });
    await runCsvImport(sql, { batch_id: batch });
    expect(await sql`select name, sku, unit from items where tenant_id = ${d.tenant} order by sku`).toEqual([
      { name: 'Gauze 4x4', sku: 'G1', unit: 'box' }, { name: 'Gloves', sku: 'GL', unit: 'each' },
    ]);
    await undo(d, batch);
    expect(await sql`select name, unit, archived_at is not null as archived from items where tenant_id = ${d.tenant} order by sku`).toEqual([
      { name: 'Gauze', unit: 'each', archived: false }, { name: 'Gloves', unit: 'each', archived: true },
    ]);
  });
});
