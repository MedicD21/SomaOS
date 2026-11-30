-- Generic CSV import (admin wizard at /admin/import; targets in packages/importers).
--
-- * import_templates - saved column mappings per target ("our NinthBrain export").
-- * import_batches   - one uploaded file: draft -> queued -> running -> committed | failed,
--                      then optionally undoing -> undone. A draft may be discarded.
-- * import_rows      - the file's rows (cells as uploaded), the planned action, and after the
--                      commit job the per-row result (status, record id, before/after values).
--
-- `permission` on every row is the target's permission, taken by the web server from the target
-- registry (never from the browser). Reading needs it; creating, queueing and undoing need it
-- department-wide. The rows are written to members, credentials, courses or items by the worker
-- AS THE USER who queued (or undid) the batch, so RLS, the SQL functions' scope checks and the
-- audit trigger apply to every record exactly as on the plain admin pages. Signed-in users have
-- no direct writes to these tables; nothing is ever deleted.

create table public.import_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  target text not null check (target ~ '^[a-z][a-z0-9_]{1,39}$'),
  permission text not null check (length(permission) between 3 and 80),
  name text not null check (length(trim(name)) between 1 and 80),
  mapping jsonb not null check (jsonb_typeof(mapping) = 'object' and octet_length(mapping::text) <= 32768),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  archived_at timestamptz,
  unique (tenant_id, id)
);
create unique index import_templates_name on public.import_templates (tenant_id, target, lower(trim(name))) where archived_at is null;

create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  target text not null check (target ~ '^[a-z][a-z0-9_]{1,39}$'),
  permission text not null check (length(permission) between 3 and 80),
  file_name text not null check (length(file_name) between 1 and 200),
  file_sha256 text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  headers text[] not null check (cardinality(headers) between 1 and 100),
  row_count int not null check (row_count between 1 and 5000),
  mapping jsonb not null default '{}' check (jsonb_typeof(mapping) = 'object'),
  template_id uuid,
  status text not null default 'draft'
    check (status in ('draft', 'discarded', 'queued', 'running', 'committed', 'failed', 'undoing', 'undone')),
  counts jsonb not null default '{}' check (jsonb_typeof(counts) = 'object'),
  error text,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  queued_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  undo_requested_by uuid references auth.users(id),
  undo_requested_at timestamptz,
  undone_at timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, template_id) references public.import_templates(tenant_id, id)
);
create index import_batches_recent on public.import_batches (tenant_id, created_at desc);

create table public.import_rows (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  batch_id uuid not null,
  permission text not null,
  row_number int not null check (row_number >= 1),
  cells jsonb not null check (jsonb_typeof(cells) = 'array'),
  planned text check (planned in ('create', 'update', 'skip', 'error')),
  data jsonb check (data is null or jsonb_typeof(data) = 'object'),
  status text not null default 'pending'
    check (status in ('pending', 'invalid', 'created', 'updated', 'skipped', 'failed', 'undone', 'undo_skipped')),
  entity_id uuid,
  before jsonb,
  after jsonb,
  message text check (message is null or length(message) <= 1000),
  processed_at timestamptz,
  unique (batch_id, row_number),
  foreign key (tenant_id, batch_id) references public.import_batches(tenant_id, id)
);
create index import_rows_batch on public.import_rows (batch_id, status, row_number);

revoke insert, update, delete, truncate on public.import_templates, public.import_batches, public.import_rows from authenticated, anon;
alter table public.import_templates enable row level security;
alter table public.import_batches enable row level security;
alter table public.import_rows enable row level security;

create policy tenant_read on public.import_templates for select to authenticated
  using (tenant_id = app.tenant_id() and app.has_permission(permission));
create policy tenant_read on public.import_batches for select to authenticated
  using (tenant_id = app.tenant_id() and app.has_permission(permission));
create policy tenant_read on public.import_rows for select to authenticated
  using (tenant_id = app.tenant_id() and app.has_permission(permission));

-- Templates and batches are audited. import_rows is itself the per-row log of an import (and every
-- record it writes is audited on its own table), so it is not copied into audit_log row by row.
create trigger audit after insert or update or delete on public.import_templates
  for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.import_batches
  for each row execute function app.audit_trigger();

-- Shared checks -----------------------------------------------------------------------------

