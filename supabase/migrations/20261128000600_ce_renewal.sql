-- CE renewal tracking: credit buckets, versioned renewal profiles per credential type, course credit and
-- administrator allocation overrides. Plan: docs/superpowers/plans/2026-11-27-leave-audience-and-ce-renewal.md §2.
--
-- Nothing here names a registry or a state: buckets, profiles and every hour figure are tenant data.
-- Credit is NOT copied anywhere: it is computed from training attendance (training_attendance_current) and the
-- course's credit lines every time it is read, so completing a class applies it to every matching renewal at once
-- and an attendance correction flows through. Configuration is archived, never deleted. Overrides are append-only.

-- Credit buckets -----------------------------------------------------------------------------------------------
-- A component (e.g. national / local / individual) or a topic inside a component (e.g. airway). Profiles say which
-- buckets they need and how many hours; course credit lines say which buckets a class counts toward.
create table public.ce_buckets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(trim(label)) between 1 and 80),
  kind text not null check (kind in ('component', 'topic')),
  description text check (description is null or length(description) <= 300),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, key),
  unique (tenant_id, id)
);

-- Renewal profiles -----------------------------------------------------------------------------------------------
-- One key per renewal (e.g. "registry_paramedic"), many versions. Drafts are edited in place; an approved version is
-- frozen (rules, key, credential type, start date) and only its end date or archive state can change.
create table public.ce_profiles (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(trim(label)) between 1 and 120),
  credential_type_id uuid not null,
  version int not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'approved', 'archived')),
  rules jsonb not null check (jsonb_typeof(rules) = 'object'),
  is_example boolean not null default false,          -- starter data: figures unverified until someone approves it
  notes text check (notes is null or length(notes) <= 1000),
  source_ref text check (source_ref is null or length(source_ref) <= 300),   -- where the approved figures come from
  effective_from date,
  effective_to date,                                   -- inclusive; null = open ended
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  archived_at timestamptz,
  unique (tenant_id, key, version),
  unique (tenant_id, id),
  check (status <> 'approved' or (effective_from is not null and source_ref is not null)),
  check (effective_to is null or effective_from is null or effective_to >= effective_from),
  foreign key (tenant_id, credential_type_id) references public.credential_types(tenant_id, id),
  constraint ce_profiles_no_overlap exclude using gist (
    tenant_id with =, key with =, (daterange(effective_from, effective_to, '[]')) with &&
  ) where (status = 'approved')
);
create unique index ce_profiles_one_draft on public.ce_profiles (tenant_id, key) where status = 'draft';
create index ce_profiles_type_idx on public.ce_profiles (tenant_id, credential_type_id);

create or replace function app.ce_profiles_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status in ('approved', 'archived') and (
       new.rules is distinct from old.rules or new.key is distinct from old.key or new.version is distinct from old.version
       or new.credential_type_id is distinct from old.credential_type_id or new.effective_from is distinct from old.effective_from
       or new.label is distinct from old.label) then
    raise exception 'An approved profile version cannot be changed; save a new draft instead';
  end if;
  if old.status = 'archived' and new.status <> 'archived' then
    raise exception 'An archived profile version stays archived';
  end if;
  return new;
end $$;
create trigger ce_profiles_guard before update on public.ce_profiles for each row execute function app.ce_profiles_guard();

-- Course credit ------------------------------------------------------------------------------------------------------
-- How a catalog course counts. profile_key null = every profile; hours null = all the hours the member attended.
-- Replacing a course's lines archives the old ones (history stays readable).
alter table public.training_courses
  add column ce_course_number text check (ce_course_number is null or length(ce_course_number) <= 60),
  add column delivery_format text check (delivery_format is null or delivery_format ~ '^[A-Za-z0-9_-]{1,20}$');

create table public.ce_course_credits (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  course_id uuid not null,
  profile_key text check (profile_key is null or profile_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  component_key text not null,
  topic_key text,
  hours numeric(5,2) check (hours is null or (hours > 0 and hours <= 999)),
  position int not null default 0,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, course_id) references public.training_courses(tenant_id, id),
  foreign key (tenant_id, component_key) references public.ce_buckets(tenant_id, key),
  foreign key (tenant_id, topic_key) references public.ce_buckets(tenant_id, key)
);
create index ce_course_credits_course_idx on public.ce_course_credits (tenant_id, course_id) where archived_at is null;

