-- Module policies: department-wide rules a module's setup wizard writes, one row per (department, module).
--
-- * 'documents' - SOG numbering scheme (prefix, separator, series) and acknowledgement defaults (who must
--                 read, due days, typed name, statement, reminder timing). The reminder job reads the timing.
-- * 'custody'   - count schedule, witness and seal rules for controlled substances. These are RECORDS of the
--                 department's policy, shown to members; they do not change custody ledger semantics (the
--                 ledger functions keep enforcing their own fixed rules).
--
-- Writes go only through app.save_module_policy, which needs the module's manage permission
-- department-wide. Each save bumps `version`; the audit log keeps every earlier value. Rows are never deleted.
--
-- Also: required-reading audiences may name ranks and shifts (rank_ids, shift_ids) besides units and roles,
-- and the reminder job follows the documents policy timing (defaults unchanged: 7 days before, weekly overdue).

create table public.module_policies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  module text not null check (module in ('documents', 'custody')),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
  version int not null default 1,
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),
  unique (tenant_id, id),
  unique (tenant_id, module)
);

revoke insert, update, delete, truncate on public.module_policies from authenticated, anon;
alter table public.module_policies enable row level security;

create policy tenant_read on public.module_policies for select to authenticated
  using (tenant_id = app.tenant_id() and (
    (module = 'documents' and (app.has_permission('documents.view') or app.has_permission('documents.manage')
                               or app.has_permission('sog.assign')))
    or (module = 'custody' and (app.has_permission('custody.manage') or app.has_permission('custody.record')
                                or app.has_permission('custody.witness') or app.has_permission('custody.audit')))
  ));

create trigger audit after insert or update or delete on public.module_policies
  for each row execute function app.audit_trigger();

-- Internal: integer at a json path, or null.
create or replace function app.policy_int(p jsonb, p_path text[]) returns int
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p #> p_path) = 'number' then (p #>> p_path)::numeric::int end
$$;
revoke execute on function app.policy_int(jsonb, text[]) from public, anon, authenticated;

