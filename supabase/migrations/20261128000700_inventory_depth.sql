-- Inventory and asset depth (generic, configured per department):
--   * cabinet types with PAR, assigned to unit types (asset types); cabinet checks record on hand, expiry and lot;
--   * kit types with contents and PAR; kits assigned to a unit or a person; kit inspect and verify;
--   * shortfalls (below PAR) become supply requests;
--   * multiple-choice checklist items (options marked pass / warn / fail, optional "requires comment");
--   * checklist schedules per unit type (daily, weekly on a day, on demand) and a "checks due" view;
--   * maintenance types and preventive-maintenance schedules per asset type, with a due / overdue view;
--   * a reorder view for supply rooms (par_levels.min = reorder at, par_levels.par = order up to).
-- Configuration tables are readable department-wide and written only through the functions below.
-- Counts, count lines, kit events and supply request lines are append-only.

-- Helpers ---------------------------------------------------------------------------------------------

create or replace function app.inv_require_dept(p_perm text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.has_permission_dept(p_perm) then raise exception 'not allowed: department-wide % required', p_perm; end if;
end $$;
revoke execute on function app.inv_require_dept(text) from public, anon, authenticated;

-- Contents lines: [{ "item": uuid, "par": number > 0, "sort": int? }]
create or replace function app.inv_check_contents(p_lines jsonb) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_line jsonb; v_seen uuid[] := '{}'; v_item uuid;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) > 500 then
    raise exception 'Contents must be a list of up to 500 items';
  end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(v_line -> 'par') is distinct from 'number' or (v_line ->> 'par')::numeric <= 0 then
      raise exception 'Every item needs a PAR above zero';
    end if;
    v_item := (v_line ->> 'item')::uuid;
    if not exists (select 1 from public.items i where i.id = v_item and i.tenant_id = app.tenant_id() and i.archived_at is null) then
      raise exception 'Unknown item';
    end if;
    if v_item = any (v_seen) then raise exception 'An item is listed twice'; end if;
    v_seen := v_seen || v_item;
  end loop;
end $$;
revoke execute on function app.inv_check_contents(jsonb) from public, anon, authenticated;

-- Supply requests (created from shortfalls or by hand) ------------------------------------------------

create table public.supply_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source text not null check (source in ('cabinet_check', 'kit_inspection', 'manual')),
  asset_id uuid,
  kit_id uuid,
  org_unit_id uuid,
  requested_by uuid not null,
  requested_at timestamptz not null default clock_timestamp(),
  status text not null default 'open' check (status in ('open', 'filled', 'cancelled')),
  closed_at timestamptz,
  closed_by uuid,
  note text check (note is null or length(note) <= 500),
  close_note text,
  unique (tenant_id, id),
  check ((status = 'open') = (closed_at is null)),
  foreign key (tenant_id, asset_id) references public.assets(tenant_id, id),
  foreign key (tenant_id, org_unit_id) references public.org_units(tenant_id, id),
  foreign key (tenant_id, requested_by) references public.members(tenant_id, id),
  foreign key (tenant_id, closed_by) references public.members(tenant_id, id)
);
create index supply_requests_open_idx on public.supply_requests (tenant_id, status, requested_at desc);

create table public.supply_request_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  request_id uuid not null,
  item_id uuid not null,
  quantity numeric(12,3) not null check (quantity > 0),
  foreign key (tenant_id, request_id) references public.supply_requests(tenant_id, id),
  foreign key (tenant_id, item_id) references public.items(tenant_id, id)
);
create index supply_request_lines_req_idx on public.supply_request_lines (tenant_id, request_id);

-- Cabinets ----------------------------------------------------------------------------------------------

create table public.cabinet_types (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(label) between 1 and 120),
  archived_at timestamptz,
  unique (tenant_id, key),
  unique (tenant_id, id)
);

create table public.cabinet_type_items (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  cabinet_type_id uuid not null,
  item_id uuid not null,
  par numeric(12,3) not null check (par > 0),
  sort int not null default 0,
  archived_at timestamptz,
  primary key (cabinet_type_id, item_id),
  foreign key (tenant_id, cabinet_type_id) references public.cabinet_types(tenant_id, id),
  foreign key (tenant_id, item_id) references public.items(tenant_id, id)
);

-- Which cabinets a unit type (an asset type) carries.
create table public.unit_type_cabinets (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  asset_type_id uuid not null,
  cabinet_type_id uuid not null,
  sort int not null default 0,
  archived_at timestamptz,
  primary key (asset_type_id, cabinet_type_id),
  foreign key (tenant_id, asset_type_id) references public.asset_types(tenant_id, id),
  foreign key (tenant_id, cabinet_type_id) references public.cabinet_types(tenant_id, id)
);

-- Kits --------------------------------------------------------------------------------------------------

create table public.kit_types (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(label) between 1 and 120),
  track_id boolean not null default false,
  require_seal boolean not null default false,
  inspect boolean not null default true,
  archived_at timestamptz,
  unique (tenant_id, key),
  unique (tenant_id, id)
);

create table public.kit_type_items (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kit_type_id uuid not null,
  item_id uuid not null,
  par numeric(12,3) not null check (par > 0),
  sort int not null default 0,
  archived_at timestamptz,
  primary key (kit_type_id, item_id),
  foreign key (tenant_id, kit_type_id) references public.kit_types(tenant_id, id),
  foreign key (tenant_id, item_id) references public.items(tenant_id, id)
);

create table public.kits (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kit_type_id uuid not null,
  identifier text check (identifier is null or length(identifier) between 1 and 80),
  asset_id uuid,
  member_id uuid,
  seal_number text check (seal_number is null or length(seal_number) between 1 and 80),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (tenant_id, id),
  check (asset_id is null or member_id is null),
  foreign key (tenant_id, kit_type_id) references public.kit_types(tenant_id, id),
  foreign key (tenant_id, asset_id) references public.assets(tenant_id, id),
  foreign key (tenant_id, member_id) references public.members(tenant_id, id)
);
create unique index kits_identifier_key on public.kits (tenant_id, kit_type_id, identifier) where identifier is not null;
create index kits_asset_idx on public.kits (tenant_id, asset_id);

alter table public.supply_requests add foreign key (tenant_id, kit_id) references public.kits(tenant_id, id);

create table public.kit_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kit_id uuid not null,
  kind text not null check (kind in ('created', 'assigned', 'inspected', 'verified', 'archived')),
  occurred_at timestamptz not null default clock_timestamp(),
  performed_by uuid not null,
  asset_id uuid,
  member_id uuid,
  seal_number text,
  note text,
  data jsonb not null default '{}',
  foreign key (tenant_id, kit_id) references public.kits(tenant_id, id),
  foreign key (tenant_id, performed_by) references public.members(tenant_id, id)
);
create index kit_events_kit_idx on public.kit_events (tenant_id, kit_id, occurred_at desc);

-- Counts (cabinet checks and kit inspections) -----------------------------------------------------------

