-- Pay-period time sign-off. Each member reviews every time record in a pay period (scheduled shifts, approved
-- leave and recorded time), marks each one verified or proposes different hours with a note, and signs the
-- department's attestation statement. A configurable chain of approvers (for example supervisor, then chief)
-- approves, returns it with a comment, or approves with corrections. Payroll close can warn or block while
-- sheets are unsigned. Everything here is append-only: a policy change is a new policy row, a re-signature is a
-- new submission, a correction is a new row linked to the original record. Writes only through the functions below.

-- Policy (append-only; the newest row is in force) ---------------------------------------------------------------

create table public.time_signoff_policies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  version int not null check (version > 0),
  attestation text not null check (length(attestation) between 20 and 2000),
  -- [{label, scope}] in order; scope 'covering' = an approver whose grant covers the member's station and shift,
  -- 'department' = a department-wide approver. Empty = signing is enough.
  approval_steps jsonb not null default '[]' check (jsonb_typeof(approval_steps) = 'array'),
  deadline_days int not null check (deadline_days between 0 and 60),
  reminders_enabled boolean not null,
  reminder_every_days int not null check (reminder_every_days between 1 and 14),
  close_mode text not null check (close_mode in ('off', 'warn', 'block')),
  close_requires text not null check (close_requires in ('signed', 'approved')),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tenant_id, version),
  unique (tenant_id, id)
);

-- Time sheets: one identity row per member and pay period ---------------------------------------------------------

create table public.time_sheets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null,
  period_start date not null,
  period_end date not null,                       -- exclusive
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (period_end > period_start and period_end - period_start <= 31),
  unique (tenant_id, member_id, period_start),
  unique (tenant_id, id),
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade,
  constraint time_sheets_no_overlap exclude using gist (member_id with =, daterange(period_start, period_end) with &&)
);

-- A member's signature over a snapshot of their records. A returned sheet is signed again as a new row (seq + 1).
create table public.time_sheet_submissions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  sheet_id uuid not null,
  member_id uuid not null,
  seq int not null check (seq > 0),
  policy_id uuid not null,
  attestation text not null,                      -- the statement exactly as signed
  steps jsonb not null,                           -- the approval chain in force when signed
  records jsonb not null,                         -- the records exactly as reviewed
  lines jsonb not null,                           -- [{key, verified, hours, note}]
  proposed_changes int not null default 0,
  signed_name text not null check (length(signed_name) between 3 and 120),
  signed_by uuid default auth.uid() references auth.users(id) on delete set null,
  signed_at timestamptz not null default now(),
  unique (sheet_id, seq),
  unique (tenant_id, id),
  foreign key (tenant_id, sheet_id) references public.time_sheets(tenant_id, id) on delete cascade,
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade,
  foreign key (tenant_id, policy_id) references public.time_signoff_policies(tenant_id, id)
);

-- Approver decisions on a submission: approve, return (with a comment) or correct (approve with corrections).
create table public.time_sheet_actions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  submission_id uuid not null,
  member_id uuid not null,                        -- the sheet's member (for RLS)
  step int not null check (step >= 0),
  step_label text not null,
  action text not null check (action in ('approve', 'return', 'correct')),
  comment text check (comment is null or length(comment) <= 1000),
  acted_by uuid default auth.uid() references auth.users(id) on delete set null,
  actor_member_id uuid,
  acted_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, submission_id) references public.time_sheet_submissions(tenant_id, id) on delete cascade,
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade
);
create unique index time_sheet_actions_one_per_step on public.time_sheet_actions (submission_id, step)
  where action in ('approve', 'correct');
create unique index time_sheet_actions_one_return on public.time_sheet_actions (submission_id) where action = 'return';

-- A corrected record: a new row linked to the original record (kept in `original`), never an edit.
create table public.time_record_corrections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  action_id uuid not null,
  submission_id uuid not null,
  member_id uuid not null,
  record_key text not null,
  original jsonb not null,
  hours numeric(5,2) not null check (hours >= 0 and hours <= 48),
  note text not null check (length(note) >= 5),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (action_id, record_key),
  unique (tenant_id, id),
  foreign key (tenant_id, action_id) references public.time_sheet_actions(tenant_id, id) on delete cascade,
  foreign key (tenant_id, submission_id) references public.time_sheet_submissions(tenant_id, id) on delete cascade,
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade
);