create or replace function app.import_require(p_target text, p_permission text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if app.tenant_id() is null then raise exception 'not allowed: no active department'; end if;
  if p_target is null or p_target !~ '^[a-z][a-z0-9_]{1,39}$' then raise exception 'unknown import target'; end if;
  if p_permission is null or not app.has_permission_dept(p_permission) then
    raise exception 'not allowed: department-wide % required to import', coalesce(p_permission, 'permission');
  end if;
end $$;
revoke execute on function app.import_require(text, text) from public, anon, authenticated;

-- The caller's batch, locked, after the permission check.
create or replace function app.import_batch_for_update(p_batch uuid) returns public.import_batches
language plpgsql security definer set search_path = '' as $$
declare v public.import_batches;
begin
  select * into v from public.import_batches where id = p_batch and tenant_id = app.tenant_id() for update;
  if v.id is null then raise exception 'unknown import'; end if;
  perform app.import_require(v.target, v.permission);
  return v;
end $$;
revoke execute on function app.import_batch_for_update(uuid) from public, anon, authenticated;

-- Uploading ---------------------------------------------------------------------------------

-- Stores an uploaded, already-parsed file as a draft. p_rows is a JSON array of rows, each an
-- array of cell strings in header order.
create or replace function app.create_import_draft(
  p_target text, p_permission text, p_file_name text, p_sha256 text, p_headers text[], p_rows jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_count int;
begin
  perform app.import_require(p_target, p_permission);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'the file has no rows'; end if;
  v_count := jsonb_array_length(p_rows);
  if v_count < 1 then raise exception 'the file has no rows'; end if;
  if v_count > 5000 then raise exception 'import at most 5000 rows at a time'; end if;
  if octet_length(p_rows::text) > 8388608 then raise exception 'the file is too large'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r
             where jsonb_typeof(r) <> 'array' or jsonb_array_length(r) <> cardinality(p_headers)
                or exists (select 1 from jsonb_array_elements(r) c where jsonb_typeof(c) <> 'string')) then
    raise exception 'every row needs one text cell per column';
  end if;

  insert into public.import_batches (tenant_id, target, permission, file_name, file_sha256, headers, row_count)
  values (app.tenant_id(), p_target, p_permission, left(trim(p_file_name), 200), p_sha256, p_headers, v_count)
  returning id into v_id;
  insert into public.import_rows (tenant_id, batch_id, permission, row_number, cells)
  select app.tenant_id(), v_id, p_permission, n::int, r
  from jsonb_array_elements(p_rows) with ordinality as e(r, n);
  return v_id;
end $$;
revoke execute on function app.create_import_draft(text, text, text, text, text[], jsonb) from public, anon;
grant execute on function app.create_import_draft(text, text, text, text, text[], jsonb) to authenticated;

-- A draft the author no longer wants (kept, marked discarded).
create or replace function app.discard_import_draft(p_batch uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.import_batches;
begin
  v := app.import_batch_for_update(p_batch);
  if v.status <> 'draft' then raise exception 'only a draft import can be discarded'; end if;
  if v.created_by is distinct from auth.uid() then raise exception 'not allowed: only the person who uploaded the file can discard it'; end if;
  update public.import_batches set status = 'discarded', finished_at = clock_timestamp() where id = v.id;
end $$;
revoke execute on function app.discard_import_draft(uuid) from public, anon;
grant execute on function app.discard_import_draft(uuid) to authenticated;

-- Committing --------------------------------------------------------------------------------

-- Records the mapping and the validated plan for every row, then queues the commit job. p_plan is
-- an array of {row, planned, data, message}, one per row. Idempotent: queueing a batch that is
-- already queued, running or committed changes nothing and returns its status.
create or replace function app.queue_import_batch(p_batch uuid, p_mapping jsonb, p_template uuid, p_plan jsonb)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v public.import_batches;
  v_ok int;
begin
  v := app.import_batch_for_update(p_batch);
  if v.status in ('queued', 'running', 'committed') then return v.status; end if;
  if v.status <> 'draft' then raise exception 'that import can no longer be started'; end if;
  if v.created_by is distinct from auth.uid() then raise exception 'not allowed: only the person who uploaded the file can start the import'; end if;
  if p_mapping is null or jsonb_typeof(p_mapping) <> 'object' then raise exception 'choose how the columns map to fields'; end if;
  if p_template is not null and not exists (select 1 from public.import_templates t where t.id = p_template and t.tenant_id = v.tenant_id and t.target = v.target) then
    raise exception 'unknown import template';
  end if;
  if p_plan is null or jsonb_typeof(p_plan) <> 'array' then raise exception 'the import plan is missing'; end if;

  create temporary table if not exists pg_temp.import_plan (row_number int, planned text, data jsonb, message text) on commit drop;
  truncate pg_temp.import_plan;
  insert into pg_temp.import_plan
  select x.row, x.planned, x.data, left(x.message, 1000)
  from jsonb_to_recordset(p_plan) as x("row" int, planned text, data jsonb, message text);

  if (select count(*) from pg_temp.import_plan) <> v.row_count
     or (select count(distinct row_number) from pg_temp.import_plan) <> v.row_count
     or exists (select 1 from pg_temp.import_plan where row_number is null or row_number < 1 or row_number > v.row_count
                  or planned is null or planned not in ('create', 'update', 'skip', 'error')
                  or (planned <> 'error' and (data is null or jsonb_typeof(data) <> 'object'))) then
    raise exception 'the import plan does not match the file';
  end if;

  update public.import_rows r
  set planned = p.planned,
      data = case when p.planned = 'error' then null else p.data end,
      message = p.message,
      status = case when p.planned = 'error' then 'invalid' else 'pending' end
  from pg_temp.import_plan p
  where r.batch_id = v.id and r.row_number = p.row_number;

  select count(*) into v_ok from public.import_rows where batch_id = v.id and status = 'pending';
  update public.import_batches
  set mapping = p_mapping, template_id = p_template, status = 'queued', queued_at = clock_timestamp(),
      counts = (select jsonb_object_agg(planned, n) from (select planned, count(*) n from pg_temp.import_plan group by planned) c)
  where id = v.id;
  insert into public.jobs (tenant_id, kind, payload) values (v.tenant_id, 'csv-import', jsonb_build_object('batch_id', v.id));
  return 'queued';
end $$;
revoke execute on function app.queue_import_batch(uuid, jsonb, uuid, jsonb) from public, anon;
grant execute on function app.queue_import_batch(uuid, jsonb, uuid, jsonb) to authenticated;

-- Undo --------------------------------------------------------------------------------------

-- Queues reversing a finished import: the worker archives what it created and restores what it
-- changed, as the person asking, where that is still safe. Idempotent while undoing.
create or replace function app.request_import_undo(p_batch uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v public.import_batches;
begin
  v := app.import_batch_for_update(p_batch);
  if v.status in ('undoing', 'undone') then return v.status; end if;
  if v.status not in ('committed', 'failed') then raise exception 'only a finished import can be undone'; end if;
  update public.import_batches
  set status = 'undoing', undo_requested_by = auth.uid(), undo_requested_at = clock_timestamp()
  where id = v.id;
  insert into public.jobs (tenant_id, kind, payload) values (v.tenant_id, 'csv-import-undo', jsonb_build_object('batch_id', v.id));
  return 'undoing';
end $$;
revoke execute on function app.request_import_undo(uuid) from public, anon;
grant execute on function app.request_import_undo(uuid) to authenticated;

-- Templates ---------------------------------------------------------------------------------

-- Saves a mapping under a name; saving the same name again replaces that template's mapping.
create or replace function app.save_import_template(p_target text, p_permission text, p_name text, p_mapping jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform app.import_require(p_target, p_permission);
  if length(trim(coalesce(p_name, ''))) not between 1 and 80 then raise exception 'name the template (up to 80 characters)'; end if;
  if p_mapping is null or jsonb_typeof(p_mapping) <> 'object' or exists (
       select 1 from jsonb_each(p_mapping) e where jsonb_typeof(e.value) <> 'string') then
    raise exception 'the mapping must pair column names with field keys';
  end if;
  update public.import_templates set mapping = p_mapping, permission = p_permission, updated_at = clock_timestamp()
  where tenant_id = app.tenant_id() and target = p_target and lower(trim(name)) = lower(trim(p_name)) and archived_at is null
  returning id into v_id;
  if v_id is null then
    insert into public.import_templates (tenant_id, target, permission, name, mapping)
    values (app.tenant_id(), p_target, p_permission, trim(p_name), p_mapping) returning id into v_id;
  end if;
  return v_id;
end $$;
revoke execute on function app.save_import_template(text, text, text, jsonb) from public, anon;
grant execute on function app.save_import_template(text, text, text, jsonb) to authenticated;

create or replace function app.archive_import_template(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.import_templates;
begin
  select * into v from public.import_templates where id = p_id and tenant_id = app.tenant_id() and archived_at is null for update;
  if v.id is null then raise exception 'unknown import template'; end if;
  perform app.import_require(v.target, v.permission);
  update public.import_templates set archived_at = clock_timestamp() where id = v.id;
end $$;
revoke execute on function app.archive_import_template(uuid) from public, anon;
grant execute on function app.archive_import_template(uuid) to authenticated;