create table public.stock_counts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('cabinet', 'kit')),
  asset_id uuid,
  cabinet_type_id uuid,
  kit_id uuid,
  org_unit_id uuid,
  performed_by uuid not null,
  performed_at timestamptz not null default clock_timestamp(),
  seal_number text,
  short_count int not null default 0 check (short_count >= 0),
  supply_request_id uuid,
  note text,
  unique (tenant_id, id),
  check ((kind = 'cabinet' and asset_id is not null and cabinet_type_id is not null and kit_id is null)
      or (kind = 'kit' and kit_id is not null and cabinet_type_id is null)),
  foreign key (tenant_id, asset_id) references public.assets(tenant_id, id),
  foreign key (tenant_id, cabinet_type_id) references public.cabinet_types(tenant_id, id),
  foreign key (tenant_id, kit_id) references public.kits(tenant_id, id),
  foreign key (tenant_id, org_unit_id) references public.org_units(tenant_id, id),
  foreign key (tenant_id, performed_by) references public.members(tenant_id, id),
  foreign key (tenant_id, supply_request_id) references public.supply_requests(tenant_id, id)
);
create index stock_counts_asset_idx on public.stock_counts (tenant_id, asset_id, performed_at desc);
create index stock_counts_kit_idx on public.stock_counts (tenant_id, kit_id, performed_at desc);

create table public.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  count_id uuid not null,
  item_id uuid not null,
  par numeric(12,3) not null,
  on_hand numeric(12,3) not null check (on_hand >= 0),
  expires_on date,
  lot text check (lot is null or length(lot) between 1 and 80),
  foreign key (tenant_id, count_id) references public.stock_counts(tenant_id, id),
  foreign key (tenant_id, item_id) references public.items(tenant_id, id)
);
create index stock_count_lines_count_idx on public.stock_count_lines (tenant_id, count_id);

-- Checklist schedules per unit type ---------------------------------------------------------------------

create table public.checklist_schedules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  template_key text not null check (template_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  asset_type_id uuid not null,
  frequency text not null check (frequency in ('daily', 'weekly', 'on_demand')),
  weekday int check (weekday between 0 and 6),          -- 0 = Sunday
  asset_statuses text[] not null default '{in_service}',
  archived_at timestamptz,
  unique (tenant_id, id),
  check ((frequency = 'weekly') = (weekday is not null)),
  check (cardinality(asset_statuses) >= 1 and asset_statuses <@ array['in_service', 'out_of_service', 'reserve', 'maintenance']),
  foreign key (tenant_id, asset_type_id) references public.asset_types(tenant_id, id)
);
create unique index checklist_schedules_one_active on public.checklist_schedules (tenant_id, template_key, asset_type_id) where archived_at is null;

-- Maintenance -------------------------------------------------------------------------------------------

create table public.maintenance_types (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(label) between 1 and 120),
  archived_at timestamptz,
  unique (tenant_id, key),
  unique (tenant_id, id)
);

create table public.maintenance_schedules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  asset_type_id uuid not null,
  maintenance_type_id uuid not null,
  kind text not null check (kind in ('interval', 'annual')),
  interval_days int check (interval_days between 1 and 3660),
  due_month int check (due_month between 1 and 12),
  due_day int check (due_day between 1 and 31),
  archived_at timestamptz,
  unique (tenant_id, id),
  check ((kind = 'interval' and interval_days is not null and due_month is null and due_day is null)
      or (kind = 'annual' and interval_days is null and due_month is not null and due_day is not null)),
  foreign key (tenant_id, asset_type_id) references public.asset_types(tenant_id, id),
  foreign key (tenant_id, maintenance_type_id) references public.maintenance_types(tenant_id, id)
);
create unique index maintenance_schedules_one_active on public.maintenance_schedules (tenant_id, asset_type_id, maintenance_type_id) where archived_at is null;

-- Append-only, no direct writes, RLS, audit -------------------------------------------------------------

create trigger forbid_mutation before update or delete on public.kit_events for each row execute function app.forbid_mutation();
create trigger forbid_truncate before truncate on public.kit_events for each statement execute function app.forbid_mutation();
create trigger forbid_mutation before update or delete on public.stock_counts for each row execute function app.forbid_mutation();
create trigger forbid_truncate before truncate on public.stock_counts for each statement execute function app.forbid_mutation();
create trigger forbid_mutation before update or delete on public.stock_count_lines for each row execute function app.forbid_mutation();
create trigger forbid_truncate before truncate on public.stock_count_lines for each statement execute function app.forbid_mutation();
create trigger forbid_mutation before update or delete on public.supply_request_lines for each row execute function app.forbid_mutation();
create trigger forbid_truncate before truncate on public.supply_request_lines for each statement execute function app.forbid_mutation();

revoke insert, update, delete, truncate on
  public.supply_requests, public.supply_request_lines, public.cabinet_types, public.cabinet_type_items, public.unit_type_cabinets,
  public.kit_types, public.kit_type_items, public.kits, public.kit_events, public.stock_counts, public.stock_count_lines,
  public.checklist_schedules, public.maintenance_types, public.maintenance_schedules
from authenticated, anon;

alter table public.supply_requests enable row level security;
alter table public.supply_request_lines enable row level security;
alter table public.cabinet_types enable row level security;
alter table public.cabinet_type_items enable row level security;
alter table public.unit_type_cabinets enable row level security;
alter table public.kit_types enable row level security;
alter table public.kit_type_items enable row level security;
alter table public.kits enable row level security;
alter table public.kit_events enable row level security;
alter table public.stock_counts enable row level security;
alter table public.stock_count_lines enable row level security;
alter table public.checklist_schedules enable row level security;
alter table public.maintenance_types enable row level security;
alter table public.maintenance_schedules enable row level security;

-- Configuration: readable department-wide.
create policy tenant_read on public.cabinet_types for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.cabinet_type_items for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.unit_type_cabinets for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.kit_types for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.kit_type_items for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.checklist_schedules for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.maintenance_types for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.maintenance_schedules for select to authenticated using (tenant_id = app.tenant_id());

-- Operational records: holders of an inventory permission (reads are department-wide, as in Phase 3a);
-- a member always sees kits assigned to them.
create policy inv_read on public.kits for select to authenticated
  using (tenant_id = app.tenant_id() and (member_id = app.my_member_id() or app.has_permission('inventory.stock.view')
         or app.has_permission('inventory.check.perform') or app.has_permission('inventory.asset.view')));
create policy inv_read on public.kit_events for select to authenticated
  using (tenant_id = app.tenant_id() and (performed_by = app.my_member_id() or app.has_permission('inventory.stock.view')
         or app.has_permission('inventory.check.perform') or app.has_permission('inventory.asset.view')));
create policy inv_read on public.stock_counts for select to authenticated
  using (tenant_id = app.tenant_id() and (performed_by = app.my_member_id() or app.has_permission('inventory.stock.view')
         or app.has_permission('inventory.check.manage') or app.has_permission('inventory.asset.view')));
create policy inv_read on public.stock_count_lines for select to authenticated
  using (tenant_id = app.tenant_id() and exists (select 1 from public.stock_counts c where c.id = count_id));
create policy inv_read on public.supply_requests for select to authenticated
  using (tenant_id = app.tenant_id() and (requested_by = app.my_member_id() or app.has_permission('inventory.stock.view')
         or app.has_permission('inventory.stock.manage')));
create policy inv_read on public.supply_request_lines for select to authenticated
  using (tenant_id = app.tenant_id() and exists (select 1 from public.supply_requests r where r.id = request_id));

create trigger audit after insert or update or delete on public.supply_requests for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.supply_request_lines for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.cabinet_types for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.cabinet_type_items for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.unit_type_cabinets for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.kit_types for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.kit_type_items for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.kits for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.kit_events for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.stock_counts for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.stock_count_lines for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.checklist_schedules for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.maintenance_types for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.maintenance_schedules for each row execute function app.audit_trigger();