-- Allocation overrides (append-only) ----------------------------------------------------------------------------
-- An administrator decides how one class counts for one member in one profile: 'assign' (use these lines), 'exclude'
-- (count nowhere) or 'auto' (back to the course's own lines). The newest row per (enrollment, profile) wins.
create table public.ce_allocation_overrides (
  seq bigint generated always as identity primary key,
  id uuid not null unique default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null,
  enrollment_id uuid not null,
  profile_key text not null check (profile_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  action text not null check (action in ('assign', 'exclude', 'auto')),
  lines jsonb not null default '[]' check (jsonb_typeof(lines) = 'array'),
  reason text not null check (length(trim(reason)) between 5 and 500),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  check (action = 'assign' or lines = '[]'::jsonb),
  check (action <> 'assign' or jsonb_array_length(lines) between 1 and 20),
  foreign key (tenant_id, member_id) references public.members(tenant_id, id),
  foreign key (tenant_id, enrollment_id) references public.training_enrollments(tenant_id, id)
);
create index ce_allocation_overrides_member_idx on public.ce_allocation_overrides (tenant_id, member_id, seq desc);
create trigger forbid_mutation before update or delete on public.ce_allocation_overrides for each row execute function app.forbid_mutation();
create trigger forbid_truncate before truncate on public.ce_allocation_overrides for each statement execute function app.forbid_mutation();

-- Access ---------------------------------------------------------------------------------------------------------
revoke insert, update, delete, truncate on public.ce_buckets, public.ce_profiles, public.ce_course_credits,
  public.ce_allocation_overrides from authenticated, anon;

alter table public.ce_buckets enable row level security;
alter table public.ce_profiles enable row level security;
alter table public.ce_course_credits enable row level security;
alter table public.ce_allocation_overrides enable row level security;

create policy training_read on public.ce_buckets for select to authenticated
  using (tenant_id = app.tenant_id() and app.training_can_read_catalog());
create policy training_read on public.ce_profiles for select to authenticated
  using (tenant_id = app.tenant_id() and app.training_can_read_catalog());
create policy training_read on public.ce_course_credits for select to authenticated
  using (tenant_id = app.tenant_id() and app.training_can_read_catalog());
create policy training_read on public.ce_allocation_overrides for select to authenticated
  using (tenant_id = app.tenant_id() and app.training_can_view_member(member_id));

create trigger audit after insert or update or delete on public.ce_buckets for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.ce_profiles for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.ce_course_credits for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.ce_allocation_overrides for each row execute function app.audit_trigger();

-- Helpers ------------------------------------------------------------------------------------------------------------
create or replace function app.ce_bucket_ok(p_key text, p_kind text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.ce_buckets b where b.tenant_id = app.tenant_id() and b.key = p_key and b.kind = p_kind and b.archived_at is null)
$$;
revoke execute on function app.ce_bucket_ok(text, text) from public, anon, authenticated;

create or replace function app.ce_bucket_label(p_key text) returns text
language sql stable security definer set search_path = '' as $$
  select b.label from public.ce_buckets b where b.tenant_id = app.tenant_id() and b.key = p_key
$$;
revoke execute on function app.ce_bucket_label(text) from public, anon, authenticated;

-- A JSON number in range, or JSON null when p_nullable.
create or replace function app.ce_hours_ok(p_value jsonb, p_nullable boolean) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when p_value is null or jsonb_typeof(p_value) = 'null' then p_nullable
    when jsonb_typeof(p_value) = 'number' then (p_value::text)::numeric >= 0 and (p_value::text)::numeric <= 999
    else false end
$$;
revoke execute on function app.ce_hours_ok(jsonb, boolean) from public, anon, authenticated;

-- Validate a rule set and return it with bucket labels filled in from ce_buckets (a labelled snapshot is stored, so
-- an approved version reads the same even if a bucket is renamed later).
-- Shape: {totalHours, components:[{key, hours, topics:[{key, hours}]}], caps:[{format, maxHours}], overflow}
create or replace function app.ce_normalize_rules(p_rules jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_components jsonb := '[]';
  v_topics jsonb;
  v_caps jsonb := '[]';
  c jsonb; t jsonb; cap jsonb;
  v_keys text[] := '{}';
  v_tkeys text[];
  v_formats text[] := '{}';
  v_overflow text;
begin
  if p_rules is null or jsonb_typeof(p_rules) <> 'object' then raise exception 'Rules must be an object'; end if;
  if not app.ce_hours_ok(p_rules->'totalHours', true) then raise exception 'Total hours must be a number from 0 to 999, or blank'; end if;
  if jsonb_typeof(coalesce(p_rules->'components', 'null')) <> 'array' or jsonb_array_length(p_rules->'components') not between 1 and 20 then
    raise exception 'Add between 1 and 20 components';
  end if;
  for c in select value from jsonb_array_elements(p_rules->'components') loop
    if not app.ce_bucket_ok(c->>'key', 'component') then raise exception 'Unknown component "%"', c->>'key'; end if;
    if (c->>'key') = any (v_keys) then raise exception 'Component "%" is listed twice', c->>'key'; end if;
    v_keys := v_keys || (c->>'key');
    if not app.ce_hours_ok(c->'hours', true) then raise exception 'Hours for "%" must be a number from 0 to 999, or blank', c->>'key'; end if;
    v_topics := '[]';
    v_tkeys := '{}';
    if c ? 'topics' and jsonb_typeof(c->'topics') <> 'null' then
      if jsonb_typeof(c->'topics') <> 'array' or jsonb_array_length(c->'topics') > 30 then raise exception 'Topics must be a list of at most 30'; end if;
      for t in select value from jsonb_array_elements(c->'topics') loop
        if not app.ce_bucket_ok(t->>'key', 'topic') then raise exception 'Unknown topic "%"', t->>'key'; end if;
        if (t->>'key') = any (v_tkeys) then raise exception 'Topic "%" is listed twice', t->>'key'; end if;
        v_tkeys := v_tkeys || (t->>'key');
        if not app.ce_hours_ok(t->'hours', true) then raise exception 'Hours for topic "%" must be a number from 0 to 999, or blank', t->>'key'; end if;
        v_topics := v_topics || jsonb_build_object('key', t->>'key', 'label', app.ce_bucket_label(t->>'key'), 'hours', coalesce(t->'hours', 'null'::jsonb));
      end loop;
    end if;
    v_components := v_components || jsonb_build_object('key', c->>'key', 'label', app.ce_bucket_label(c->>'key'),
      'hours', coalesce(c->'hours', 'null'::jsonb), 'topics', v_topics);
  end loop;
  if p_rules ? 'caps' and jsonb_typeof(p_rules->'caps') <> 'null' then
    if jsonb_typeof(p_rules->'caps') <> 'array' or jsonb_array_length(p_rules->'caps') > 10 then raise exception 'Limits must be a list of at most 10'; end if;
    for cap in select value from jsonb_array_elements(p_rules->'caps') loop
      if coalesce(cap->>'format', '') !~ '^[A-Za-z0-9_-]{1,20}$' then raise exception 'A limit needs a format code (letters, digits, - or _)'; end if;
      if (cap->>'format') = any (v_formats) then raise exception 'Format "%" has two limits', cap->>'format'; end if;
      v_formats := v_formats || (cap->>'format');
      if not app.ce_hours_ok(cap->'maxHours', true) then raise exception 'The limit for "%" must be a number from 0 to 999, or blank', cap->>'format'; end if;
      v_caps := v_caps || jsonb_build_object('format', cap->>'format', 'maxHours', coalesce(cap->'maxHours', 'null'::jsonb));
    end loop;
  end if;
  v_overflow := nullif(p_rules->>'overflow', '');
  if v_overflow is not null and not (v_overflow = any (v_keys)) then raise exception 'The overflow component must be one of the profile''s components'; end if;
  return jsonb_build_object('totalHours', coalesce(p_rules->'totalHours', 'null'::jsonb), 'components', v_components,
                            'caps', v_caps, 'overflow', to_jsonb(v_overflow));
end $$;
revoke execute on function app.ce_normalize_rules(jsonb) from public, anon, authenticated;

-- Every required figure filled in (approval needs this)?
create or replace function app.ce_rules_complete(p_rules jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p_rules->'totalHours') = 'number'
     and not exists (select 1 from jsonb_array_elements(p_rules->'components') c where jsonb_typeof(c.value->'hours') <> 'number')
     and not exists (select 1 from jsonb_array_elements(p_rules->'components') c, jsonb_array_elements(c.value->'topics') t
                     where jsonb_typeof(t.value->'hours') <> 'number')
     and not exists (select 1 from jsonb_array_elements(coalesce(p_rules->'caps', '[]')) x where jsonb_typeof(x.value->'maxHours') <> 'number')
$$;
revoke execute on function app.ce_rules_complete(jsonb) from public, anon;
grant execute on function app.ce_rules_complete(jsonb) to authenticated;

-- Writes: buckets ------------------------------------------------------------------------------------------------------
create or replace function app.save_ce_bucket(p_id uuid, p_key text, p_label text, p_kind text, p_description text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform app.training_need_manager();
  if p_id is null then
    insert into public.ce_buckets (tenant_id, key, label, kind, description)
    values (app.tenant_id(), p_key, trim(p_label), p_kind, nullif(trim(coalesce(p_description, '')), '')) returning id into v_id;
  else
    update public.ce_buckets set label = trim(p_label), description = nullif(trim(coalesce(p_description, '')), '')
     where id = p_id and tenant_id = app.tenant_id() and archived_at is null returning id into v_id;
    if v_id is null then raise exception 'unknown or archived credit bucket'; end if;
  end if;
  return v_id;
end $$;
revoke execute on function app.save_ce_bucket(uuid, text, text, text, text) from public, anon;
grant execute on function app.save_ce_bucket(uuid, text, text, text, text) to authenticated;

create or replace function app.archive_ce_bucket(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.training_need_manager();
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'explain why (at least 5 characters)'; end if;
  update public.ce_buckets set archived_at = now() where id = p_id and tenant_id = app.tenant_id() and archived_at is null;
  if not found then raise exception 'unknown credit bucket'; end if;
end $$;
revoke execute on function app.archive_ce_bucket(uuid, text) from public, anon;
grant execute on function app.archive_ce_bucket(uuid, text) to authenticated;

-- Writes: profiles ------------------------------------------------------------------------------------------------------
-- Save the draft of profile p_key (create it, or a new version after the last one). Returns the draft's id.
create or replace function app.save_ce_profile_draft(p_key text, p_label text, p_credential_type uuid, p_rules jsonb, p_notes text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_type uuid;
  v_rules jsonb;
begin
  perform app.training_need_manager();
  if not exists (select 1 from public.credential_types ct where ct.id = p_credential_type and ct.tenant_id = app.tenant_id() and ct.status = 'active') then
    raise exception 'Choose an active credential type';
  end if;
  select credential_type_id into v_type from public.ce_profiles where tenant_id = app.tenant_id() and key = p_key order by version desc limit 1;
  if v_type is not null and v_type <> p_credential_type then
    raise exception 'This profile belongs to another credential type; start a new profile instead';
  end if;
  if exists (select 1 from public.ce_profiles where tenant_id = app.tenant_id() and key = p_key and archived_at is not null) then
    raise exception 'That profile is archived';
  end if;
  v_rules := app.ce_normalize_rules(p_rules);
  update public.ce_profiles set label = trim(p_label), rules = v_rules, notes = nullif(trim(coalesce(p_notes, '')), '')
   where tenant_id = app.tenant_id() and key = p_key and status = 'draft' returning id into v_id;
  if v_id is null then
    insert into public.ce_profiles (tenant_id, key, label, credential_type_id, version, rules, notes)
    values (app.tenant_id(), p_key, trim(p_label), p_credential_type,
            coalesce((select max(version) from public.ce_profiles where tenant_id = app.tenant_id() and key = p_key), 0) + 1,
            v_rules, nullif(trim(coalesce(p_notes, '')), ''))
    returning id into v_id;
  end if;
  return v_id;
end $$;
revoke execute on function app.save_ce_profile_draft(text, text, uuid, jsonb, text) from public, anon;
grant execute on function app.save_ce_profile_draft(text, text, uuid, jsonb, text) to authenticated;

-- Approve a draft from p_from. Every figure must be filled in and the source named. An earlier open-ended approved
-- version ends the day before; any other overlap is refused.
create or replace function app.approve_ce_profile(p_id uuid, p_from date, p_source text)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ce_profiles;
begin
  perform app.training_need_manager();
  select * into v from public.ce_profiles where id = p_id and tenant_id = app.tenant_id() for update;
  if v.id is null or v.status <> 'draft' then raise exception 'Only a draft can be approved'; end if;
  if p_from is null then raise exception 'Choose when this version takes effect'; end if;
  if length(trim(coalesce(p_source, ''))) < 5 then raise exception 'Say where these hour figures come from (at least 5 characters)'; end if;
  if not app.ce_rules_complete(v.rules) then raise exception 'Fill in every hour figure before approving'; end if;
  update public.ce_profiles set effective_to = p_from - 1
   where tenant_id = app.tenant_id() and key = v.key and status = 'approved' and effective_to is null and effective_from < p_from;
  begin
    update public.ce_profiles
       set status = 'approved', effective_from = p_from, source_ref = trim(p_source), is_example = false,
           approved_by = auth.uid(), approved_at = now()
     where id = p_id;
  exception when exclusion_violation then
    raise exception 'That date overlaps another approved version of this profile';
  end;
end $$;
revoke execute on function app.approve_ce_profile(uuid, date, text) from public, anon;
grant execute on function app.approve_ce_profile(uuid, date, text) to authenticated;

-- Archive every version of a profile (renewals stop showing it).
create or replace function app.archive_ce_profile(p_key text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.training_need_manager();
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'explain why (at least 5 characters)'; end if;
  update public.ce_profiles set status = 'archived', archived_at = now()
   where tenant_id = app.tenant_id() and key = p_key and archived_at is null;
  if not found then raise exception 'unknown renewal profile'; end if;
end $$;
revoke execute on function app.archive_ce_profile(text, text) from public, anon;
grant execute on function app.archive_ce_profile(text, text) to authenticated;

-- Writes: course credit ----------------------------------------------------------------------------------------------
-- Validate credit lines [{profileKey?, component, topic?, hours?}]; raise on the first problem.
create or replace function app.ce_check_lines(p_lines jsonb, p_allow_empty boolean) returns void
language plpgsql stable security definer set search_path = '' as $$
declare l jsonb;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'Credit lines must be a list'; end if;
  if jsonb_array_length(p_lines) > 20 then raise exception 'At most 20 credit lines'; end if;
  if not p_allow_empty and jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one credit line'; end if;
  for l in select value from jsonb_array_elements(p_lines) loop
    if not app.ce_bucket_ok(l->>'component', 'component') then raise exception 'Unknown component "%"', l->>'component'; end if;
    if nullif(l->>'topic', '') is not null and not app.ce_bucket_ok(l->>'topic', 'topic') then raise exception 'Unknown topic "%"', l->>'topic'; end if;
    if jsonb_typeof(coalesce(l->'hours', 'null')) <> 'null'
       and (jsonb_typeof(l->'hours') <> 'number' or (l->>'hours')::numeric <= 0 or (l->>'hours')::numeric > 999) then
      raise exception 'Credit hours must be more than 0, or blank for all attended hours';
    end if;
    if nullif(l->>'profileKey', '') is not null
       and not exists (select 1 from public.ce_profiles p where p.tenant_id = app.tenant_id() and p.key = l->>'profileKey' and p.archived_at is null) then
      raise exception 'Unknown renewal profile "%"', l->>'profileKey';
    end if;
  end loop;
end $$;
revoke execute on function app.ce_check_lines(jsonb, boolean) from public, anon, authenticated;

-- Replace a course's CE credit (archives the current lines) and set its course number and delivery format.
create or replace function app.save_ce_course_credit(p_course uuid, p_course_number text, p_format text, p_lines jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare
  l jsonb;
  n int := 0;
begin
  perform app.training_need_manager();
  if not exists (select 1 from public.training_courses c where c.id = p_course and c.tenant_id = app.tenant_id() and c.archived_at is null) then
    raise exception 'unknown or archived training course';
  end if;
  perform app.ce_check_lines(p_lines, true);
  update public.training_courses
     set ce_course_number = nullif(trim(coalesce(p_course_number, '')), ''), delivery_format = nullif(trim(coalesce(p_format, '')), '')
   where id = p_course;
  update public.ce_course_credits set archived_at = now() where tenant_id = app.tenant_id() and course_id = p_course and archived_at is null;
  for l in select value from jsonb_array_elements(p_lines) loop
    insert into public.ce_course_credits (tenant_id, course_id, profile_key, component_key, topic_key, hours, position)
    values (app.tenant_id(), p_course, nullif(l->>'profileKey', ''), l->>'component', nullif(l->>'topic', ''),
            case when jsonb_typeof(coalesce(l->'hours', 'null')) = 'number' then (l->>'hours')::numeric end, n);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function app.save_ce_course_credit(uuid, text, text, jsonb) from public, anon;
grant execute on function app.save_ce_course_credit(uuid, text, text, jsonb) to authenticated;

-- Writes: overrides ----------------------------------------------------------------------------------------------------
-- Decide how one class counts for its member in one profile. Department-wide training.attendance.manage; nobody
-- overrides their own credit.
create or replace function app.override_ce_allocation(p_enrollment uuid, p_profile_key text, p_action text, p_lines jsonb, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_member uuid;
  v_id uuid;
begin
  if not app.has_permission_dept('training.attendance.manage') then
    raise exception 'not allowed: department-wide training.attendance.manage required';
  end if;
  select e.member_id into v_member from public.training_enrollments e where e.id = p_enrollment and e.tenant_id = app.tenant_id();
  if v_member is null then raise exception 'unknown class record'; end if;
  if v_member = app.my_member_id() then raise exception 'You cannot change how your own CE counts'; end if;
  if not exists (select 1 from public.ce_profiles p where p.tenant_id = app.tenant_id() and p.key = p_profile_key and p.archived_at is null) then
    raise exception 'unknown renewal profile';
  end if;
  if p_action not in ('assign', 'exclude', 'auto') then raise exception 'unknown override'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'explain why (at least 5 characters)'; end if;
  if p_action = 'assign' then perform app.ce_check_lines(p_lines, false); end if;
  insert into public.ce_allocation_overrides (tenant_id, member_id, enrollment_id, profile_key, action, lines, reason)
  values (app.tenant_id(), v_member, p_enrollment, p_profile_key, p_action,
          case when p_action = 'assign' then p_lines else '[]'::jsonb end, trim(p_reason))
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.override_ce_allocation(uuid, text, text, jsonb, text) from public, anon;
grant execute on function app.override_ce_allocation(uuid, text, text, jsonb, text) to authenticated;

-- Reads (batched by member; only members the caller may see) -----------------------------------------------------------
-- Each member's current credential (newest active row) for every credential type that has a renewal profile.
create or replace function app.ce_renewal_credentials(p_members uuid[])
returns table (member_id uuid, credential_id uuid, type_id uuid, type_label text, number text, issued_on date, expires_on date)
language sql stable security definer set search_path = '' as $$
  select distinct on (mc.member_id, mc.type_id) mc.member_id, mc.id, mc.type_id, ct.label, mc.number, mc.issued_on, mc.expires_on
  from public.member_credentials mc
  join public.credential_types ct on ct.id = mc.type_id
  where mc.tenant_id = app.tenant_id() and mc.member_id = any (p_members) and mc.status = 'active'
    and exists (select 1 from public.ce_profiles p where p.tenant_id = mc.tenant_id and p.credential_type_id = mc.type_id and p.archived_at is null)
    and app.training_can_view_member(mc.member_id)
  order by mc.member_id, mc.type_id, mc.issued_on desc, mc.created_at desc
$$;
revoke execute on function app.ce_renewal_credentials(uuid[]) from public, anon;
grant execute on function app.ce_renewal_credentials(uuid[]) to authenticated;

-- Class credit: one row per attended (or partial) class of a session that was not cancelled, with its evidence (who
-- taught, who marked it and when, whether it was corrected) and the course's current credit lines.
create or replace function app.ce_class_credits(p_members uuid[])
returns table (member_id uuid, enrollment_id uuid, attendance_id uuid, session_id uuid, session_title text, course_id uuid,
               course_label text, course_number text, delivery_format text, credited_on date, hours numeric, attendance_status text,
               note text, instructor_name text, marked_by_name text, marked_at timestamptz, corrections int, credit_lines jsonb)
language sql stable security definer set search_path = '' as $$
  select a.member_id, a.enrollment_id, a.id, s.id, s.title, c.id, c.label, c.ce_course_number, c.delivery_format,
         (s.starts_at at time zone coalesce(ou.timezone, tn.timezone))::date, a.hours, a.status, a.note,
         i.last_name || ', ' || i.first_name,
         coalesce((select mm.last_name || ', ' || mm.first_name from public.members mm where mm.user_id = a.marked_by and mm.tenant_id = a.tenant_id limit 1), 'system'),
         a.marked_at,
         (select count(*)::int - 1 from public.training_attendance h where h.enrollment_id = a.enrollment_id),
         coalesce((select jsonb_agg(jsonb_build_object('profileKey', cc.profile_key, 'component', cc.component_key, 'topic', cc.topic_key, 'hours', cc.hours)
                                    order by cc.position)
                   from public.ce_course_credits cc where cc.course_id = c.id and cc.archived_at is null), '[]'::jsonb)
  from public.training_attendance_current a
  join public.training_sessions s on s.id = a.session_id
  join public.training_courses c on c.id = s.course_id
  join public.tenants tn on tn.id = a.tenant_id
  left join public.org_units ou on ou.id = s.org_unit_id
  left join public.members i on i.id = s.instructor_member_id
  where a.tenant_id = app.tenant_id() and a.member_id = any (p_members) and a.status in ('attended', 'partial')
    and s.status <> 'cancelled' and app.training_can_view_member(a.member_id)
  order by a.member_id, s.starts_at
$$;
revoke execute on function app.ce_class_credits(uuid[]) from public, anon;
grant execute on function app.ce_class_credits(uuid[]) to authenticated;

-- Classes members are booked on that have not started, with their CE lines (used for "at risk" and "next classes").
create or replace function app.ce_planned_classes(p_members uuid[])
returns table (member_id uuid, session_id uuid, session_title text, starts_on date, hours numeric, credit_lines jsonb)
language sql stable security definer set search_path = '' as $$
  select e.member_id, s.id, s.title, (s.starts_at at time zone coalesce(ou.timezone, tn.timezone))::date, s.duration_hours,
         coalesce((select jsonb_agg(jsonb_build_object('profileKey', cc.profile_key, 'component', cc.component_key, 'topic', cc.topic_key, 'hours', cc.hours)
                                    order by cc.position)
                   from public.ce_course_credits cc where cc.course_id = s.course_id and cc.archived_at is null), '[]'::jsonb)
  from public.training_enrollments e
  join public.training_sessions s on s.id = e.session_id
  join public.tenants tn on tn.id = e.tenant_id
  left join public.org_units ou on ou.id = s.org_unit_id
  where e.tenant_id = app.tenant_id() and e.member_id = any (p_members) and e.status = 'enrolled'
    and s.status = 'scheduled' and s.starts_at > now() and app.training_can_view_member(e.member_id)
  order by e.member_id, s.starts_at
$$;
revoke execute on function app.ce_planned_classes(uuid[]) from public, anon;
grant execute on function app.ce_planned_classes(uuid[]) to authenticated;

-- Every override (history included) with who made it.
create or replace function app.ce_overrides(p_members uuid[])
returns table (id uuid, seq bigint, member_id uuid, enrollment_id uuid, profile_key text, action text, lines jsonb, reason text,
               created_by_name text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select o.id, o.seq, o.member_id, o.enrollment_id, o.profile_key, o.action, o.lines, o.reason,
         coalesce((select mm.last_name || ', ' || mm.first_name from public.members mm where mm.user_id = o.created_by and mm.tenant_id = o.tenant_id limit 1), 'unknown'),
         o.created_at
  from public.ce_allocation_overrides o
  where o.tenant_id = app.tenant_id() and o.member_id = any (p_members) and app.training_can_view_member(o.member_id)
  order by o.member_id, o.seq
$$;
revoke execute on function app.ce_overrides(uuid[]) from public, anon;
grant execute on function app.ce_overrides(uuid[]) to authenticated;