-- Reminders sent (one per member, period and day), so a rerun never sends twice.
create table public.time_signoff_reminders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null,
  period_start date not null,
  sent_on date not null,
  overdue boolean not null default false,
  created_at timestamptz not null default now(),
  unique (tenant_id, member_id, period_start, sent_on),
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade
);

create index time_sheets_period_idx on public.time_sheets (tenant_id, period_start);
create index time_sheet_submissions_sheet_idx on public.time_sheet_submissions (sheet_id, seq desc);
create index time_sheet_actions_submission_idx on public.time_sheet_actions (submission_id);
create index time_record_corrections_submission_idx on public.time_record_corrections (submission_id);

-- No direct writes; append-only even for the table owner; audited ------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['time_signoff_policies', 'time_sheets', 'time_sheet_submissions', 'time_sheet_actions',
                           'time_record_corrections', 'time_signoff_reminders'] loop
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated, anon', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create trigger append_only before update or delete on public.%I for each row execute function app.insert_only_guard()', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit_trigger()', t);
  end loop;
end $$;

-- Who may see a member's time sheet: the member, payroll (department-wide pay.view / pay.manage), department-wide
-- approvers, and approvers whose grant covers the member's station and shift.
create or replace function app.can_see_time_sheet(p_member uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_member = app.my_member_id()
      or app.can_view_pay()
      or app.has_permission_dept('timesheet.approve')
      or app.grant_covers_member('timesheet.approve', p_member)
$$;
revoke execute on function app.can_see_time_sheet(uuid) from public, anon;
grant execute on function app.can_see_time_sheet(uuid) to authenticated, service_role;

create policy tenant_read on public.time_signoff_policies for select to authenticated
  using (tenant_id = app.tenant_id());
create policy sheet_read on public.time_sheets for select to authenticated
  using (tenant_id = app.tenant_id() and app.can_see_time_sheet(member_id));
create policy submission_read on public.time_sheet_submissions for select to authenticated
  using (tenant_id = app.tenant_id() and app.can_see_time_sheet(member_id));
create policy action_read on public.time_sheet_actions for select to authenticated
  using (tenant_id = app.tenant_id() and app.can_see_time_sheet(member_id));
create policy correction_read on public.time_record_corrections for select to authenticated
  using (tenant_id = app.tenant_id() and app.can_see_time_sheet(member_id));
create policy reminder_read on public.time_signoff_reminders for select to authenticated
  using (tenant_id = app.tenant_id() and (member_id = app.my_member_id() or app.can_view_pay()));

-- Current status of each sheet (latest submission and the decisions on it). Runs with the caller's rights.
create view public.time_sheet_status with (security_invoker = true) as
select s.id as sheet_id, s.tenant_id, s.member_id, s.period_start, s.period_end,
       sub.id as submission_id, sub.seq, sub.signed_at, sub.proposed_changes,
       coalesce(jsonb_array_length(sub.steps), 0) as steps_total,
       coalesce(a.approvals, 0)::int as approvals,
       coalesce(a.returned, false) as returned,
       a.return_comment,
       case when sub.id is null then 'not_signed'
            when coalesce(a.returned, false) then 'returned'
            when coalesce(a.approvals, 0) >= jsonb_array_length(sub.steps) then 'approved'
            else 'pending' end as status,
       case when sub.id is not null and not coalesce(a.returned, false) and coalesce(a.approvals, 0) < jsonb_array_length(sub.steps)
            then sub.steps -> coalesce(a.approvals, 0)::int ->> 'label' end as next_step
from public.time_sheets s
left join lateral (select x.* from public.time_sheet_submissions x where x.sheet_id = s.id order by x.seq desc limit 1) sub on true
left join lateral (
  select count(*) filter (where y.action in ('approve', 'correct')) as approvals,
         bool_or(y.action = 'return') as returned,
         max(y.comment) filter (where y.action = 'return') as return_comment
  from public.time_sheet_actions y where y.submission_id = sub.id) a on true;

-- The policy in force (newest row) --------------------------------------------------------------------------------

create or replace function app.time_signoff_policy_for(p_tenant uuid) returns public.time_signoff_policies
language sql stable security definer set search_path = '' as $$
  select p.* from public.time_signoff_policies p where p.tenant_id = p_tenant order by p.version desc limit 1
$$;
revoke execute on function app.time_signoff_policy_for(uuid) from public, anon, authenticated;

create or replace function app.save_time_signoff_policy(
  p_attestation text, p_steps jsonb, p_deadline_days int, p_reminders boolean, p_every int,
  p_close_mode text, p_close_requires text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_text text := nullif(trim(coalesce(p_attestation, '')), '');
  v_steps jsonb := '[]'::jsonb;
  v_step jsonb;
  v_label text;
  v_scope text;
  v_id uuid;
begin
  if not app.has_permission_dept('pay.manage') then raise exception 'not allowed: pay.manage required'; end if;
  if length(coalesce(v_text, '')) < 20 or length(v_text) > 2000 then
    raise exception 'The statement members sign must be 20 to 2000 characters';
  end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array' then raise exception 'Approval steps must be a list'; end if;
  if jsonb_array_length(p_steps) > 5 then raise exception 'Approval steps: use at most 5'; end if;
  for v_step in select e from jsonb_array_elements(p_steps) e loop
    v_label := nullif(trim(coalesce(v_step ->> 'label', '')), '');
    v_scope := v_step ->> 'scope';
    if length(coalesce(v_label, '')) < 2 or length(v_label) > 60 then raise exception 'Approval steps: name each step (2 to 60 characters)'; end if;
    if v_scope is null or v_scope not in ('covering', 'department') then raise exception 'Approval steps: choose who approves each step'; end if;
    v_steps := v_steps || jsonb_build_array(jsonb_build_object('label', v_label, 'scope', v_scope));
  end loop;
  if p_deadline_days is null or p_deadline_days < 0 or p_deadline_days > 60 then raise exception 'Time sign-off deadline must be 0 to 60 days after the period ends'; end if;
  if p_every is null or p_every < 1 or p_every > 14 then raise exception 'Time sign-off reminders repeat every 1 to 14 days'; end if;
  if p_close_mode is null or p_close_mode not in ('off', 'warn', 'block') then raise exception 'Time sign-off: choose what closing payroll does'; end if;
  if p_close_requires is null or p_close_requires not in ('signed', 'approved') then raise exception 'Time sign-off: choose signed or approved'; end if;
  if p_close_requires = 'approved' and jsonb_array_length(v_steps) = 0 then
    raise exception 'Add an approval step, or let payroll close once sheets are signed';
  end if;

  insert into public.time_signoff_policies (tenant_id, version, attestation, approval_steps, deadline_days,
                                            reminders_enabled, reminder_every_days, close_mode, close_requires)
  values (v_tenant, coalesce((select max(version) from public.time_signoff_policies where tenant_id = v_tenant), 0) + 1,
          v_text, v_steps, p_deadline_days, coalesce(p_reminders, false), p_every, p_close_mode, p_close_requires)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.save_time_signoff_policy(text, jsonb, int, boolean, int, text, text) from public, anon;
grant execute on function app.save_time_signoff_policy(text, jsonb, int, boolean, int, text, text) to authenticated;

-- Time records ----------------------------------------------------------------------------------------------------
-- The same inputs the pay calculation uses: scheduled shifts (not kelly days), shifts given up for approved leave,
-- and active time entries, dated by local start day in [p_start, p_end). The pay code comes from the pay rules
-- approved for the member's employee group on the period's first day (assignments.<work type>.code); leave uses
-- the leave type. Internal: callers check access first.
create or replace function app.time_signoff_record_rows(p_tenant uuid, p_start date, p_end date, p_members uuid[])
returns table (member_id uuid, key text, kind text, work_date date, starts_at timestamptz, ends_at timestamptz,
               unit text, "position" text, code text, code_label text, category text, hours numeric)
language sql stable security definer set search_path = '' as $$
  with mem as (
    select m.id, coalesce(g.key, 'default') as group_key
    from public.members m left join public.employee_groups g on g.id = m.employee_group_id
    where m.tenant_id = p_tenant and (p_members is null or m.id = any(p_members))
  ),
  rules as (
    select mem.id as member_id,
           (select c.payload from public.config_versions c join public.tenants t on t.id = c.tenant_id
            where c.tenant_id = p_tenant and c.kind = 'pay.rules' and c.key = mem.group_key and c.status = 'approved'
              and c.effective @> (p_start::timestamp at time zone t.timezone)
            limit 1) as payload
    from mem
  ),
  shifts as (
    select a.member_id, 'shift:' || a.id as key,
           case when a.status = 'scheduled' then 'shift' else 'leave' end as kind,
           (lower(a.during) at time zone z.tz)::date as work_date,
           lower(a.during) as starts_at, upper(a.during) as ends_at,
           ou.name as unit, st.label as "position",
           case when a.status = 'scheduled' then coalesce(r.payload -> 'assignments' -> a.type ->> 'code', a.type) else lt.key end as code,
           case when a.status = 'scheduled' then a.type else lt.label end as fallback_label,
           case when a.status = 'scheduled' then 'worked' else 'time_off' end as category,
           round((extract(epoch from ((upper(a.during) at time zone z.tz) - (lower(a.during) at time zone z.tz))) / 3600.0)::numeric, 2) as hours
    from public.shift_assignments a
    join mem on mem.id = a.member_id
    left join rules r on r.member_id = a.member_id
    left join public.seats st on st.id = a.seat_id
    left join public.org_units ou on ou.id = st.org_unit_id
    cross join lateral (select coalesce(ou.timezone, t.timezone) as tz from public.tenants t where t.id = a.tenant_id) z
    left join public.leave_requests lr on lr.id = a.leave_request_id
    left join public.leave_types lt on lt.id = lr.leave_type_id
    where a.tenant_id = p_tenant and a.type <> 'kelly'
      and (a.status = 'scheduled' or (a.status = 'cancelled' and a.leave_request_id is not null and lr.status = 'approved'))
      and (lower(a.during) at time zone z.tz)::date >= p_start
      and (lower(a.during) at time zone z.tz)::date < p_end
  ),
  entries as (
    select e.member_id, 'time:' || e.id as key, 'time_entry' as kind, e.work_date,
           null::timestamptz as starts_at, null::timestamptz as ends_at, null::text as unit, null::text as "position",
           coalesce(r.payload -> 'assignments' -> e.type ->> 'code', e.type) as code,
           e.type as fallback_label, 'worked' as category, e.hours::numeric as hours
    from public.time_entries e
    join mem on mem.id = e.member_id
    left join rules r on r.member_id = e.member_id
    where e.tenant_id = p_tenant and e.status = 'active' and e.work_date >= p_start and e.work_date < p_end
  ),
  all_rows as (select * from shifts union all select * from entries)
  select x.member_id, x.key, x.kind, x.work_date, x.starts_at, x.ends_at, x.unit, x."position", x.code,
         case when x.kind = 'leave' then x.fallback_label
              else coalesce(pc.label, initcap(replace(x.fallback_label, '_', ' '))) end as code_label, x.category, x.hours
  from all_rows x
  left join public.pay_codes pc on pc.tenant_id = p_tenant and pc.key = x.code
  order by x.member_id, x.work_date, x.starts_at nulls last, x.key
$$;
revoke execute on function app.time_signoff_record_rows(uuid, date, date, uuid[]) from public, anon, authenticated;

create or replace function app.check_signoff_period(p_start date, p_end date) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_start is null or p_end is null or p_end <= p_start or p_end - p_start > 31 then
    raise exception 'That pay period is not valid';
  end if;
end $$;

-- A member's records for a period, for the member or someone who may see their time sheet.
create or replace function app.time_sheet_records(p_member uuid, p_start date, p_end date)
returns table (key text, kind text, work_date date, starts_at timestamptz, ends_at timestamptz,
               unit text, "position" text, code text, code_label text, category text, hours numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.check_signoff_period(p_start, p_end);
  if not exists (select 1 from public.members m where m.id = p_member and m.tenant_id = app.tenant_id()) then
    raise exception 'unknown member';
  end if;
  if not app.can_see_time_sheet(p_member) then raise exception 'not allowed: you cannot see this time sheet'; end if;
  return query
    select r.key, r.kind, r.work_date, r.starts_at, r.ends_at, r.unit, r."position", r.code, r.code_label, r.category, r.hours
    from app.time_signoff_record_rows(app.tenant_id(), p_start, p_end, array[p_member]) r;
end $$;
revoke execute on function app.time_sheet_records(uuid, date, date) from public, anon;
grant execute on function app.time_sheet_records(uuid, date, date) to authenticated;

-- Signing ---------------------------------------------------------------------------------------------------------
-- p_lines: [{key, verified: boolean, hours: number (when not verified), note: text (when not verified)}], one per
-- record. The records are re-read here, so the snapshot is exactly what the database holds at the moment of signing.
create or replace function app.sign_time_sheet(p_start date, p_end date, p_lines jsonb, p_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_member uuid := app.my_member_id();
  v_policy public.time_signoff_policies;
  v_sheet public.time_sheets;
  v_status text;
  v_records jsonb;
  v_rec jsonb;
  v_line jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_hours numeric;
  v_note text;
  v_changes int := 0;
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_today date;
  v_id uuid;
begin
  if v_member is null then raise exception 'not allowed: only members of this department sign time sheets'; end if;
  if not app.has_permission('timesheet.sign') then raise exception 'not allowed: timesheet.sign required'; end if;
  perform app.check_signoff_period(p_start, p_end);
  v_policy := app.time_signoff_policy_for(v_tenant);
  if v_policy.id is null then raise exception 'Time sign-off is not set up for this department yet'; end if;
  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = v_tenant;
  if v_today < p_end - 1 then raise exception 'You can sign this pay period from its last day (%)', p_end - 1; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'Review every time record before signing'; end if;
  if length(coalesce(v_name, '')) < 3 or length(v_name) > 120 then raise exception 'Type your full name to sign'; end if;

  insert into public.time_sheets (tenant_id, member_id, period_start, period_end)
  values (v_tenant, v_member, p_start, p_end) on conflict (tenant_id, member_id, period_start) do nothing;
  select * into v_sheet from public.time_sheets
   where tenant_id = v_tenant and member_id = v_member and period_start = p_start for update;
  if v_sheet.period_end <> p_end then raise exception 'That pay period does not match your time sheet'; end if;

  select s.status into v_status from public.time_sheet_status s where s.sheet_id = v_sheet.id;
  if v_status in ('pending', 'approved') then raise exception 'You have already signed this pay period'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'key', r.key, 'kind', r.kind, 'workDate', r.work_date, 'startsAt', r.starts_at, 'endsAt', r.ends_at,
           'unit', r.unit, 'position', r."position", 'code', r.code, 'codeLabel', r.code_label,
           'category', r.category, 'hours', r.hours) order by r.work_date, r.starts_at nulls last, r.key), '[]'::jsonb)
    into v_records
    from app.time_signoff_record_rows(v_tenant, p_start, p_end, array[v_member]) r;

  if exists (select 1 from jsonb_array_elements(p_lines) l
             where not exists (select 1 from jsonb_array_elements(v_records) r where r ->> 'key' = l ->> 'key')) then
    raise exception 'Unknown time record: the schedule changed while you were reviewing. Reload and review again';
  end if;

  for v_rec in select r from jsonb_array_elements(v_records) r loop
    v_line := null;
    select l into v_line from jsonb_array_elements(p_lines) l where l ->> 'key' = v_rec ->> 'key' limit 1;
    if v_line is null then raise exception 'Review every time record before signing (% on %)', v_rec ->> 'codeLabel', v_rec ->> 'workDate'; end if;
    if (v_line ->> 'verified')::boolean is true then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('key', v_rec ->> 'key', 'verified', true));
    else
      v_hours := nullif(v_line ->> 'hours', '')::numeric;
      v_note := nullif(trim(coalesce(v_line ->> 'note', '')), '');
      if v_hours is null or v_hours < 0 or v_hours > 48 then raise exception 'Enter hours from 0 to 48 for each record you did not verify'; end if;
      if length(coalesce(v_note, '')) < 5 then raise exception 'Explain the different hours (at least 5 characters)'; end if;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('key', v_rec ->> 'key', 'verified', false,
                                                                 'hours', round(v_hours, 2), 'note', left(v_note, 500)));
      v_changes := v_changes + 1;
    end if;
  end loop;

  insert into public.time_sheet_submissions (tenant_id, sheet_id, member_id, seq, policy_id, attestation, steps, records,
                                             lines, proposed_changes, signed_name)
  values (v_tenant, v_sheet.id, v_member,
          coalesce((select max(seq) from public.time_sheet_submissions where sheet_id = v_sheet.id), 0) + 1,
          v_policy.id, v_policy.attestation, v_policy.approval_steps, v_records, v_lines, v_changes, v_name)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.sign_time_sheet(date, date, jsonb, text) from public, anon;