-- Cabinet configuration ---------------------------------------------------------------------------------

-- Creates (p_id null) or renames a cabinet type and replaces its contents with p_items
-- ([{item, par, sort?}]); items left out are archived (kept for history), listed ones are restored.
create or replace function app.save_cabinet_type(p_id uuid, p_key text, p_label text, p_items jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_label text := nullif(trim(coalesce(p_label, '')), '');
  v_id uuid := p_id;
  v_line jsonb;
  v_n int := 0;
begin
  perform app.inv_require_dept('inventory.stock.manage');
  if v_label is null then raise exception 'Enter a name for the cabinet'; end if;
  perform app.inv_check_contents(coalesce(p_items, '[]'::jsonb));
  if v_id is null then
    if coalesce(p_key, '') !~ '^[a-z][a-z0-9_]{0,39}$' then raise exception 'Invalid key'; end if;
    insert into public.cabinet_types (tenant_id, key, label) values (v_tenant, p_key, v_label) returning id into v_id;
  else
    update public.cabinet_types set label = v_label where id = v_id and tenant_id = v_tenant;
    if not found then raise exception 'Unknown cabinet type'; end if;
  end if;
  update public.cabinet_type_items set archived_at = now()
  where cabinet_type_id = v_id and archived_at is null
    and item_id not in (select (e ->> 'item')::uuid from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e);
  for v_line in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_n := v_n + 1;
    insert into public.cabinet_type_items (tenant_id, cabinet_type_id, item_id, par, sort)
    values (v_tenant, v_id, (v_line ->> 'item')::uuid, (v_line ->> 'par')::numeric, coalesce((v_line ->> 'sort')::int, v_n))
    on conflict (cabinet_type_id, item_id) do update set par = excluded.par, sort = excluded.sort, archived_at = null
    where public.cabinet_type_items.par is distinct from excluded.par or public.cabinet_type_items.sort is distinct from excluded.sort
       or public.cabinet_type_items.archived_at is not null;
  end loop;
  return v_id;
end $$;

create or replace function app.archive_cabinet_type(p_id uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.inv_require_dept('inventory.stock.manage');
  update public.cabinet_types set archived_at = case when p_archived then coalesce(archived_at, now()) end
  where id = p_id and tenant_id = app.tenant_id();
  if not found then raise exception 'Unknown cabinet type'; end if;
end $$;

-- Sets the cabinets a unit type carries (in order); cabinets left out are archived from the unit type.
create or replace function app.set_unit_type_cabinets(p_asset_type uuid, p_cabinets uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid := app.tenant_id(); v_c uuid; v_n int := 0;
begin
  perform app.inv_require_dept('inventory.stock.manage');
  if not exists (select 1 from public.asset_types t where t.id = p_asset_type and t.tenant_id = v_tenant and t.archived_at is null) then
    raise exception 'Unknown or archived asset type';
  end if;
  if (select count(*) from unnest(coalesce(p_cabinets, '{}')) c) <> (select count(distinct c) from unnest(coalesce(p_cabinets, '{}')) c) then
    raise exception 'A cabinet is listed twice';
  end if;
  update public.unit_type_cabinets set archived_at = now()
  where asset_type_id = p_asset_type and archived_at is null and cabinet_type_id <> all (coalesce(p_cabinets, '{}'));
  foreach v_c in array coalesce(p_cabinets, '{}') loop
    v_n := v_n + 1;
    if not exists (select 1 from public.cabinet_types c where c.id = v_c and c.tenant_id = v_tenant and c.archived_at is null) then
      raise exception 'Unknown cabinet type';
    end if;
    insert into public.unit_type_cabinets (tenant_id, asset_type_id, cabinet_type_id, sort) values (v_tenant, p_asset_type, v_c, v_n)
    on conflict (asset_type_id, cabinet_type_id) do update set sort = excluded.sort, archived_at = null
    where public.unit_type_cabinets.sort is distinct from excluded.sort or public.unit_type_cabinets.archived_at is not null;
  end loop;
end $$;

-- Kit configuration ------------------------------------------------------------------------------------

create or replace function app.save_kit_type(p_id uuid, p_key text, p_label text, p_track_id boolean, p_require_seal boolean, p_inspect boolean, p_items jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_label text := nullif(trim(coalesce(p_label, '')), '');
  v_id uuid := p_id;
  v_line jsonb;
  v_n int := 0;
begin
  perform app.inv_require_dept('inventory.stock.manage');
  if v_label is null then raise exception 'Enter a name for the kit type'; end if;
  perform app.inv_check_contents(coalesce(p_items, '[]'::jsonb));
  if v_id is null then
    if coalesce(p_key, '') !~ '^[a-z][a-z0-9_]{0,39}$' then raise exception 'Invalid key'; end if;
    insert into public.kit_types (tenant_id, key, label, track_id, require_seal, inspect)
    values (v_tenant, p_key, v_label, coalesce(p_track_id, false), coalesce(p_require_seal, false), coalesce(p_inspect, true)) returning id into v_id;
  else
    update public.kit_types set label = v_label, track_id = coalesce(p_track_id, false), require_seal = coalesce(p_require_seal, false), inspect = coalesce(p_inspect, true)
    where id = v_id and tenant_id = v_tenant;
    if not found then raise exception 'Unknown kit type'; end if;
  end if;
  update public.kit_type_items set archived_at = now()
  where kit_type_id = v_id and archived_at is null
    and item_id not in (select (e ->> 'item')::uuid from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e);
  for v_line in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_n := v_n + 1;
    insert into public.kit_type_items (tenant_id, kit_type_id, item_id, par, sort)
    values (v_tenant, v_id, (v_line ->> 'item')::uuid, (v_line ->> 'par')::numeric, coalesce((v_line ->> 'sort')::int, v_n))
    on conflict (kit_type_id, item_id) do update set par = excluded.par, sort = excluded.sort, archived_at = null
    where public.kit_type_items.par is distinct from excluded.par or public.kit_type_items.sort is distinct from excluded.sort
       or public.kit_type_items.archived_at is not null;
  end loop;
  return v_id;
end $$;

create or replace function app.archive_kit_type(p_id uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.inv_require_dept('inventory.stock.manage');
  update public.kit_types set archived_at = case when p_archived then coalesce(archived_at, now()) end
  where id = p_id and tenant_id = app.tenant_id();
  if not found then raise exception 'Unknown kit type'; end if;
end $$;

-- Kits --------------------------------------------------------------------------------------------------

-- The org unit that governs a kit: its unit's station; a kit on a person or unassigned is department-wide.
create or replace function app.kit_unit(p_kit uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select a.org_unit_id from public.kits k left join public.assets a on a.id = k.asset_id
  where k.id = p_kit and k.tenant_id = app.tenant_id()
$$;
revoke execute on function app.kit_unit(uuid) from public, anon, authenticated;

create or replace function app.kit_check_target(p_asset uuid, p_member uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_unit uuid;
begin
  if p_asset is not null and p_member is not null then raise exception 'Assign the kit to a unit or a person, not both'; end if;
  if p_asset is not null then
    select a.org_unit_id into v_unit from public.assets a
    where a.id = p_asset and a.tenant_id = app.tenant_id() and a.archived_at is null and a.status <> 'retired';
    if not found then raise exception 'Unknown or retired unit'; end if;
  elsif p_member is not null and not exists (select 1 from public.members m where m.id = p_member and m.tenant_id = app.tenant_id()) then
    raise exception 'Unknown member';
  end if;
  return v_unit;
end $$;
revoke execute on function app.kit_check_target(uuid, uuid) from public, anon, authenticated;

create or replace function app.create_kit(p_type uuid, p_identifier text, p_asset uuid, p_member uuid, p_seal text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_t public.kit_types;
  v_ident text := nullif(trim(coalesce(p_identifier, '')), '');
  v_seal text := nullif(trim(coalesce(p_seal, '')), '');
  v_unit uuid;
  v_id uuid;
begin
  select * into v_t from public.kit_types where id = p_type and tenant_id = v_tenant and archived_at is null;
  if v_t.id is null then raise exception 'Unknown or archived kit type'; end if;
  v_unit := app.kit_check_target(p_asset, p_member);
  if not app.has_permission_unit('inventory.stock.manage', v_unit) then raise exception 'not allowed: you cannot add kits here'; end if;
  if v_t.track_id and v_ident is null then raise exception 'Enter the kit''s ID: this kit type is tracked by ID'; end if;
  if v_t.require_seal and v_seal is null then raise exception 'Enter the seal number: this kit type is sealed'; end if;
  insert into public.kits (tenant_id, kit_type_id, identifier, asset_id, member_id, seal_number)
  values (v_tenant, p_type, v_ident, p_asset, p_member, v_seal) returning id into v_id;
  insert into public.kit_events (tenant_id, kit_id, kind, performed_by, asset_id, member_id, seal_number)
  values (v_tenant, v_id, 'created', app.my_member_id(), p_asset, p_member, v_seal);
  return v_id;
end $$;

-- Moves a kit to a unit, a person, or back to stock (both null).
create or replace function app.assign_kit(p_kit uuid, p_asset uuid, p_member uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_k public.kits; v_unit uuid;
begin
  select * into v_k from public.kits where id = p_kit and tenant_id = app.tenant_id() for update;
  if v_k.id is null then raise exception 'Unknown kit'; end if;
  if v_k.archived_at is not null then raise exception 'This kit is archived'; end if;
  v_unit := app.kit_check_target(p_asset, p_member);
  if not app.has_permission_unit('inventory.stock.manage', app.kit_unit(p_kit)) or not app.has_permission_unit('inventory.stock.manage', v_unit) then
    raise exception 'not allowed: you cannot move this kit there';
  end if;
  if v_k.asset_id is not distinct from p_asset and v_k.member_id is not distinct from p_member then raise exception 'The kit is already there'; end if;
  update public.kits set asset_id = p_asset, member_id = p_member where id = v_k.id;
  insert into public.kit_events (tenant_id, kit_id, kind, performed_by, asset_id, member_id, note)
  values (app.tenant_id(), v_k.id, 'assigned', app.my_member_id(), p_asset, p_member, nullif(trim(coalesce(p_note, '')), ''));
end $$;

create or replace function app.archive_kit(p_kit uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if not exists (select 1 from public.kits where id = p_kit and tenant_id = app.tenant_id() and archived_at is null) then raise exception 'Unknown kit'; end if;
  if not app.has_permission_unit('inventory.stock.manage', app.kit_unit(p_kit)) then raise exception 'not allowed: you cannot archive this kit'; end if;
  if length(coalesce(v_reason, '')) < 5 then raise exception 'Explain why (at least 5 characters)'; end if;
  update public.kits set archived_at = now() where id = p_kit;
  insert into public.kit_events (tenant_id, kit_id, kind, performed_by, note) values (app.tenant_id(), p_kit, 'archived', app.my_member_id(), v_reason);
end $$;

-- Counting ----------------------------------------------------------------------------------------------

-- Records one count against the expected contents (a jsonb array of {item, par, label}). p_lines:
-- [{ "item": uuid, "on_hand": number >= 0, "expires_on": "YYYY-MM-DD"?, "lot": text? }], one per expected item.
-- Lines below PAR open one supply request for the difference. Returns the count id.
create or replace function app.inv_record_count(
  p_kind text, p_asset uuid, p_cabinet uuid, p_kit uuid, p_unit uuid, p_expected jsonb, p_lines jsonb, p_seal text, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_me uuid := app.my_member_id();
  v_exp jsonb;
  v_line jsonb;
  v_count uuid;
  v_req uuid;
  v_rows jsonb := '[]';
  v_row jsonb;
  v_short int := 0;
  v_on numeric;
  v_par numeric;
  v_expires date;
  v_lot text;
begin
  if v_me is null then raise exception 'not a member of this department'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Count every item'; end if;
  if jsonb_array_length(p_expected) = 0 then raise exception 'Nothing to count: add contents with a PAR first'; end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not exists (select 1 from jsonb_array_elements(p_expected) e where e ->> 'item' = v_line ->> 'item') then
      raise exception 'That item is not part of these contents';
    end if;
  end loop;
  -- Validate every line first, so a refused count writes nothing.
  for v_exp in select * from jsonb_array_elements(p_expected) loop
    if (select count(*) from jsonb_array_elements(p_lines) l where l ->> 'item' = v_exp ->> 'item') <> 1 then
      raise exception 'Count every item once: %', v_exp ->> 'label';
    end if;
    select l into v_line from jsonb_array_elements(p_lines) l where l ->> 'item' = v_exp ->> 'item';
    if jsonb_typeof(v_line -> 'on_hand') is distinct from 'number' or (v_line ->> 'on_hand')::numeric < 0 then
      raise exception 'Enter how many are on hand (zero or more): %', v_exp ->> 'label';
    end if;
    v_on := (v_line ->> 'on_hand')::numeric;
    v_par := (v_exp ->> 'par')::numeric;
    begin
      v_expires := nullif(v_line ->> 'expires_on', '')::date;
    exception when others then
      raise exception 'Use YYYY-MM-DD for the expiry date: %', v_exp ->> 'label';
    end;
    v_lot := nullif(trim(coalesce(v_line ->> 'lot', '')), '');
    if length(v_lot) > 80 then raise exception 'Keep the lot number under 80 characters: %', v_exp ->> 'label'; end if;
    if v_on < v_par then v_short := v_short + 1; end if;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object('item', v_exp ->> 'item', 'par', v_par, 'on_hand', v_on, 'expires_on', v_expires, 'lot', v_lot));
  end loop;
  if v_short > 0 then
    insert into public.supply_requests (tenant_id, source, asset_id, kit_id, org_unit_id, requested_by)
    values (v_tenant, case when p_kind = 'cabinet' then 'cabinet_check' else 'kit_inspection' end, p_asset, p_kit, p_unit, v_me)
    returning id into v_req;
  end if;
  insert into public.stock_counts (tenant_id, kind, asset_id, cabinet_type_id, kit_id, org_unit_id, performed_by, seal_number, short_count, supply_request_id, note)
  values (v_tenant, p_kind, p_asset, p_cabinet, p_kit, p_unit, v_me, nullif(trim(coalesce(p_seal, '')), ''), v_short, v_req, nullif(trim(coalesce(p_note, '')), ''))
  returning id into v_count;
  for v_row in select * from jsonb_array_elements(v_rows) loop
    insert into public.stock_count_lines (tenant_id, count_id, item_id, par, on_hand, expires_on, lot)
    values (v_tenant, v_count, (v_row ->> 'item')::uuid, (v_row ->> 'par')::numeric, (v_row ->> 'on_hand')::numeric,
            (v_row ->> 'expires_on')::date, v_row ->> 'lot');
    if (v_row ->> 'on_hand')::numeric < (v_row ->> 'par')::numeric then
      insert into public.supply_request_lines (tenant_id, request_id, item_id, quantity)
      values (v_tenant, v_req, (v_row ->> 'item')::uuid, (v_row ->> 'par')::numeric - (v_row ->> 'on_hand')::numeric);
    end if;
  end loop;
  return v_count;
end $$;
revoke execute on function app.inv_record_count(text, uuid, uuid, uuid, uuid, jsonb, jsonb, text, text) from public, anon, authenticated;

-- Cabinet check on a unit: the cabinet must be one the unit's type carries.
create or replace function app.record_cabinet_check(p_asset uuid, p_cabinet uuid, p_lines jsonb, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_a public.assets; v_expected jsonb; v_id uuid; v_c record;
begin
  select * into v_a from public.assets where id = p_asset and tenant_id = app.tenant_id();
  if v_a.id is null then raise exception 'Unknown asset'; end if;
  if v_a.status = 'retired' or v_a.archived_at is not null then raise exception 'This asset is retired; it cannot be checked'; end if;
  if not app.has_permission_unit('inventory.check.perform', v_a.org_unit_id) then raise exception 'not allowed: you cannot complete checks at this location'; end if;
  if not exists (select 1 from public.unit_type_cabinets u join public.cabinet_types c on c.id = u.cabinet_type_id
                 where u.asset_type_id = v_a.type_id and u.cabinet_type_id = p_cabinet and u.archived_at is null and c.archived_at is null) then
    raise exception 'This unit does not carry that cabinet';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('item', ci.item_id, 'par', ci.par, 'label', i.name) order by ci.sort), '[]') into v_expected
  from public.cabinet_type_items ci join public.items i on i.id = ci.item_id
  where ci.cabinet_type_id = p_cabinet and ci.archived_at is null and i.archived_at is null;
  v_id := app.inv_record_count('cabinet', v_a.id, p_cabinet, null, v_a.org_unit_id, v_expected, p_lines, null, p_note);
  select c.label, s.short_count into v_c from public.stock_counts s join public.cabinet_types c on c.id = s.cabinet_type_id where s.id = v_id;
  insert into public.asset_events (tenant_id, asset_id, kind, note, data)
  values (app.tenant_id(), v_a.id, 'check',
          v_c.label || case when v_c.short_count = 0 then ': stocked to PAR' else ': ' || v_c.short_count || ' item(s) below PAR' end,
          jsonb_build_object('count_id', v_id, 'short_count', v_c.short_count));
  return v_id;
end $$;

-- Who may inspect or verify a kit: inventory.check.perform at the kit's unit, or the member it is assigned to.
create or replace function app.kit_may_check(p_kit uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.has_permission_unit('inventory.check.perform', app.kit_unit(p_kit))
      or exists (select 1 from public.kits k where k.id = p_kit and k.member_id is not null and k.member_id = app.my_member_id())
$$;
revoke execute on function app.kit_may_check(uuid) from public, anon, authenticated;

-- Inspect: count the contents against PAR (shortfalls become a supply request); a sealed kit records its new seal.
create or replace function app.inspect_kit(p_kit uuid, p_lines jsonb, p_seal text, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_k public.kits; v_t public.kit_types; v_expected jsonb; v_id uuid; v_seal text := nullif(trim(coalesce(p_seal, '')), ''); v_short int;
begin
  select * into v_k from public.kits where id = p_kit and tenant_id = app.tenant_id() for update;
  if v_k.id is null then raise exception 'Unknown kit'; end if;
  if v_k.archived_at is not null then raise exception 'This kit is archived'; end if;
  select * into v_t from public.kit_types where id = v_k.kit_type_id;
  if not v_t.inspect then raise exception 'This kit type is verified only, not inspected'; end if;
  if not app.kit_may_check(p_kit) then raise exception 'not allowed: you cannot inspect this kit'; end if;
  if v_t.require_seal and v_seal is null then raise exception 'Enter the new seal number: this kit is sealed'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('item', ki.item_id, 'par', ki.par, 'label', i.name) order by ki.sort), '[]') into v_expected
  from public.kit_type_items ki join public.items i on i.id = ki.item_id
  where ki.kit_type_id = v_k.kit_type_id and ki.archived_at is null and i.archived_at is null;
  v_id := app.inv_record_count('kit', v_k.asset_id, null, v_k.id, app.kit_unit(p_kit), v_expected, p_lines, v_seal, p_note);
  select short_count into v_short from public.stock_counts where id = v_id;
  if v_seal is not null then update public.kits set seal_number = v_seal where id = v_k.id; end if;
  insert into public.kit_events (tenant_id, kit_id, kind, performed_by, asset_id, member_id, seal_number, note, data)
  values (app.tenant_id(), v_k.id, 'inspected', app.my_member_id(), v_k.asset_id, v_k.member_id, v_seal, nullif(trim(coalesce(p_note, '')), ''),
          jsonb_build_object('count_id', v_id, 'short_count', v_short));
  return v_id;
end $$;

-- Verify: the kit is present (and, when sealed, the seal number seen matches the one on record).
create or replace function app.verify_kit(p_kit uuid, p_seal text, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_k public.kits; v_t public.kit_types; v_seal text := nullif(trim(coalesce(p_seal, '')), ''); v_id uuid;
begin
  select * into v_k from public.kits where id = p_kit and tenant_id = app.tenant_id();
  if v_k.id is null then raise exception 'Unknown kit'; end if;
  if v_k.archived_at is not null then raise exception 'This kit is archived'; end if;
  select * into v_t from public.kit_types where id = v_k.kit_type_id;
  if not app.kit_may_check(p_kit) then raise exception 'not allowed: you cannot verify this kit'; end if;
  if v_t.require_seal then
    if v_seal is null then raise exception 'Enter the seal number you see on the kit'; end if;
    if v_seal is distinct from v_k.seal_number then
      raise exception 'The seal number does not match the one on record: inspect the kit and record the new seal';
    end if;
  end if;
  insert into public.kit_events (tenant_id, kit_id, kind, performed_by, asset_id, member_id, seal_number, note)
  values (app.tenant_id(), v_k.id, 'verified', app.my_member_id(), v_k.asset_id, v_k.member_id, v_seal, nullif(trim(coalesce(p_note, '')), ''))
  returning id into v_id;
  return v_id;
end $$;

-- Supply requests ---------------------------------------------------------------------------------------

-- A member asks for supplies by hand. p_lines: [{item, quantity > 0}].
create or replace function app.request_supplies(p_org_unit uuid, p_lines jsonb, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid := app.tenant_id(); v_me uuid := app.my_member_id(); v_id uuid; v_line jsonb;
begin
  if v_me is null then raise exception 'not a member of this department'; end if;
  if not (app.has_permission_unit('inventory.stock.use', p_org_unit) or app.has_permission_unit('inventory.check.perform', p_org_unit)
          or app.has_permission_unit('inventory.stock.manage', p_org_unit)) then
    raise exception 'not allowed: you cannot request supplies here';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one item'; end if;
  insert into public.supply_requests (tenant_id, source, org_unit_id, requested_by, note)
  values (v_tenant, 'manual', p_org_unit, v_me, nullif(left(trim(coalesce(p_note, '')), 500), '')) returning id into v_id;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(v_line -> 'quantity') is distinct from 'number' or (v_line ->> 'quantity')::numeric <= 0 then raise exception 'Enter a quantity above zero'; end if;
    if not exists (select 1 from public.items i where i.id = (v_line ->> 'item')::uuid and i.tenant_id = v_tenant and i.archived_at is null) then raise exception 'Unknown item'; end if;
    insert into public.supply_request_lines (tenant_id, request_id, item_id, quantity) values (v_tenant, v_id, (v_line ->> 'item')::uuid, (v_line ->> 'quantity')::numeric);
  end loop;
  return v_id;
end $$;

-- Marks a request filled or cancelled. Filling does not move stock by itself: receive or transfer as usual.
create or replace function app.close_supply_request(p_id uuid, p_status text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_r public.supply_requests; v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  select * into v_r from public.supply_requests where id = p_id and tenant_id = app.tenant_id() for update;
  if v_r.id is null then raise exception 'Unknown supply request'; end if;
  if v_r.status <> 'open' then raise exception 'This supply request is already %', v_r.status; end if;
  if p_status not in ('filled', 'cancelled') then raise exception 'Choose filled or cancelled'; end if;
  if not app.has_permission_unit('inventory.stock.manage', v_r.org_unit_id) then raise exception 'not allowed: you cannot close this supply request'; end if;
  if p_status = 'cancelled' and length(coalesce(v_note, '')) < 5 then raise exception 'Explain why (at least 5 characters)'; end if;
  update public.supply_requests set status = p_status, closed_at = now(), closed_by = app.my_member_id(), close_note = v_note where id = v_r.id;
end $$;

-- Multiple-choice checklist items -----------------------------------------------------------------------

-- items: [{ key, label, kind: pass_fail|number|text|choice, required?, options? }]
-- options (choice only, 2-20): [{ key, label, result: pass|warn|fail, requires_comment? }]
create or replace function app.valid_checklist_items(p_items jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare v_item jsonb; v_opt jsonb; v_keys text[] := '{}'; v_okeys text[];
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then return false; end if;
  for v_item in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or coalesce(v_item ->> 'key', '') !~ '^[a-z][a-z0-9_]{0,39}$'
       or length(coalesce(v_item ->> 'label', '')) not between 1 and 200
       or coalesce(v_item ->> 'kind', '') <> all (array['pass_fail', 'number', 'text', 'choice'])
       or (v_item ? 'required' and jsonb_typeof(v_item -> 'required') is distinct from 'boolean') then
      return false;
    end if;
    if (v_item ->> 'kind') = 'choice' then
      if jsonb_typeof(v_item -> 'options') is distinct from 'array' or jsonb_array_length(v_item -> 'options') not between 2 and 20 then return false; end if;
      v_okeys := '{}';
      for v_opt in select * from jsonb_array_elements(v_item -> 'options') loop
        if jsonb_typeof(v_opt) is distinct from 'object'
           or coalesce(v_opt ->> 'key', '') !~ '^[a-z0-9][a-z0-9_]{0,39}$'
           or length(coalesce(v_opt ->> 'label', '')) not between 1 and 100
           or coalesce(v_opt ->> 'result', '') <> all (array['pass', 'warn', 'fail'])
           or (v_opt ? 'requires_comment' and jsonb_typeof(v_opt -> 'requires_comment') is distinct from 'boolean')
           or (v_opt ->> 'key') = any (v_okeys) then
          return false;
        end if;
        v_okeys := v_okeys || (v_opt ->> 'key');
      end loop;
    elsif v_item ? 'options' then
      return false;
    end if;
    if (v_item ->> 'key') = any (v_keys) then return false; end if;
    v_keys := v_keys || (v_item ->> 'key');
  end loop;
  return true;
end $$;

alter table public.checklist_completions add column warn_count int not null default 0 check (warn_count >= 0);

-- Complete a checklist as the caller's own member. p_answers is
-- { itemKey: "pass"|"fail" | number | "text" | { "choice": optionKey, "comment": text? } }.
create or replace function app.complete_checklist(
  p_template uuid, p_asset uuid, p_answers jsonb, p_note text,
  p_org_unit uuid default null, p_stock_location uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_me uuid := app.my_member_id();
  v_t public.checklist_templates;
  v_a public.assets;
  v_unit uuid := p_org_unit;
  v_item jsonb;
  v_ans jsonb;
  v_opt jsonb;
  v_key text;
  v_fail int := 0;
  v_warn int := 0;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_id uuid;
  v_snapshot jsonb;
begin
  if v_me is null then raise exception 'not a member of this department'; end if;
  select * into v_t from public.checklist_templates where id = p_template and tenant_id = v_tenant;
  if v_t.id is null then raise exception 'Unknown checklist'; end if;
  if not v_t.active then raise exception 'This checklist has a newer version; reload and answer the current one'; end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then raise exception 'Answers must be an object'; end if;

  if p_asset is not null then
    select * into v_a from public.assets where id = p_asset and tenant_id = v_tenant;
    if v_a.id is null then raise exception 'Unknown asset'; end if;
    if v_a.status = 'retired' or v_a.archived_at is not null then raise exception 'This asset is retired; it cannot be checked'; end if;
    if v_t.asset_type_id is not null and v_t.asset_type_id <> v_a.type_id then raise exception 'This checklist is for a different type of asset'; end if;
    v_unit := v_a.org_unit_id;
  elsif v_unit is not null and not exists (select 1 from public.org_units o where o.id = v_unit and o.tenant_id = v_tenant) then
    raise exception 'Unknown location';
  end if;
  if not app.has_permission_unit('inventory.check.perform', v_unit) then raise exception 'not allowed: you cannot complete checks at this location'; end if;

  for v_key in select jsonb_object_keys(p_answers) loop
    if not exists (select 1 from jsonb_array_elements(v_t.items) i where i ->> 'key' = v_key) then
      raise exception 'Unknown checklist item: %', v_key;
    end if;
  end loop;
  for v_item in select * from jsonb_array_elements(v_t.items) loop
    v_ans := p_answers -> (v_item ->> 'key');
    if v_ans is null or v_ans = 'null'::jsonb or v_ans = '""'::jsonb then
      if coalesce((v_item ->> 'required')::boolean, false) then raise exception 'Answer every required item: %', v_item ->> 'label'; end if;
      continue;
    end if;
    case v_item ->> 'kind'
      when 'pass_fail' then
        if v_ans not in ('"pass"'::jsonb, '"fail"'::jsonb) then raise exception 'Answer pass or fail: %', v_item ->> 'label'; end if;
        if v_ans = '"fail"'::jsonb then v_fail := v_fail + 1; end if;
      when 'number' then
        if jsonb_typeof(v_ans) <> 'number' then raise exception 'Enter a number: %', v_item ->> 'label'; end if;
      when 'choice' then
        if jsonb_typeof(v_ans) = 'string' then v_ans := jsonb_build_object('choice', v_ans); end if;
        if jsonb_typeof(v_ans) <> 'object' or jsonb_typeof(v_ans -> 'choice') <> 'string'
           or (v_ans ? 'comment' and jsonb_typeof(v_ans -> 'comment') not in ('string', 'null'))
           or exists (select 1 from jsonb_object_keys(v_ans) k where k not in ('choice', 'comment')) then
          raise exception 'Choose one of the options: %', v_item ->> 'label';
        end if;
        select o into v_opt from jsonb_array_elements(v_item -> 'options') o where o ->> 'key' = v_ans ->> 'choice';
        if v_opt is null then raise exception 'Choose one of the options: %', v_item ->> 'label'; end if;
        if length(coalesce(v_ans ->> 'comment', '')) > 500 then raise exception 'Keep the comment under 500 characters: %', v_item ->> 'label'; end if;
        if coalesce((v_opt ->> 'requires_comment')::boolean, false) and length(trim(coalesce(v_ans ->> 'comment', ''))) = 0 then
          raise exception 'Add a comment for "%": %', v_opt ->> 'label', v_item ->> 'label';
        end if;
        if v_opt ->> 'result' = 'fail' then v_fail := v_fail + 1; elsif v_opt ->> 'result' = 'warn' then v_warn := v_warn + 1; end if;
      else
        if jsonb_typeof(v_ans) <> 'string' or length(v_ans #>> '{}') > 500 then raise exception 'Enter text (up to 500 characters): %', v_item ->> 'label'; end if;
    end case;
  end loop;

  v_snapshot := jsonb_build_object('key', v_t.key, 'label', v_t.label, 'version', v_t.version, 'items', v_t.items);
  insert into public.checklist_completions (tenant_id, template_id, asset_id, org_unit_id, stock_location_id, completed_by, template_snapshot, answers, failed_count, warn_count, note)
  values (v_tenant, v_t.id, p_asset, v_unit, p_stock_location, v_me, v_snapshot, p_answers, v_fail, v_warn, v_note) returning id into v_id;

  if p_asset is not null and (v_t.log_failure or v_fail = 0) then
    insert into public.asset_events (tenant_id, asset_id, kind, note, data)
    values (v_tenant, p_asset, 'check',
            v_t.label || case when v_fail = 0 then ': all items passed' else ': ' || v_fail || ' item(s) failed' end
                      || case when v_warn > 0 then ', ' || v_warn || ' warning(s)' else '' end,
            jsonb_build_object('completion_id', v_id, 'failed_count', v_fail)
              || case when v_warn > 0 then jsonb_build_object('warn_count', v_warn) else '{}'::jsonb end);
  end if;
  return v_id;
end $$;
revoke execute on function app.complete_checklist(uuid, uuid, jsonb, text, uuid, uuid) from public, anon;
grant execute on function app.complete_checklist(uuid, uuid, jsonb, text, uuid, uuid) to authenticated;

-- Checklist schedules -----------------------------------------------------------------------------------

create or replace function app.set_checklist_schedule(p_template_key text, p_asset_type uuid, p_frequency text, p_weekday int, p_statuses text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid := app.tenant_id(); v_id uuid; v_statuses text[] := coalesce(nullif(p_statuses, '{}'), '{in_service}');
begin
  perform app.inv_require_dept('inventory.check.manage');
  if not exists (select 1 from public.checklist_templates t where t.tenant_id = v_tenant and t.key = p_template_key and t.active) then
    raise exception 'Unknown checklist';
  end if;
  if not exists (select 1 from public.asset_types t where t.id = p_asset_type and t.tenant_id = v_tenant and t.archived_at is null) then
    raise exception 'Unknown or archived asset type';
  end if;
  if p_frequency is null or p_frequency not in ('daily', 'weekly', 'on_demand') then raise exception 'Choose how often'; end if;
  if p_frequency = 'weekly' and (p_weekday is null or p_weekday not between 0 and 6) then raise exception 'Choose the day of the week'; end if;
  if not (v_statuses <@ array['in_service', 'out_of_service', 'reserve', 'maintenance']) then raise exception 'Choose a status'; end if;
  update public.checklist_schedules set archived_at = now()
  where tenant_id = v_tenant and template_key = p_template_key and asset_type_id = p_asset_type and archived_at is null;
  insert into public.checklist_schedules (tenant_id, template_key, asset_type_id, frequency, weekday, asset_statuses)
  values (v_tenant, p_template_key, p_asset_type, p_frequency, case when p_frequency = 'weekly' then p_weekday end, v_statuses)
  returning id into v_id;
  return v_id;
end $$;

create or replace function app.archive_checklist_schedule(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.inv_require_dept('inventory.check.manage');
  update public.checklist_schedules set archived_at = coalesce(archived_at, now()) where id = p_id and tenant_id = app.tenant_id();
  if not found then raise exception 'Unknown schedule'; end if;
end $$;

-- Scheduled checks per unit for today (the department's local date). window_start is the day the current
-- period began (today for daily; the most recent chosen weekday for weekly); due when nothing was
-- completed since then. On-demand schedules are listed with due = false.
create view public.checklist_due with (security_invoker = true) as
  with today as (
    select t.id as tenant_id, (now() at time zone t.timezone)::date as d, t.timezone from public.tenants t
  )
  select s.tenant_id, s.id as schedule_id, s.template_key, tpl.id as template_id, tpl.label as template_label,
         a.id as asset_id, a.name as asset_name, a.org_unit_id, s.frequency, s.weekday,
         case s.frequency when 'daily' then td.d when 'weekly' then td.d - ((extract(dow from td.d)::int - s.weekday + 7) % 7) end as window_start,
         last.completed_at as last_completed_at,
         s.frequency <> 'on_demand'
           and (last.completed_at is null or (last.completed_at at time zone td.timezone)::date
                < case s.frequency when 'daily' then td.d else td.d - ((extract(dow from td.d)::int - s.weekday + 7) % 7) end) as due
  from public.checklist_schedules s
  join today td on td.tenant_id = s.tenant_id
  join public.checklist_templates tpl on tpl.tenant_id = s.tenant_id and tpl.key = s.template_key and tpl.active
  join public.assets a on a.tenant_id = s.tenant_id and a.type_id = s.asset_type_id and a.archived_at is null and a.status = any (s.asset_statuses)
  left join lateral (
    select max(c.completed_at) as completed_at from public.checklist_completions c
    join public.checklist_templates ct on ct.id = c.template_id
    where c.asset_id = a.id and ct.key = s.template_key
  ) last on true
  where s.archived_at is null;
grant select on public.checklist_due to authenticated, service_role;

-- Maintenance -------------------------------------------------------------------------------------------

create or replace function app.save_maintenance_type(p_id uuid, p_key text, p_label text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_label text := nullif(trim(coalesce(p_label, '')), ''); v_id uuid := p_id;
begin
  perform app.inv_require_dept('inventory.asset.manage');
  if v_label is null then raise exception 'Enter a name for the maintenance type'; end if;
  if v_id is null then
    if coalesce(p_key, '') !~ '^[a-z][a-z0-9_]{0,39}$' then raise exception 'Invalid key'; end if;
    insert into public.maintenance_types (tenant_id, key, label) values (app.tenant_id(), p_key, v_label) returning id into v_id;
  else
    update public.maintenance_types set label = v_label where id = v_id and tenant_id = app.tenant_id();
    if not found then raise exception 'Unknown maintenance type'; end if;
  end if;
  return v_id;
end $$;

create or replace function app.archive_maintenance_type(p_id uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.inv_require_dept('inventory.asset.manage');
  update public.maintenance_types set archived_at = case when p_archived then coalesce(archived_at, now()) end where id = p_id and tenant_id = app.tenant_id();
  if not found then raise exception 'Unknown maintenance type'; end if;
end $$;

-- interval: every p_interval days after it was last done (or the asset was put in service);
-- annual: every year on p_month/p_day. Replaces the active schedule for the same type pair.
create or replace function app.set_maintenance_schedule(p_asset_type uuid, p_type uuid, p_kind text, p_interval int, p_month int, p_day int)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid := app.tenant_id(); v_id uuid;
begin
  perform app.inv_require_dept('inventory.asset.manage');
  if not exists (select 1 from public.asset_types t where t.id = p_asset_type and t.tenant_id = v_tenant and t.archived_at is null) then
    raise exception 'Unknown or archived asset type';
  end if;
  if not exists (select 1 from public.maintenance_types t where t.id = p_type and t.tenant_id = v_tenant and t.archived_at is null) then
    raise exception 'Unknown maintenance type';
  end if;
  if p_kind = 'interval' then
    if p_interval is null or p_interval not between 1 and 3660 then raise exception 'Enter every how many days (1 to 3660)'; end if;
  elsif p_kind = 'annual' then
    if p_month is null or p_day is null or p_month not between 1 and 12 or p_day not between 1 and 31 then raise exception 'Choose the month and day'; end if;
    begin perform make_date(2001, p_month, p_day); exception when others then raise exception 'That date does not exist every year'; end;
  else
    raise exception 'Choose how the schedule repeats';
  end if;
  update public.maintenance_schedules set archived_at = now()
  where tenant_id = v_tenant and asset_type_id = p_asset_type and maintenance_type_id = p_type and archived_at is null;
  insert into public.maintenance_schedules (tenant_id, asset_type_id, maintenance_type_id, kind, interval_days, due_month, due_day)
  values (v_tenant, p_asset_type, p_type, p_kind,
          case when p_kind = 'interval' then p_interval end, case when p_kind = 'annual' then p_month end, case when p_kind = 'annual' then p_day end)
  returning id into v_id;
  return v_id;
end $$;

create or replace function app.archive_maintenance_schedule(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.inv_require_dept('inventory.asset.manage');
  update public.maintenance_schedules set archived_at = coalesce(archived_at, now()) where id = p_id and tenant_id = app.tenant_id();
  if not found then raise exception 'Unknown schedule'; end if;
end $$;

-- Records maintenance as an asset event (kind 'maintenance', data {maintenance_type_id, performed_on}).
create or replace function app.record_maintenance(p_asset uuid, p_type uuid, p_performed_on date, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_a public.assets; v_label text; v_today date; v_id uuid;
begin
  select * into v_a from public.assets where id = p_asset and tenant_id = app.tenant_id();
  if v_a.id is null then raise exception 'Unknown asset'; end if;
  if v_a.status = 'retired' or v_a.archived_at is not null then raise exception 'This asset is retired; only notes can be added'; end if;
  if not app.has_permission_unit('inventory.asset.event', v_a.org_unit_id) then raise exception 'not allowed: you cannot log events for this asset'; end if;
  select label into v_label from public.maintenance_types where id = p_type and tenant_id = app.tenant_id();
  if v_label is null then raise exception 'Unknown maintenance type'; end if;
  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = app.tenant_id();
  if p_performed_on is null or p_performed_on > v_today then raise exception 'Choose the date it was done (not in the future)'; end if;
  insert into public.asset_events (tenant_id, asset_id, kind, note, data)
  values (app.tenant_id(), v_a.id, 'maintenance', v_label || coalesce(': ' || nullif(trim(coalesce(p_note, '')), ''), ''),
          jsonb_build_object('maintenance_type_id', p_type, 'performed_on', p_performed_on))
  returning id into v_id;
  return v_id;
end $$;

-- Due / overdue preventive maintenance per asset. state: overdue (due date passed), due (within 30 days), ok.
create view public.maintenance_due with (security_invoker = true) as
  with base as (
    select s.tenant_id, s.id as schedule_id, a.id as asset_id, a.name as asset_name, a.org_unit_id, s.maintenance_type_id,
           mt.label as maintenance_label, s.kind, s.interval_days, s.due_month, s.due_day,
           (now() at time zone t.timezone)::date as today,
           (select max((e.data ->> 'performed_on')::date) from public.asset_events e
             where e.asset_id = a.id and e.kind = 'maintenance' and e.data ->> 'maintenance_type_id' = s.maintenance_type_id::text) as last_done,
           coalesce(a.in_service_date, (a.created_at at time zone t.timezone)::date) as since
    from public.maintenance_schedules s
    join public.tenants t on t.id = s.tenant_id
    join public.maintenance_types mt on mt.id = s.maintenance_type_id and mt.archived_at is null
    join public.assets a on a.tenant_id = s.tenant_id and a.type_id = s.asset_type_id and a.archived_at is null and a.status <> 'retired'
    where s.archived_at is null
  ), due as (
    select b.*,
      case when b.kind = 'interval' then coalesce(b.last_done, b.since) + b.interval_days
      else (
        select case when (b.last_done is null and c >= b.since) or (b.last_done is not null and c > b.last_done) then c
                    else make_date(extract(year from c)::int + 1, b.due_month, b.due_day) end
        from (select make_date(extract(year from coalesce(b.last_done, b.since))::int, b.due_month, b.due_day) as c) y
      ) end as due_on
    from base b
  )
  select tenant_id, schedule_id, asset_id, asset_name, org_unit_id, maintenance_type_id, maintenance_label, kind, last_done, due_on,
         case when due_on < today then 'overdue' when due_on <= today + 30 then 'due' else 'ok' end as state
  from due;
grant select on public.maintenance_due to authenticated, service_role;

-- Reorder list: supply-room min/max (par_levels.min = reorder at, par_levels.par = order up to).
create view public.reorder_needed with (security_invoker = true) as
  select p.tenant_id, p.location_id, p.item_id, coalesce(l.on_hand, 0)::numeric(12,3) as on_hand, p.min, p.par as max,
         (p.par - coalesce(l.on_hand, 0))::numeric(12,3) as order_qty
  from public.par_levels p
  left join public.stock_levels l on l.location_id = p.location_id and l.item_id = p.item_id
  where coalesce(l.on_hand, 0) <= p.min and coalesce(l.on_hand, 0) < p.par;
grant select on public.reorder_needed to authenticated, service_role;

-- Grants ------------------------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'app.save_cabinet_type(uuid, text, text, jsonb)', 'app.archive_cabinet_type(uuid, boolean)', 'app.set_unit_type_cabinets(uuid, uuid[])',
    'app.save_kit_type(uuid, text, text, boolean, boolean, boolean, jsonb)', 'app.archive_kit_type(uuid, boolean)',
    'app.create_kit(uuid, text, uuid, uuid, text)', 'app.assign_kit(uuid, uuid, uuid, text)', 'app.archive_kit(uuid, text)',
    'app.record_cabinet_check(uuid, uuid, jsonb, text)', 'app.inspect_kit(uuid, jsonb, text, text)', 'app.verify_kit(uuid, text, text)',
    'app.request_supplies(uuid, jsonb, text)', 'app.close_supply_request(uuid, text, text)',
    'app.set_checklist_schedule(text, uuid, text, int, text[])', 'app.archive_checklist_schedule(uuid)',
    'app.save_maintenance_type(uuid, text, text)', 'app.archive_maintenance_type(uuid, boolean)',
    'app.set_maintenance_schedule(uuid, uuid, text, int, int, int)', 'app.archive_maintenance_schedule(uuid)',
    'app.record_maintenance(uuid, uuid, date, text)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