create or replace function app.save_module_policy(p_module text, p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_perm text;
  v_id uuid;
  v_aud jsonb;
  v_n int;
begin
  if app.tenant_id() is null then raise exception 'not allowed: no active department'; end if;
  v_perm := case p_module when 'documents' then 'documents.manage' when 'custody' then 'custody.manage' end;
  if v_perm is null then raise exception 'unknown policy %', coalesce(p_module, ''); end if;
  if not app.has_permission_dept(v_perm) then raise exception 'not allowed: % required', v_perm; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'The policy must be an object'; end if;
  if octet_length(p_data::text) > 65536 then raise exception 'The policy is too large'; end if;

  if p_module = 'documents' then
    if p_data ? 'numbering' then
      if jsonb_typeof(p_data->'numbering') <> 'object' then raise exception 'Numbering must be an object'; end if;
      if length(coalesce(p_data#>>'{numbering,prefix}', '')) > 12 then raise exception 'The number prefix is at most 12 characters'; end if;
      if jsonb_typeof(coalesce(p_data#>'{numbering,series}', '[]')) <> 'array'
         or jsonb_array_length(coalesce(p_data#>'{numbering,series}', '[]')) > 50 then
        raise exception 'Use at most 50 series';
      end if;
    end if;
    if p_data ? 'ack' then
      v_aud := p_data#>'{ack,audience}';
      if v_aud is not null and jsonb_typeof(v_aud) <> 'object' then raise exception 'The default audience must be an object'; end if;
      v_n := app.policy_int(p_data, '{ack,dueDays}');
      if v_n is null or v_n not between 1 and 365 then raise exception 'Due days must be between 1 and 365'; end if;
      v_n := app.policy_int(p_data, '{ack,remindBeforeDays}');
      if v_n is null or v_n not between 0 and 60 then raise exception 'Reminder before the due date must be 0 to 60 days'; end if;
      v_n := app.policy_int(p_data, '{ack,overdueEveryDays}');
      if v_n is null or v_n not between 1 and 60 then raise exception 'Reminder interval when overdue must be 1 to 60 days'; end if;
      if length(coalesce(p_data#>>'{ack,statement}', '')) > 500 then raise exception 'The statement is at most 500 characters'; end if;
    end if;
  else
    if coalesce(p_data#>>'{counts,frequency}', 'shift_change') not in ('shift_change', 'daily', 'weekly', 'monthly', 'none') then
      raise exception 'Unknown count frequency';
    end if;
  end if;

  insert into public.module_policies as mp (tenant_id, module, data)
  values (app.tenant_id(), p_module, p_data)
  on conflict (tenant_id, module) do update
    set data = excluded.data, version = mp.version + 1, updated_by = auth.uid(), updated_at = clock_timestamp()
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.save_module_policy(text, jsonb) from public, anon;
grant execute on function app.save_module_policy(text, jsonb) to authenticated;

-- Audiences: also by rank (members.rank_id) and shift (current primary assignment's shift).
create or replace function app.resolve_audience(p_tenant uuid, p_audience jsonb) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.id from public.members m
  where m.tenant_id = p_tenant and m.status <> 'separated'
    and (
      coalesce((p_audience->>'all')::boolean, false)
      or exists (
        select 1 from public.member_assignments a
        join public.org_units ou on ou.id = a.org_unit_id
        join public.org_units tgt on tgt.tenant_id = p_tenant
          and tgt.id in (select x::uuid from jsonb_array_elements_text(coalesce(p_audience->'org_unit_ids', '[]'::jsonb)) x)
        where a.member_id = m.id and a.is_primary and a.effective @> current_date and ou.path operator(extensions.<@) tgt.path)
      or exists (
        select 1 from public.role_grants g
        where g.member_id = m.id and g.valid @> now()
          and g.role_id in (select x::uuid from jsonb_array_elements_text(coalesce(p_audience->'role_ids', '[]'::jsonb)) x))
      or m.rank_id in (select x::uuid from jsonb_array_elements_text(coalesce(p_audience->'rank_ids', '[]'::jsonb)) x)
      or exists (
        select 1 from public.member_assignments a
        where a.member_id = m.id and a.is_primary and a.effective @> current_date
          and a.shift_id in (select x::uuid from jsonb_array_elements_text(coalesce(p_audience->'shift_ids', '[]'::jsonb)) x))
    )
$$;
revoke execute on function app.resolve_audience(uuid, jsonb) from public, anon, authenticated;

create or replace function app.assign_reading(p_version uuid, p_audience jsonb, p_due_on date, p_statement text, p_require_typed boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_ver public.document_versions;
  v_today date := app.today();
begin
  if not app.has_permission_dept('sog.assign') then raise exception 'not allowed: sog.assign required'; end if;
  select * into v_ver from public.document_versions where id = p_version and tenant_id = v_tenant;
  if v_ver.id is null then raise exception 'unknown version'; end if;
  if v_ver.status <> 'published' then raise exception 'Only a published version can be assigned'; end if;
  if p_audience is null or jsonb_typeof(p_audience) <> 'object'
     or not (coalesce((p_audience->>'all')::boolean, false)
             or jsonb_array_length(coalesce(p_audience->'org_unit_ids', '[]'::jsonb)) > 0
             or jsonb_array_length(coalesce(p_audience->'role_ids', '[]'::jsonb)) > 0
             or jsonb_array_length(coalesce(p_audience->'rank_ids', '[]'::jsonb)) > 0
             or jsonb_array_length(coalesce(p_audience->'shift_ids', '[]'::jsonb)) > 0) then
    raise exception 'Choose who should read it';
  end if;
  if not exists (select 1 from app.resolve_audience(v_tenant, p_audience)) then raise exception 'No active members match that audience'; end if;
  if p_due_on is not null and p_due_on < v_today then raise exception 'The due date cannot be in the past'; end if;
  if exists (select 1 from public.required_readings where version_id = p_version and closed_at is null) then
    raise exception 'That version already has an open reading';
  end if;
  return app.create_reading(v_tenant, p_version, p_audience, p_due_on, p_statement, p_require_typed);
end $$;
revoke execute on function app.assign_reading(uuid, jsonb, date, text, boolean) from public, anon;
grant execute on function app.assign_reading(uuid, jsonb, date, text, boolean) to authenticated;

-- Reminder kinds: 'before' is the before-due reminder at a configured number of days other than 7.
alter table public.reading_reminders drop constraint reading_reminders_kind_check;
alter table public.reading_reminders add constraint reading_reminders_kind_check
  check (kind in ('assigned', 'before_7', 'before', 'due', 'overdue'));

-- Daily job: as before, but the before-due day count and the overdue interval come from the department's
-- documents policy (ack.remindBeforeDays, 0 = off; ack.overdueEveryDays). Defaults: 7 and 7.
create or replace function app.send_reading_reminders() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_r record;
  v_a record;
  v_today date;
  v_kind text;
  v_sent int := 0;
  v_rows int;
  v_title text;
  v_before int;
  v_every int;
  v_policy jsonb;
begin
  if auth.uid() is not null and not app.has_permission_dept('sog.assign') then raise exception 'not allowed: sog.assign required'; end if;
  for v_r in select r.*, d.title, v.label from public.required_readings r
             join public.documents d on d.id = r.document_id
             join public.document_versions v on v.id = r.version_id
             where r.closed_at is null and v.status = 'published'
               and (auth.uid() is null or r.tenant_id = app.tenant_id()) loop
    perform app.sync_reading_assignees(v_r.id);
    select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = v_r.tenant_id;
    select data into v_policy from public.module_policies where tenant_id = v_r.tenant_id and module = 'documents';
    v_before := coalesce(app.policy_int(v_policy, '{ack,remindBeforeDays}'), 7);
    v_every := greatest(coalesce(app.policy_int(v_policy, '{ack,overdueEveryDays}'), 7), 1);
    for v_a in select a.member_id from public.reading_assignees a
               join public.members m on m.id = a.member_id and m.status <> 'separated'
               where a.reading_id = v_r.id
                 and not exists (select 1 from public.acknowledgements k where k.reading_id = v_r.id and k.member_id = a.member_id) loop
      v_kind := null;
      if not exists (select 1 from public.reading_reminders x where x.reading_id = v_r.id and x.member_id = v_a.member_id and x.kind = 'assigned') then
        v_kind := 'assigned';
      elsif v_r.due_on is not null and v_before > 0 and v_r.due_on - v_today = v_before then
        v_kind := case when v_before = 7 then 'before_7' else 'before' end;
      elsif v_r.due_on is not null and v_r.due_on = v_today then v_kind := 'due';
      elsif v_r.due_on is not null and v_today > v_r.due_on
            and not exists (select 1 from public.reading_reminders x where x.reading_id = v_r.id and x.member_id = v_a.member_id
                            and x.kind = 'overdue' and x.sent_on > v_today - v_every) then v_kind := 'overdue';
      end if;
      continue when v_kind is null;
      insert into public.reading_reminders (tenant_id, reading_id, member_id, sent_on, kind)
      values (v_r.tenant_id, v_r.id, v_a.member_id, v_today, v_kind) on conflict do nothing;
      get diagnostics v_rows = row_count;
      continue when v_rows = 0;
      v_title := case v_kind
        when 'assigned' then 'New required reading: ' || v_r.title
        when 'before_7' then 'Required reading due in 7 days: ' || v_r.title
        when 'before' then 'Required reading due in ' || v_before || ' days: ' || v_r.title
        when 'due' then 'Required reading due today: ' || v_r.title
        else 'Required reading is overdue: ' || v_r.title end;
      perform app.notify_internal(v_a.member_id, 'reading-reminder', v_title,
        'Please read ' || v_r.title || ' (' || v_r.label || ') and acknowledge it.', '/sogs');
      v_sent := v_sent + 1;
    end loop;
  end loop;
  return v_sent;
end $$;
revoke execute on function app.send_reading_reminders() from public, anon;
grant execute on function app.send_reading_reminders() to authenticated, service_role;