grant execute on function app.sign_time_sheet(date, date, jsonb, text) to authenticated;

-- Approving -------------------------------------------------------------------------------------------------------

-- Why the caller may not decide the next step of this submission (null = they may).
create or replace function app.time_sheet_decision_block(p_submission uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_sub public.time_sheet_submissions;
  v_latest int;
  v_status record;
  v_step jsonb;
begin
  select * into v_sub from public.time_sheet_submissions where id = p_submission and tenant_id = app.tenant_id();
  if not found then return 'unknown time sheet'; end if;
  select max(seq) into v_latest from public.time_sheet_submissions where sheet_id = v_sub.sheet_id;
  if v_sub.seq <> v_latest then return 'That sign-off was replaced by a newer one'; end if;
  select s.status, s.approvals into v_status from public.time_sheet_status s where s.sheet_id = v_sub.sheet_id;
  if v_status.status = 'returned' then return 'That time sheet was returned to the member'; end if;
  if v_status.status = 'approved' then return 'That time sheet is already approved'; end if;
  if v_sub.member_id = app.my_member_id() then return 'not allowed: you cannot approve your own time sheet'; end if;
  v_step := v_sub.steps -> v_status.approvals;
  if not (app.has_permission_dept('timesheet.approve')
          or (v_step ->> 'scope' = 'covering' and app.grant_covers_member('timesheet.approve', v_sub.member_id))) then
    return format('not allowed: you cannot approve the %s step for this member', v_step ->> 'label');
  end if;
  if exists (select 1 from public.time_sheet_actions a where a.submission_id = v_sub.id and a.acted_by = auth.uid()) then
    return 'You already approved an earlier step; another person must approve this one';
  end if;
  return null;
end $$;
revoke execute on function app.time_sheet_decision_block(uuid) from public, anon;
grant execute on function app.time_sheet_decision_block(uuid) to authenticated;

-- p_action: approve | return | correct. Correct approves the step with corrections: p_corrections is
-- [{key, hours, note}] and each becomes a new row linked to the original record.
create or replace function app.decide_time_sheet(p_submission uuid, p_action text, p_comment text, p_corrections jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_sub public.time_sheet_submissions;
  v_block text;
  v_step int;
  v_label text;
  v_comment text := nullif(trim(coalesce(p_comment, '')), '');
  v_corr jsonb;
  v_rec jsonb;
  v_hours numeric;
  v_note text;
  v_id uuid;
begin
  select * into v_sub from public.time_sheet_submissions where id = p_submission and tenant_id = v_tenant for update;
  if not found then raise exception 'unknown time sheet'; end if;
  v_block := app.time_sheet_decision_block(p_submission);
  if v_block is not null then raise exception '%', v_block; end if;
  if p_action is null or p_action not in ('approve', 'return', 'correct') then raise exception 'Choose approve, return or correct'; end if;
  if length(coalesce(v_comment, '')) > 1000 then raise exception 'Keep the comment under 1000 characters'; end if;
  if p_action = 'return' and length(coalesce(v_comment, '')) < 5 then
    raise exception 'Explain why the time sheet is returned (at least 5 characters)';
  end if;

  select s.approvals into v_step from public.time_sheet_status s where s.sheet_id = v_sub.sheet_id;
  v_label := v_sub.steps -> v_step ->> 'label';

  insert into public.time_sheet_actions (tenant_id, submission_id, member_id, step, step_label, action, comment, actor_member_id)
  values (v_tenant, v_sub.id, v_sub.member_id, v_step, v_label, p_action, v_comment, app.my_member_id())
  returning id into v_id;

  if p_action = 'correct' then
    if p_corrections is null or jsonb_typeof(p_corrections) <> 'array' or jsonb_array_length(p_corrections) = 0 then
      raise exception 'Enter at least one corrected record';
    end if;
    for v_corr in select c from jsonb_array_elements(p_corrections) c loop
      v_rec := null;
      select r into v_rec from jsonb_array_elements(v_sub.records) r where r ->> 'key' = v_corr ->> 'key' limit 1;
      if v_rec is null then raise exception 'Unknown time record in the corrections'; end if;
      v_hours := nullif(v_corr ->> 'hours', '')::numeric;
      v_note := nullif(trim(coalesce(v_corr ->> 'note', '')), '');
      if v_hours is null or v_hours < 0 or v_hours > 48 then raise exception 'Enter corrected hours from 0 to 48'; end if;
      if length(coalesce(v_note, '')) < 5 then raise exception 'Explain each correction (at least 5 characters)'; end if;
      insert into public.time_record_corrections (tenant_id, action_id, submission_id, member_id, record_key, original, hours, note)
      values (v_tenant, v_id, v_sub.id, v_sub.member_id, v_rec ->> 'key', v_rec, round(v_hours, 2), left(v_note, 500));
    end loop;
  end if;

  if p_action = 'return' then
    perform app.notify_internal(v_sub.member_id, 'timesheet', 'Your time sheet was returned',
      'Your time sheet for the pay period starting ' || (select period_start from public.time_sheets where id = v_sub.sheet_id)
      || ' was returned: ' || v_comment || ' Please review it and sign again.',
      '/timesheets/' || (select period_start from public.time_sheets where id = v_sub.sheet_id));
  elsif v_step + 1 >= jsonb_array_length(v_sub.steps) then
    perform app.notify_internal(v_sub.member_id, 'timesheet', 'Your time sheet was approved',
      'Your time sheet for the pay period starting ' || (select period_start from public.time_sheets where id = v_sub.sheet_id)
      || ' was approved' || case when p_action = 'correct' then ' with corrections.' else '.' end,
      '/timesheets/' || (select period_start from public.time_sheets where id = v_sub.sheet_id));
  end if;
  return v_id;
end $$;
revoke execute on function app.decide_time_sheet(uuid, text, text, jsonb) from public, anon;
grant execute on function app.decide_time_sheet(uuid, text, text, jsonb) to authenticated;

-- Status board ----------------------------------------------------------------------------------------------------
-- Every member with time records (or a time sheet) in the period whom the caller may see: payroll and department-wide
-- approvers see everyone; covering approvers see the members their grant covers.
create or replace function app.time_signoff_board(p_start date, p_end date)
returns table (member_id uuid, name text, employee_number text, records int, hours numeric, sheet_id uuid,
               submission_id uuid, status text, approvals int, steps_total int, next_step text,
               signed_at timestamptz, proposed_changes int, return_comment text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_all boolean := app.can_view_pay() or app.has_permission_dept('timesheet.approve');
begin
  perform app.check_signoff_period(p_start, p_end);
  if not v_all and not app.has_permission('timesheet.approve') then
    raise exception 'not allowed: timesheet.approve or pay.view required';
  end if;
  return query
    with recs as (
      select r.member_id, count(*)::int as n, sum(r.hours) as h
      from app.time_signoff_record_rows(v_tenant, p_start, p_end, null) r group by r.member_id
    ),
    sheets as (
      select st.* from public.time_sheet_status st
      where st.tenant_id = v_tenant and st.period_start = p_start and st.period_end = p_end
    ),
    ids as (select recs.member_id from recs union select sheets.member_id from sheets)
    select m.id, m.last_name || ', ' || m.first_name, m.employee_number, coalesce(recs.n, 0), coalesce(recs.h, 0),
           sh.sheet_id, sh.submission_id,
           case when sh.submission_id is null then 'not_signed' else sh.status end,
           coalesce(sh.approvals, 0), coalesce(sh.steps_total, 0), sh.next_step, sh.signed_at,
           coalesce(sh.proposed_changes, 0), sh.return_comment
    from ids
    join public.members m on m.id = ids.member_id and m.tenant_id = v_tenant
    left join recs on recs.member_id = m.id
    left join sheets sh on sh.member_id = m.id
    where (v_all or app.grant_covers_member('timesheet.approve', m.id))
      and m.id is distinct from (case when v_all then null else app.my_member_id() end)
    order by m.last_name, m.first_name;
end $$;
revoke execute on function app.time_signoff_board(date, date) from public, anon;
grant execute on function app.time_signoff_board(date, date) to authenticated;

-- Members holding up a payroll close under the policy (not signed, returned, or not yet approved when the policy
-- requires approval). Internal; also used by the close guard below.
create or replace function app.time_signoff_outstanding_for(p_tenant uuid, p_start date, p_end date, p_requires text)
returns table (member_id uuid, name text, status text)
language sql stable security definer set search_path = '' as $$
  with recs as (
    select distinct r.member_id from app.time_signoff_record_rows(p_tenant, p_start, p_end, null) r
  )
  select m.id, m.last_name || ', ' || m.first_name,
         coalesce((select st.status from public.time_sheet_status st
                   where st.member_id = m.id and st.period_start = p_start and st.period_end = p_end), 'not_signed')
  from recs join public.members m on m.id = recs.member_id and m.tenant_id = p_tenant
  where coalesce((select st.status from public.time_sheet_status st
                  where st.member_id = m.id and st.period_start = p_start and st.period_end = p_end), 'not_signed')
        <> all (case when p_requires = 'approved' then array['approved'] else array['pending', 'approved'] end)
  order by m.last_name, m.first_name
$$;
revoke execute on function app.time_signoff_outstanding_for(uuid, date, date, text) from public, anon, authenticated;

-- For payroll: the policy's close mode and who is outstanding for this period.
create or replace function app.time_signoff_close_check(p_start date, p_end date)
returns table (close_mode text, close_requires text, member_id uuid, name text, status text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_policy public.time_signoff_policies;
begin
  if not app.can_view_pay() then raise exception 'not allowed: pay.view required'; end if;
  perform app.check_signoff_period(p_start, p_end);
  v_policy := app.time_signoff_policy_for(app.tenant_id());
  if v_policy.id is null or v_policy.close_mode = 'off' then return; end if;
  return query select v_policy.close_mode, v_policy.close_requires, o.member_id, o.name, o.status
               from app.time_signoff_outstanding_for(app.tenant_id(), p_start, p_end, v_policy.close_requires) o;
end $$;
revoke execute on function app.time_signoff_close_check(date, date) from public, anon;
grant execute on function app.time_signoff_close_check(date, date) to authenticated;

-- Backstop for "block": a close is refused in the database while sheets are outstanding, whatever the page did.
create or replace function app.time_signoff_close_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_policy public.time_signoff_policies := app.time_signoff_policy_for(new.tenant_id);
  v_n int;
begin
  if v_policy.id is null or v_policy.close_mode <> 'block' then return new; end if;
  select count(*) into v_n from app.time_signoff_outstanding_for(new.tenant_id, new.period_start, new.period_end, v_policy.close_requires);
  if v_n > 0 then
    raise exception 'Cannot close: % member% % not % their time sheet%', v_n, case when v_n = 1 then '' else 's' end,
      case when v_n = 1 then 'has' else 'have' end,
      case when v_policy.close_requires = 'approved' then 'had approved' else 'signed' end,
      case when v_n = 1 then '' else 's' end;
  end if;
  return new;
end $$;
create trigger time_signoff_close_guard before insert on public.pay_period_closes
  for each row execute function app.time_signoff_close_guard();

-- Reminders -------------------------------------------------------------------------------------------------------
-- Called by the worker for each recently ended pay period (the worker works out the periods from the approved pay
-- rules). From the period's last day, members with records who have not signed (or whose sheet was returned) are
-- reminded every `reminder_every_days`, logged per day so a rerun sends nothing. Closed periods are skipped.
-- Service role (any department) or department-wide pay.manage (their own department).
create or replace function app.send_time_signoff_reminders(p_tenant uuid, p_start date, p_end date) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_policy public.time_signoff_policies;
  v_today date;
  v_deadline date;
  v_row record;
  v_rows int;
  v_sent int := 0;
  v_overdue boolean;
begin
  if auth.uid() is not null and (p_tenant is distinct from app.tenant_id() or not app.has_permission_dept('pay.manage')) then
    raise exception 'not allowed: pay.manage required';
  end if;
  perform app.check_signoff_period(p_start, p_end);
  v_policy := app.time_signoff_policy_for(p_tenant);
  if v_policy.id is null or not v_policy.reminders_enabled then return 0; end if;
  if exists (select 1 from public.pay_period_closes c where c.tenant_id = p_tenant and c.status = 'closed'
             and daterange(c.period_start, c.period_end) && daterange(p_start, p_end)) then
    return 0;
  end if;
  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = p_tenant;
  if v_today < p_end - 1 then return 0; end if;
  v_deadline := p_end - 1 + v_policy.deadline_days;
  v_overdue := v_today > v_deadline;

  for v_row in
    select o.member_id, o.status from app.time_signoff_outstanding_for(p_tenant, p_start, p_end, 'signed') o
    join public.members m on m.id = o.member_id and m.status <> 'separated'
  loop
    continue when exists (select 1 from public.time_signoff_reminders x
                          where x.tenant_id = p_tenant and x.member_id = v_row.member_id and x.period_start = p_start
                            and x.sent_on > v_today - v_policy.reminder_every_days);
    insert into public.time_signoff_reminders (tenant_id, member_id, period_start, sent_on, overdue)
    values (p_tenant, v_row.member_id, p_start, v_today, v_overdue) on conflict do nothing;
    get diagnostics v_rows = row_count;
    continue when v_rows = 0;
    perform app.notify_internal(v_row.member_id, 'timesheet',
      case when v_row.status = 'returned' then 'Your time sheet was returned: please sign again'
           when v_overdue then 'Your time sheet is overdue'
           else 'Please review and sign your time sheet' end,
      'Review your time records for ' || p_start || ' to ' || (p_end - 1) || ' and sign them'
        || case when v_overdue then ' (it was due ' || v_deadline || ').' else ' by ' || v_deadline || '.' end,
      '/timesheets/' || p_start);
    v_sent := v_sent + 1;
  end loop;
  return v_sent;
end $$;
revoke execute on function app.send_time_signoff_reminders(uuid, date, date) from public, anon;
grant execute on function app.send_time_signoff_reminders(uuid, date, date) to authenticated, service_role;
