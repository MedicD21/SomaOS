-- Schedule structure (research 06 §1.2, §1.9, §5 items 13–14), generic for any department:
--
-- * schedule_groups      Groups of units that share a shift pattern ("Medic units" 06:00, "Command" 07:30).
--                        Each names a pattern key (config_versions kind 'schedule.pattern'); units link to a
--                        group through org_units.schedule_group_id. Units with no group follow 'default'.
-- * seats.splits         Ways a seat's shift may be split: [{label, breaks: [hours after the shift start]}],
--                        e.g. [{"label": "06–12 / 12–06", "breaks": [6]}].
-- * schedule_settings    One row per department: the operational day start ("Split Time of Day", HH:MM; null =
--                        the default pattern's start) and the most hours of an open shift each employment type
--                        may claim (e.g. {"career_full_time": 12}: full-time members claim halves, not 24 h).
-- * schedule_view_prefs  Saved filters for the daily and month views; private to their author.
-- * open_shift_claims.claim_during  A claim on part of an open shift (null = the whole shift). Approving a part
--                        fills it and re-posts the rest as new open shifts; pending claims that fit the rest move.
--
-- Writes go only through the functions below, which check scope in SQL. Rows are archived, never deleted.

create table public.schedule_groups (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(trim(label)) between 1 and 80),
  pattern_key text not null default 'default' check (pattern_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  sort int not null default 0,
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  unique (tenant_id, key),
  unique (tenant_id, id)
);

alter table public.org_units add column schedule_group_id uuid;
alter table public.org_units add constraint org_units_schedule_group_fk
  foreign key (tenant_id, schedule_group_id) references public.schedule_groups(tenant_id, id);
create index org_units_schedule_group_idx on public.org_units (tenant_id, schedule_group_id) where schedule_group_id is not null;

alter table public.seats add column splits jsonb not null default '[]' check (jsonb_typeof(splits) = 'array');

create table public.schedule_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  id uuid not null default gen_random_uuid() unique,
  day_start text check (day_start is null or day_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  claim_max_hours jsonb not null default '{}' check (jsonb_typeof(claim_max_hours) = 'object'),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table public.schedule_view_prefs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  view text not null check (view in ('daily', 'month')),
  name text not null check (length(trim(name)) between 1 and 60),
  settings jsonb not null default '{}' check (jsonb_typeof(settings) = 'object' and length(settings::text) <= 4000),
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index schedule_view_prefs_one_name on public.schedule_view_prefs (tenant_id, user_id, view, lower(name))
  where status = 'active';

alter table public.open_shift_claims add column claim_during tstzrange check (claim_during is null or not isempty(claim_during));

-- RLS --------------------------------------------------------------------------------------------
alter table public.schedule_groups enable row level security;
alter table public.schedule_settings enable row level security;
alter table public.schedule_view_prefs enable row level security;

create policy tenant_read on public.schedule_groups for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.schedule_settings for select to authenticated using (tenant_id = app.tenant_id());
create policy own_read on public.schedule_view_prefs for select to authenticated
  using (tenant_id = app.tenant_id() and user_id = auth.uid());

revoke insert, update, delete, truncate on public.schedule_groups, public.schedule_settings, public.schedule_view_prefs
  from authenticated, anon;

create trigger audit after insert or update or delete on public.schedule_groups
  for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.schedule_settings
  for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.schedule_view_prefs
  for each row execute function app.audit_trigger();

-- Functions --------------------------------------------------------------------------------------
create or replace function app.require_schedule_config() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.has_permission_dept('scheduling.config.manage') then
    raise exception 'not allowed: department-wide scheduling.config.manage required';
  end if;
end $$;
revoke execute on function app.require_schedule_config() from public, anon, authenticated;

-- Creates (p_id null) or updates a schedule group. The key cannot change once created.
create or replace function app.save_schedule_group(p_id uuid, p_key text, p_label text, p_pattern_key text, p_sort int)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_label text := trim(coalesce(p_label, ''));
  v_id uuid;
begin
  perform app.require_schedule_config();
  if coalesce(p_pattern_key, '') !~ '^[a-z][a-z0-9_]{0,39}$' then
    raise exception 'The pattern key must be lowercase letters, digits and underscores';
  end if;
  if length(v_label) not between 1 and 80 then raise exception 'A name of 1 to 80 characters is required'; end if;
  if p_id is null then
    if coalesce(p_key, '') !~ '^[a-z][a-z0-9_]{0,39}$' then
      raise exception 'The key must be lowercase letters, digits and underscores';
    end if;
    if exists (select 1 from public.schedule_groups g where g.tenant_id = v_tenant and g.key = p_key) then
      raise exception 'A schedule with the key "%" already exists', p_key;
    end if;
    insert into public.schedule_groups (tenant_id, key, label, pattern_key, sort)
    values (v_tenant, p_key, v_label, p_pattern_key, coalesce(p_sort, 0)) returning id into v_id;
  else
    update public.schedule_groups set label = v_label, pattern_key = p_pattern_key, sort = coalesce(p_sort, sort)
    where id = p_id and tenant_id = v_tenant returning id into v_id;
    if v_id is null then raise exception 'That schedule was not found'; end if;
  end if;
  return v_id;
end $$;
revoke execute on function app.save_schedule_group(uuid, text, text, text, int) from public, anon;
grant execute on function app.save_schedule_group(uuid, text, text, text, int) to authenticated;

create or replace function app.set_schedule_group_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_schedule_config();
  if p_status not in ('active', 'archived') then raise exception 'Unknown status'; end if;
  update public.schedule_groups set status = p_status where id = p_id and tenant_id = app.tenant_id();
  if not found then raise exception 'That schedule was not found'; end if;
end $$;
revoke execute on function app.set_schedule_group_status(uuid, text) from public, anon;
grant execute on function app.set_schedule_group_status(uuid, text) to authenticated;

-- Puts a unit in a schedule group (null = the department's default pattern).
create or replace function app.set_unit_schedule_group(p_unit uuid, p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid := app.tenant_id();
begin
  perform app.require_schedule_config();
  if p_group is not null and not exists (
    select 1 from public.schedule_groups g where g.id = p_group and g.tenant_id = v_tenant and g.status = 'active') then
    raise exception 'That schedule is archived or does not exist';
  end if;
  update public.org_units set schedule_group_id = p_group where id = p_unit and tenant_id = v_tenant;
  if not found then raise exception 'That unit was not found'; end if;
end $$;
revoke execute on function app.set_unit_schedule_group(uuid, uuid) from public, anon;
grant execute on function app.set_unit_schedule_group(uuid, uuid) to authenticated;

-- Replaces a seat's split options. Each option: a label (1–60 characters) and 1–4 breaks, ascending,
-- each more than 0 and less than 48 hours after the shift start. At most 6 options.
create or replace function app.set_seat_splits(p_seat uuid, p_splits jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_opt jsonb;
  v_prev numeric;
  v_b jsonb;
begin
  perform app.require_schedule_config();
  if p_splits is null or jsonb_typeof(p_splits) <> 'array' or jsonb_array_length(p_splits) > 6 then
    raise exception 'Splits must be a list of at most 6 split options';
  end if;
  for v_opt in select * from jsonb_array_elements(p_splits) loop
    if jsonb_typeof(v_opt) <> 'object' or jsonb_typeof(v_opt -> 'label') <> 'string'
       or length(trim(v_opt ->> 'label')) not between 1 and 60
       or jsonb_typeof(v_opt -> 'breaks') <> 'array' or jsonb_array_length(v_opt -> 'breaks') not between 1 and 4 then
      raise exception 'Each split needs a name and 1 to 4 split times';
    end if;
    v_prev := 0;
    for v_b in select * from jsonb_array_elements(v_opt -> 'breaks') loop
      if jsonb_typeof(v_b) <> 'number' or (v_b #>> '{}')::numeric <= v_prev or (v_b #>> '{}')::numeric >= 48 then
        raise exception 'Split times must be hours after the shift start, in order, between 0 and 48';
      end if;
      v_prev := (v_b #>> '{}')::numeric;
    end loop;
  end loop;
  update public.seats set splits = p_splits where id = p_seat and tenant_id = app.tenant_id();
  if not found then raise exception 'That seat was not found'; end if;
end $$;
revoke execute on function app.set_seat_splits(uuid, jsonb) from public, anon;
grant execute on function app.set_seat_splits(uuid, jsonb) to authenticated;

-- Saves the department's schedule settings. p_claim_max_hours: {employment_type: hours (1–48) or null to clear}.
create or replace function app.save_schedule_settings(p_day_start text, p_claim_max_hours jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_clean jsonb := '{}';
  v_k text;
  v_v jsonb;
begin
  perform app.require_schedule_config();
  if p_day_start is not null and p_day_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'The day start must be a time as HH:MM';
  end if;
  if p_claim_max_hours is null or jsonb_typeof(p_claim_max_hours) <> 'object' then
    raise exception 'Claim limits must be an object of employment type to hours';
  end if;
  for v_k, v_v in select * from jsonb_each(p_claim_max_hours) loop
    if v_k not in ('career_full_time', 'career_part_time', 'volunteer', 'per_diem', 'other') then
      raise exception 'Unknown employment type: %', v_k;
    end if;
    continue when jsonb_typeof(v_v) = 'null';
    if jsonb_typeof(v_v) <> 'number' or (v_v #>> '{}')::numeric not between 1 and 48 then
      raise exception 'A claim limit must be between 1 and 48 hours';
    end if;
    v_clean := v_clean || jsonb_build_object(v_k, v_v);
  end loop;
  insert into public.schedule_settings (tenant_id, day_start, claim_max_hours)
  values (app.tenant_id(), p_day_start, v_clean)
  on conflict (tenant_id) do update
    set day_start = excluded.day_start, claim_max_hours = excluded.claim_max_hours, updated_by = auth.uid(), updated_at = now();
end $$;
revoke execute on function app.save_schedule_settings(text, jsonb) from public, anon;
grant execute on function app.save_schedule_settings(text, jsonb) to authenticated;

-- Saves (or replaces, by name, case-insensitive) one of the caller's own saved views.
create or replace function app.save_schedule_view_pref(p_view text, p_name text, p_settings jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := trim(coalesce(p_name, ''));
  v_id uuid;
begin
  if auth.uid() is null or app.tenant_id() is null then raise exception 'not signed in to a department'; end if;
  if p_view not in ('daily', 'month') then raise exception 'Unknown view: %', p_view; end if;
  if length(v_name) not between 1 and 60 then raise exception 'A name of 1 to 60 characters is required'; end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or length(p_settings::text) > 4000 then
    raise exception 'The saved view settings are not valid';
  end if;
  update public.schedule_view_prefs set settings = p_settings, name = v_name, updated_at = now()
  where tenant_id = app.tenant_id() and user_id = auth.uid() and view = p_view and lower(name) = lower(v_name) and status = 'active'
  returning id into v_id;
  if v_id is null then
    insert into public.schedule_view_prefs (tenant_id, user_id, view, name, settings)
    values (app.tenant_id(), auth.uid(), p_view, v_name, p_settings) returning id into v_id;
  end if;
  return v_id;
end $$;
revoke execute on function app.save_schedule_view_pref(text, text, jsonb) from public, anon;
grant execute on function app.save_schedule_view_pref(text, text, jsonb) to authenticated;

create or replace function app.archive_schedule_view_pref(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.schedule_view_prefs set status = 'archived', updated_at = now()
  where id = p_id and tenant_id = app.tenant_id() and user_id = auth.uid() and status = 'active';
  if not found then raise exception 'That saved view was not found'; end if;
end $$;
revoke execute on function app.archive_schedule_view_pref(uuid) from public, anon;
grant execute on function app.archive_schedule_view_pref(uuid) to authenticated;

-- Claims an open shift, or part of it ([p_start, p_end) inside it; both null = the whole shift). The
-- department may limit how many hours each employment type claims (schedule_settings.claim_max_hours).
-- Alignment to the seat's split times is checked by the application before calling this.
create or replace function app.claim_open_shift_part(p_open uuid, p_start timestamptz, p_end timestamptz, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := app.my_member_id();
  v_o public.open_shifts;
  v_piece tstzrange;
  v_max numeric;
  v_hours numeric;
  v_type text;
  v_id uuid;
begin
  if not app.has_permission('scheduling.openshift.claim') then raise exception 'not allowed: scheduling.openshift.claim required'; end if;
  if v_me is null then raise exception 'not a member of this department'; end if;
  select * into v_o from public.open_shifts where id = p_open and tenant_id = app.tenant_id();
  if v_o.id is null or v_o.status <> 'open' or lower(v_o.during) <= now() then raise exception 'That open shift is no longer open'; end if;
  if (p_start is null) <> (p_end is null) then raise exception 'Give both the start and the end of the piece'; end if;
  if p_start is null then
    v_piece := v_o.during;
  else
    if p_end <= p_start then raise exception 'The end must be after the start'; end if;
    v_piece := tstzrange(p_start, p_end);
    if not (v_o.during @> v_piece) then raise exception 'Choose a piece inside the open shift'; end if;
  end if;

  select m.employment_type into v_type from public.members m where m.id = v_me;
  select (s.claim_max_hours ->> v_type)::numeric into v_max from public.schedule_settings s where s.tenant_id = v_o.tenant_id;
  v_hours := round(extract(epoch from upper(v_piece) - lower(v_piece)) / 3600.0, 2);
  if v_max is not null and v_hours > v_max then
    raise exception 'Members of your employment type may claim at most % h of an open shift; this piece is % h', v_max, v_hours;
  end if;

  if exists (select 1 from public.shift_assignments a
             where a.member_id = v_me and a.status = 'scheduled' and a.type <> 'kelly' and a.during && v_piece) then
    raise exception 'You are already scheduled during that time';
  end if;
  if exists (select 1 from public.open_shift_claims c where c.open_shift_id = p_open and c.member_id = v_me and c.status = 'pending') then
    raise exception 'You already have a claim on this shift';
  end if;
  insert into public.open_shift_claims (tenant_id, open_shift_id, member_id, note, claim_during)
  values (v_o.tenant_id, p_open, v_me, nullif(trim(coalesce(p_note, '')), ''),
          case when v_piece = v_o.during then null else v_piece end)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.claim_open_shift_part(uuid, timestamptz, timestamptz, text) from public, anon;
grant execute on function app.claim_open_shift_part(uuid, timestamptz, timestamptz, text) to authenticated;

-- The whole-shift claim now applies the same rules (including the employment type limit).
create or replace function app.claim_open_shift(p_open uuid, p_note text) returns uuid
language sql security definer set search_path = '' as $$
  select app.claim_open_shift_part(p_open, null, null, p_note)
$$;
revoke execute on function app.claim_open_shift(uuid, text) from public, anon;
grant execute on function app.claim_open_shift(uuid, text) to authenticated;

-- Approve (creating the assignment for the claimed piece) or deny a claim. When only part of the open
-- shift is claimed, the rest is re-posted as new open shifts and pending claims that fit them move there;
-- claims that overlap the filled piece are superseded. Otherwise as before (20261124000023).
create or replace function app.decide_claim(p_claim uuid, p_approve boolean, p_note text, p_override text default null, p_acting boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_c public.open_shift_claims;
  v_o public.open_shifts;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_override text := nullif(trim(coalesce(p_override, '')), '');
  v_piece tstzrange;
  v_asg uuid;
  v_before tstzrange;
  v_after tstzrange;
  v_before_id uuid;
  v_after_id uuid;
  v_other record;
begin
  select * into v_c from public.open_shift_claims where id = p_claim and tenant_id = app.tenant_id() for update;
  if v_c.id is null then raise exception 'unknown claim'; end if;
  select * into v_o from public.open_shifts where id = v_c.open_shift_id for update;
  if v_c.member_id is not distinct from app.my_member_id()
     or not app.can_write_assignment('scheduling.roster.edit', v_o.seat_id) then
    raise exception 'not in your scope: deciding needs roster edit at the station, and not for your own claim';
  end if;
  if v_c.status <> 'pending' then raise exception 'This claim is no longer pending'; end if;

  if not p_approve then
    update public.open_shift_claims set status = 'denied', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = v_c.id;
    perform app.notify_internal(v_c.member_id, 'open_shift', 'Open shift claim denied', 'Your claim on an open shift was not approved.', '/open-shifts');
    return;
  end if;

  if v_o.status <> 'open' or lower(v_o.during) <= now() then raise exception 'That open shift is no longer open'; end if;
  if v_override is not null then
    if length(v_override) < 5 then raise exception 'an override reason of at least 5 characters is required'; end if;
    if not app.can_write_assignment('scheduling.qualification.override', v_o.seat_id) then
      raise exception 'not in your scope: overriding needs qualification override at the station';
    end if;
  end if;
  v_piece := coalesce(v_c.claim_during, v_o.during);

  insert into public.shift_assignments (tenant_id, member_id, seat_id, during, type, source, acting, override_reason, explain)
  values (v_o.tenant_id, v_c.member_id, v_o.seat_id, v_piece, v_o.type, 'manual', coalesce(p_acting, false), v_override,
          jsonb_build_array(jsonb_build_object('rule', 'open_shift',
            'message', case when v_piece = v_o.during then 'Filled from an open shift' else 'Filled from part of an open shift' end)))
  returning id into v_asg;

  update public.open_shifts set status = 'filled', filled_assignment_id = v_asg, updated_at = now() where id = v_o.id;
  update public.open_shift_claims
     set status = 'approved', decided_by = auth.uid(), decided_at = now(), decision_note = v_note, override_reason = v_override
   where id = v_c.id;
  perform app.notify_internal(v_c.member_id, 'open_shift', 'Open shift claim approved', 'You were approved for an open shift. It is on your schedule.', '/schedule');

  -- Re-post what is left before and after the filled piece.
  v_before := tstzrange(lower(v_o.during), lower(v_piece));
  v_after := tstzrange(upper(v_piece), upper(v_o.during));
  if not isempty(v_before) then
    insert into public.open_shifts (tenant_id, seat_id, during, type, reason)
    values (v_o.tenant_id, v_o.seat_id, v_before, v_o.type, v_o.reason) returning id into v_before_id;
  end if;
  if not isempty(v_after) then
    insert into public.open_shifts (tenant_id, seat_id, during, type, reason)
    values (v_o.tenant_id, v_o.seat_id, v_after, v_o.type, v_o.reason) returning id into v_after_id;
  end if;

  for v_other in select id, member_id, coalesce(claim_during, v_o.during) as piece
                 from public.open_shift_claims where open_shift_id = v_o.id and status = 'pending' and id <> v_c.id loop
    if v_before_id is not null and v_before @> v_other.piece then
      update public.open_shift_claims set open_shift_id = v_before_id,
             claim_during = case when v_other.piece = v_before then null else v_other.piece end
       where id = v_other.id;
    elsif v_after_id is not null and v_after @> v_other.piece then
      update public.open_shift_claims set open_shift_id = v_after_id,
             claim_during = case when v_other.piece = v_after then null else v_other.piece end
       where id = v_other.id;
    else
      update public.open_shift_claims set status = 'superseded' where id = v_other.id;
      perform app.notify_internal(v_other.member_id, 'open_shift', 'Open shift filled', 'An open shift you claimed was filled by someone else.', '/open-shifts');
    end if;
  end loop;
end $$;
revoke execute on function app.decide_claim(uuid, boolean, text, text, boolean) from public, anon;
grant execute on function app.decide_claim(uuid, boolean, text, text, boolean) to authenticated;
