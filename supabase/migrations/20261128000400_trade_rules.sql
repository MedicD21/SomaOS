-- Trade rules: per-department rules checked when a shift trade is requested or accepted, each with a
-- plain-English reason. Every rule is optional (null = off), so any department can switch on only what
-- its contract says. Rules take effect when saved; every change is in the audit log.
--
--   eligibility        a minimum balance across chosen leave banks (each member in the trade)
--   payback window     the two shift dates must be at most N days apart
--   continuous hours   a cap on hours worked in a row including the traded shift, plus a vehicle warning after N h
--   same-day trades    "unforeseen" trades (a shift starting within N hours) limited to M per rolling K months;
--                      the duty officers over that shift are notified
--   normal schedule    only regular (normal schedule) shifts can be traded, not overtime
--   no-shows           hours charged unpaid to a chosen bank; N no-shows in a window bar the member for a period
--   overtime flag      whether trade hours count toward overtime; read by the pay rules (see DEVELOPMENT.md)
--
-- Writes go only through app.save_trade_rules, app.record_trade_no_show and app.void_trade_no_show.

create table public.trade_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  eligibility_min_hours numeric(8,2) check (eligibility_min_hours >= 0 and eligibility_min_hours <= 10000),
  payback_max_days int check (payback_max_days between 0 and 3650),
  max_continuous_hours numeric(6,2) check (max_continuous_hours > 0 and max_continuous_hours <= 336),
  vehicle_warning_hours numeric(6,2) check (vehicle_warning_hours > 0 and vehicle_warning_hours <= 336),
  unforeseen_within_hours int check (unforeseen_within_hours between 1 and 168),
  unforeseen_max int check (unforeseen_max between 0 and 100),
  unforeseen_months int check (unforeseen_months between 1 and 60),
  unforeseen_notify_duty_officer boolean not null default true,
  regular_schedule_only boolean not null default false,
  no_show_bank_id uuid,
  no_show_charge text not null default 'absent_for' check (no_show_charge in ('absent_for', 'no_show')),
  no_show_bar_count int check (no_show_bar_count between 1 and 100),
  no_show_window_months int check (no_show_window_months between 1 and 120),
  no_show_bar_months int check (no_show_bar_months between 1 and 120),
  trade_hours_count_toward_overtime boolean not null default false,
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (tenant_id),
  unique (tenant_id, id),
  foreign key (tenant_id, no_show_bank_id) references public.leave_banks(tenant_id, id),
  constraint trade_rules_unforeseen_complete check (
    (unforeseen_within_hours is null) = (unforeseen_max is null) and (unforeseen_max is null) = (unforeseen_months is null)),
  constraint trade_rules_bar_complete check (
    (no_show_bar_count is null) = (no_show_window_months is null) and (no_show_window_months is null) = (no_show_bar_months is null))
);

-- The banks counted for eligibility. Removing a bank sets included = false (rows are kept).
create table public.trade_rule_banks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  bank_id uuid not null,
  included boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (tenant_id, bank_id),
  foreign key (tenant_id, bank_id) references public.leave_banks(tenant_id, id)
);

-- Which member's own shift was a same-day ("unforeseen") give-away, frozen when the trade is made; and when the
-- duty officers were told.
alter table public.shift_trades
  add column requester_unforeseen boolean not null default false,
  add column counterparty_unforeseen boolean not null default false,
  add column duty_officer_notified_at timestamptz;

-- A member who did not work a traded shift. Voiding keeps the row and reverses the charge.
create table public.trade_no_shows (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  trade_id uuid not null,
  assignment_id uuid not null,
  member_id uuid not null,                 -- who was due to work and did not show
  charged_member_id uuid not null,         -- whose bank was charged (per the rules at the time)
  bank_id uuid,                            -- null = no bank charged
  hours numeric(6,2) not null check (hours > 0),
  occurred_at timestamptz not null,        -- start of the missed shift
  note text not null check (length(note) between 5 and 300),
  recorded_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references auth.users(id) on delete set null,
  void_reason text,
  unique (tenant_id, id),
  foreign key (tenant_id, trade_id) references public.shift_trades(tenant_id, id),
  foreign key (tenant_id, assignment_id) references public.shift_assignments(tenant_id, id),
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade,
  foreign key (tenant_id, charged_member_id) references public.members(tenant_id, id) on delete cascade,
  foreign key (tenant_id, bank_id) references public.leave_banks(tenant_id, id)
);
create unique index trade_no_shows_one_per_shift on public.trade_no_shows (assignment_id) where voided_at is null;
create index trade_no_shows_member_idx on public.trade_no_shows (tenant_id, member_id, occurred_at) where voided_at is null;

revoke insert, update, delete, truncate on public.trade_rules from authenticated, anon;
revoke insert, update, delete, truncate on public.trade_rule_banks from authenticated, anon;
revoke insert, update, delete, truncate on public.trade_no_shows from authenticated, anon;

alter table public.trade_rules enable row level security;
alter table public.trade_rule_banks enable row level security;
alter table public.trade_no_shows enable row level security;

-- Every member may read the department's trade rules (the trade page explains them; the pay rules read the
-- overtime flag).
create policy tenant_read on public.trade_rules for select to authenticated using (tenant_id = app.tenant_id());
create policy tenant_read on public.trade_rule_banks for select to authenticated using (tenant_id = app.tenant_id());
-- No-shows: the members involved, officers who roster-edit at that shift's station, and trade-rule admins.
create policy no_show_read on public.trade_no_shows for select to authenticated
  using (tenant_id = app.tenant_id()
         and (member_id = app.my_member_id() or charged_member_id = app.my_member_id()
              or app.has_permission_at('scheduling.roster.edit', app.assignment_unit(assignment_id))
              or app.has_permission_dept('scheduling.config.manage')));

create trigger audit after insert or update or delete on public.trade_rules
  for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.trade_rule_banks
  for each row execute function app.audit_trigger();
create trigger audit after insert or update or delete on public.trade_no_shows
  for each row execute function app.audit_trigger();

-- The department's rules as one document (the same shape as TradeRules in @soma/validators). All off when unset.
create or replace function app.trade_rules_doc() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.trade_rules; v_banks jsonb;
begin
  select * into r from public.trade_rules where tenant_id = app.tenant_id();
  select coalesce(jsonb_agg(b.bank_id order by b.bank_id), '[]'::jsonb) into v_banks
  from public.trade_rule_banks b where b.tenant_id = app.tenant_id() and b.included;
  return jsonb_build_object(
    'eligibility', case when r.eligibility_min_hours is null then null
                        else jsonb_build_object('bankIds', v_banks, 'minHours', r.eligibility_min_hours) end,
    'paybackMaxDays', r.payback_max_days,
    'maxContinuousHours', r.max_continuous_hours,
    'vehicleWarningHours', r.vehicle_warning_hours,
    'unforeseen', case when r.unforeseen_within_hours is null then null
                       else jsonb_build_object('withinHours', r.unforeseen_within_hours, 'max', r.unforeseen_max,
                                               'months', r.unforeseen_months, 'notifyDutyOfficer', r.unforeseen_notify_duty_officer) end,
    'regularScheduleOnly', coalesce(r.regular_schedule_only, false),
    'noShow', jsonb_build_object(
      'bankId', r.no_show_bank_id,
      'charge', coalesce(r.no_show_charge, 'absent_for'),
      'bar', case when r.no_show_bar_count is null then null
                  else jsonb_build_object('count', r.no_show_bar_count, 'windowMonths', r.no_show_window_months,
                                          'barMonths', r.no_show_bar_months) end),
    'tradeHoursCountTowardOvertime', coalesce(r.trade_hours_count_toward_overtime, false));
end $$;
revoke execute on function app.trade_rules_doc() from public, anon;
grant execute on function app.trade_rules_doc() to authenticated, service_role;

-- jsonb helpers: a JSON null or missing key reads as SQL null.
create or replace function app.jnum(p jsonb, k text) returns numeric
language sql immutable set search_path = '' as $$
  select case when p is null or jsonb_typeof(p) <> 'object' or jsonb_typeof(p -> k) is distinct from 'number' then null
              else (p ->> k)::numeric end
$$;
create or replace function app.jobj(p jsonb, k text) returns jsonb
language sql immutable set search_path = '' as $$
  select case when p is null or jsonb_typeof(p) <> 'object' or jsonb_typeof(p -> k) is distinct from 'object' then null else p -> k end
$$;

create or replace function app.save_trade_rules(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_elig jsonb := app.jobj(p, 'eligibility');
  v_unf jsonb := app.jobj(p, 'unforeseen');
  v_ns jsonb := app.jobj(p, 'noShow');
  v_bar jsonb := app.jobj(app.jobj(p, 'noShow'), 'bar');
  v_banks uuid[] := '{}';
  v_ns_bank uuid;
  v_charge text;
begin
  if not app.has_permission_dept('scheduling.config.manage') then
    raise exception 'not allowed: department-wide scheduling.config.manage required';
  end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'Trade rules: the rules must be a JSON object'; end if;

  if v_elig is not null then
    if jsonb_typeof(v_elig -> 'bankIds') <> 'array' or jsonb_array_length(v_elig -> 'bankIds') = 0 then
      raise exception 'Trade rules: choose at least one leave bank for eligibility';
    end if;
    select array_agg(distinct x::uuid) into v_banks from jsonb_array_elements_text(v_elig -> 'bankIds') x;
    if exists (select 1 from unnest(v_banks) b
               where not exists (select 1 from public.leave_banks lb where lb.id = b and lb.tenant_id = v_tenant and lb.archived_at is null)) then
      raise exception 'Trade rules: unknown leave bank';
    end if;
    if app.jnum(v_elig, 'minHours') is null then raise exception 'Trade rules: enter the minimum balance in hours'; end if;
  end if;

  if v_unf is not null and (app.jnum(v_unf, 'withinHours') is null or app.jnum(v_unf, 'max') is null or app.jnum(v_unf, 'months') is null) then
    raise exception 'Trade rules: a same-day limit needs the hours, the number allowed and the months';
  end if;
  if v_bar is not null and (app.jnum(v_bar, 'count') is null or app.jnum(v_bar, 'windowMonths') is null or app.jnum(v_bar, 'barMonths') is null) then
    raise exception 'Trade rules: a no-show bar needs the number of no-shows, the window and the bar length';
  end if;
  v_ns_bank := nullif(v_ns ->> 'bankId', '')::uuid;
  if v_ns_bank is not null and not exists (select 1 from public.leave_banks lb where lb.id = v_ns_bank and lb.tenant_id = v_tenant and lb.archived_at is null) then
    raise exception 'Trade rules: unknown leave bank';
  end if;
  v_charge := coalesce(v_ns ->> 'charge', 'absent_for');
  if v_charge not in ('absent_for', 'no_show') then raise exception 'Trade rules: choose whose bank a no-show is charged to'; end if;

  insert into public.trade_rules as t (
    tenant_id, eligibility_min_hours, payback_max_days, max_continuous_hours, vehicle_warning_hours,
    unforeseen_within_hours, unforeseen_max, unforeseen_months, unforeseen_notify_duty_officer, regular_schedule_only,
    no_show_bank_id, no_show_charge, no_show_bar_count, no_show_window_months, no_show_bar_months,
    trade_hours_count_toward_overtime, updated_by, updated_at)
  values (
    v_tenant, app.jnum(v_elig, 'minHours'), app.jnum(p, 'paybackMaxDays')::int, app.jnum(p, 'maxContinuousHours'),
    app.jnum(p, 'vehicleWarningHours'),
    app.jnum(v_unf, 'withinHours')::int, app.jnum(v_unf, 'max')::int, app.jnum(v_unf, 'months')::int,
    coalesce((v_unf ->> 'notifyDutyOfficer')::boolean, true), coalesce((p ->> 'regularScheduleOnly')::boolean, false),
    v_ns_bank, v_charge, app.jnum(v_bar, 'count')::int, app.jnum(v_bar, 'windowMonths')::int, app.jnum(v_bar, 'barMonths')::int,
    coalesce((p ->> 'tradeHoursCountTowardOvertime')::boolean, false), auth.uid(), now())
  on conflict (tenant_id) do update set
    eligibility_min_hours = excluded.eligibility_min_hours, payback_max_days = excluded.payback_max_days,
    max_continuous_hours = excluded.max_continuous_hours, vehicle_warning_hours = excluded.vehicle_warning_hours,
    unforeseen_within_hours = excluded.unforeseen_within_hours, unforeseen_max = excluded.unforeseen_max,
    unforeseen_months = excluded.unforeseen_months, unforeseen_notify_duty_officer = excluded.unforeseen_notify_duty_officer,
    regular_schedule_only = excluded.regular_schedule_only, no_show_bank_id = excluded.no_show_bank_id,
    no_show_charge = excluded.no_show_charge, no_show_bar_count = excluded.no_show_bar_count,
    no_show_window_months = excluded.no_show_window_months, no_show_bar_months = excluded.no_show_bar_months,
    trade_hours_count_toward_overtime = excluded.trade_hours_count_toward_overtime,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  update public.trade_rule_banks set included = false, updated_at = now()
   where tenant_id = v_tenant and included and not (bank_id = any(coalesce(v_banks, '{}')));
  insert into public.trade_rule_banks (tenant_id, bank_id)
  select v_tenant, b from unnest(coalesce(v_banks, '{}')) b
  on conflict (tenant_id, bank_id) do update set included = true, updated_at = now() where not public.trade_rule_banks.included;
exception
  when check_violation then raise exception 'Trade rules: a number is out of range (%)', sqlerrm;
  when invalid_text_representation then raise exception 'Trade rules: a value is not valid (%)', sqlerrm;
end $$;
revoke execute on function app.save_trade_rules(jsonb) from public, anon;
grant execute on function app.save_trade_rules(jsonb) to authenticated;

-- Hours a member would work in a row: the block of their scheduled shifts that touch or overlap the shift
-- they take, without the shift they give away.
create or replace function app.trade_continuous_hours(p_member uuid, p_take uuid, p_give uuid) returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare v_s timestamptz; v_e timestamptz; v_ns timestamptz; v_ne timestamptz;
begin
  select lower(during), upper(during) into v_s, v_e from public.shift_assignments where id = p_take and tenant_id = app.tenant_id();
  if v_s is null then return null; end if;
  loop
    select least(v_s, min(lower(a.during))), greatest(v_e, max(upper(a.during))) into v_ns, v_ne
    from public.shift_assignments a
    where a.tenant_id = app.tenant_id() and a.member_id = p_member and a.status = 'scheduled' and a.type <> 'kelly'
      and a.id <> p_take and a.id is distinct from p_give
      and (a.during && tstzrange(v_s, v_e) or a.during operator(pg_catalog.-|-) tstzrange(v_s, v_e));
    v_ns := coalesce(v_ns, v_s); v_ne := coalesce(v_ne, v_e);
    exit when v_ns = v_s and v_ne = v_e;
    v_s := v_ns; v_e := v_ne;
  end loop;
  return round((extract(epoch from v_e - v_s) / 3600)::numeric, 2);
end $$;
revoke execute on function app.trade_continuous_hours(uuid, uuid, uuid) from public, anon, authenticated;

-- When the member's no-show bar ends (null when not barred): the latest no-show that completed `count` no-shows
-- within `window` months, plus `bar` months.
create or replace function app.trade_barred_until(p_member uuid, p_count int, p_window int, p_bar int) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select max(n.occurred_at + make_interval(months => p_bar))
  from public.trade_no_shows n
  where n.tenant_id = app.tenant_id() and n.member_id = p_member and n.voided_at is null
    and (select count(*) from public.trade_no_shows n2
         where n2.tenant_id = n.tenant_id and n2.member_id = p_member and n2.voided_at is null
           and n2.occurred_at <= n.occurred_at and n2.occurred_at > n.occurred_at - make_interval(months => p_window)) >= p_count
$$;
revoke execute on function app.trade_barred_until(uuid, int, int, int) from public, anon, authenticated;

create or replace function app.trade_hours_text(p numeric) returns text
language sql immutable set search_path = '' as $$
  select case when p = trunc(p) then trunc(p)::text else trim(trailing '0' from round(p, 2)::text) end || ' h'
$$;

-- Evaluate the rules for a proposed swap: the requester gives p_req and takes p_cp; the counterparty the reverse.
-- One row per rule and member: severity 'block' (refuses the trade when not ok), 'warn' (shown, never refuses)
-- or 'info'. `message` may include personal details (leave balance, no-show history); `public_message` is safe
-- to show to the other member. Internal: called by the trade trigger and app.preview_trade_rules.
create or replace function app.trade_rule_check(p_req uuid, p_cp uuid, p_rules jsonb, p_exclude_trade uuid default null)
returns table (seq int, rule text, member_id uuid, severity text, ok boolean, message text, public_message text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_tenant uuid := app.tenant_id();
  v_tz text;
  r jsonb := coalesce(p_rules, app.trade_rules_doc());
  v_elig jsonb := app.jobj(coalesce(p_rules, app.trade_rules_doc()), 'eligibility');
  v_unf jsonb := app.jobj(coalesce(p_rules, app.trade_rules_doc()), 'unforeseen');
  v_bar jsonb := app.jobj(app.jobj(coalesce(p_rules, app.trade_rules_doc()), 'noShow'), 'bar');
  a1 public.shift_assignments;
  a2 public.shift_assignments;
  g public.shift_assignments;      -- the shift the party gives away
  tk public.shift_assignments;     -- the shift the party takes
  v_party uuid;
  v_name text;
  v_days int;
  v_max numeric;
  v_n numeric;
  v_labels text;
  v_until timestamptz;
  v_count int;
  i int;
begin
  select t.timezone into v_tz from public.tenants t where t.id = v_tenant;
  select * into a1 from public.shift_assignments a where a.id = p_req and a.tenant_id = v_tenant;
  select * into a2 from public.shift_assignments a where a.id = p_cp and a.tenant_id = v_tenant;
  if a1.id is null or a2.id is null then raise exception 'That shift was not found'; end if;
  if a1.member_id = a2.member_id then raise exception 'Choose shifts worked by two different members'; end if;
  seq := 0;

  -- Normal schedule only.
  if coalesce((r ->> 'regularScheduleOnly')::boolean, false) then
    for i in 1..2 loop
      g := case when i = 1 then a1 else a2 end;
      select m.first_name || ' ' || m.last_name into v_name from public.members m where m.id = g.member_id;
      seq := seq + 1; rule := 'normal_schedule'; member_id := g.member_id; severity := 'block'; ok := g.type = 'regular';
      message := case when ok then v_name || '''s shift on ' || to_char(lower(g.during) at time zone v_tz, 'Dy DD Mon YYYY') || ' is on the normal schedule.'
                      else v_name || '''s shift on ' || to_char(lower(g.during) at time zone v_tz, 'Dy DD Mon YYYY') || ' is ' || g.type
                           || ', not the normal schedule. Only normal-schedule shifts can be traded.' end;
      public_message := message;
      return next;
    end loop;
  end if;

  -- Payback window: the two shift dates (both are always known for a swap).
  v_max := app.jnum(r, 'paybackMaxDays');
  if v_max is not null then
    v_days := abs(((lower(a1.during) at time zone v_tz)::date - (lower(a2.during) at time zone v_tz)::date));
    seq := seq + 1; rule := 'payback'; member_id := null; severity := 'block'; ok := v_days <= v_max;
    message := case when ok then 'The trade is paid back within ' || v_days || ' day' || case when v_days = 1 then '' else 's' end
                                 || ' (the limit is ' || v_max || ' day' || case when v_max = 1 then '' else 's' end || ').'
                    else 'The two shifts are ' || v_days || ' days apart; trades must be paid back within '
                         || v_max || ' day' || case when v_max = 1 then '' else 's' end || '.' end;
    public_message := message;
    return next;
  end if;

  for i in 1..2 loop
    g := case when i = 1 then a1 else a2 end;
    tk := case when i = 1 then a2 else a1 end;
    v_party := g.member_id;
    select m.first_name || ' ' || m.last_name into v_name from public.members m where m.id = v_party;

    -- Eligibility: a minimum balance across the chosen banks.
    if v_elig is not null then
      v_max := app.jnum(v_elig, 'minHours');
      select coalesce(sum(l.hours), 0) into v_n from public.leave_ledger l
      where l.tenant_id = v_tenant and l.member_id = v_party
        and l.bank_id in (select x::uuid from jsonb_array_elements_text(v_elig -> 'bankIds') x);
      select string_agg(b.label, ' and ' order by b.label) into v_labels from public.leave_banks b
      where b.tenant_id = v_tenant and b.id in (select x::uuid from jsonb_array_elements_text(v_elig -> 'bankIds') x);
      seq := seq + 1; rule := 'eligibility'; member_id := v_party; severity := 'block'; ok := v_n >= v_max;
      message := v_name || ' has ' || app.trade_hours_text(v_n) || ' in ' || coalesce(v_labels, 'the chosen banks')
                 || case when ok then ' (at least ' || app.trade_hours_text(v_max) || ' needed).'
                         else '; trading needs at least ' || app.trade_hours_text(v_max) || '.' end;
      public_message := case when ok then v_name || ' has enough leave banked to trade.'
                             else v_name || ' is not eligible to trade right now (leave balance below the department minimum).' end;
      return next;
    end if;

    -- Continuous hours and the vehicle warning.
    if app.jnum(r, 'maxContinuousHours') is not null or app.jnum(r, 'vehicleWarningHours') is not null then
      v_n := app.trade_continuous_hours(v_party, tk.id, g.id);
      v_max := app.jnum(r, 'maxContinuousHours');
      if v_max is not null then
        seq := seq + 1; rule := 'continuous_hours'; member_id := v_party; severity := 'block'; ok := v_n <= v_max;
        message := case when ok then v_name || ' would work at most ' || app.trade_hours_text(v_n) || ' in a row (the limit is ' || app.trade_hours_text(v_max) || ').'
                        else v_name || ' would work ' || app.trade_hours_text(v_n) || ' in a row with this trade; the limit is ' || app.trade_hours_text(v_max) || '.' end;
        public_message := message;
        return next;
      end if;
      v_max := app.jnum(r, 'vehicleWarningHours');
      if v_max is not null and v_n > v_max then
        seq := seq + 1; rule := 'vehicle'; member_id := v_party; severity := 'warn'; ok := false;
        message := v_name || ' would be on duty ' || app.trade_hours_text(v_n) || ' in a row: after ' || app.trade_hours_text(v_max)
                   || ' they must not drive or operate a vehicle.';
        public_message := message;
        return next;
      end if;
    end if;

    -- Same-day ("unforeseen") trades: the party gives away a shift that starts soon.
    if v_unf is not null and lower(g.during) < now() + make_interval(hours => app.jnum(v_unf, 'withinHours')::int) then
      select count(*) into v_count from public.shift_trades t
      where t.tenant_id = v_tenant and t.id is distinct from p_exclude_trade
        and t.status in ('awaiting_member', 'awaiting_approval', 'approved')
        and t.created_at > now() - make_interval(months => app.jnum(v_unf, 'months')::int)
        and ((t.requester_id = v_party and t.requester_unforeseen) or (t.counterparty_id = v_party and t.counterparty_unforeseen));
      v_max := app.jnum(v_unf, 'max');
      seq := seq + 1; rule := 'same_day'; member_id := v_party; severity := 'block'; ok := v_count + 1 <= v_max;
      message := case when ok then 'This is a same-day trade for ' || v_name || ' (' || (v_count + 1) || ' of ' || v_max
                                   || ' allowed in ' || app.jnum(v_unf, 'months') || ' months).'
                                   || case when coalesce((v_unf ->> 'notifyDutyOfficer')::boolean, true) then ' The duty officer is notified.' else '' end
                      else v_name || ' has already made ' || v_count || ' same-day trade' || case when v_count = 1 then '' else 's' end
                           || ' in the last ' || app.jnum(v_unf, 'months') || ' months; the limit is ' || v_max || '.' end;
      public_message := message;
      return next;
    end if;

    -- No-show bar.
    if v_bar is not null then
      v_until := app.trade_barred_until(v_party, app.jnum(v_bar, 'count')::int, app.jnum(v_bar, 'windowMonths')::int, app.jnum(v_bar, 'barMonths')::int);
      seq := seq + 1; rule := 'no_show_bar'; member_id := v_party; severity := 'block'; ok := v_until is null or v_until <= now();
      message := case when ok then v_name || ' is not barred from trading.'
                      else v_name || ' may not trade until ' || to_char(v_until at time zone v_tz, 'Dy DD Mon YYYY') || ': '
                           || app.jnum(v_bar, 'count') || ' no-shows on trades within ' || app.jnum(v_bar, 'windowMonths') || ' months.' end;
      public_message := case when ok then message else v_name || ' may not trade right now.' end;
      return next;
    end if;
  end loop;
end $$;
revoke execute on function app.trade_rule_check(uuid, uuid, jsonb, uuid) from public, anon, authenticated;

-- "Member A wants to trade with B — allowed? why?" for the rules wizard: draft rules (or the saved ones when
-- p_rules is null). Reads balances and no-shows, so it needs department-wide scheduling.config.manage. Writes nothing.
create or replace function app.preview_trade_rules(p_req uuid, p_cp uuid, p_rules jsonb default null)
returns table (seq int, rule text, member_id uuid, severity text, ok boolean, message text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.has_permission_dept('scheduling.config.manage') then
    raise exception 'not allowed: department-wide scheduling.config.manage required';
  end if;
  return query select c.seq, c.rule, c.member_id, c.severity, c.ok, c.message from app.trade_rule_check(p_req, p_cp, p_rules) c;
end $$;
revoke execute on function app.preview_trade_rules(uuid, uuid, jsonb) from public, anon;
grant execute on function app.preview_trade_rules(uuid, uuid, jsonb) to authenticated;

-- Members who roster-edit at the shift's station (department-wide or over an ancestor unit): the duty officers.
create or replace function app.trade_duty_officers(p_assignment uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select distinct g.member_id
  from public.role_grants g
  join public.role_permissions rp on rp.role_id = g.role_id and rp.permission = 'scheduling.roster.edit'
  join public.members m on m.id = g.member_id and m.status <> 'separated'
  join public.org_units u on u.id = app.assignment_unit(p_assignment)
  left join public.org_units gu on gu.id = g.scope_org_unit_id
  where g.tenant_id = app.tenant_id() and g.valid @> now()
    and (g.scope_kind = 'department' or (g.scope_kind = 'org_unit' and u.path operator(extensions.<@) gu.path))
$$;
revoke execute on function app.trade_duty_officers(uuid) from public, anon, authenticated;

-- Enforce the rules when a trade is requested (insert) or accepted (awaiting_member -> awaiting_approval).
create or replace function app.trade_rules_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb := app.trade_rules_doc();
  v_unf jsonb := app.jobj(app.trade_rules_doc(), 'unforeseen');
  v_block record;
  v_me uuid := app.my_member_id();
  a1 public.shift_assignments;
  a2 public.shift_assignments;
  v_names text;
  v_tz text;
  v_notified boolean := false;
  v_officer uuid;
  i int;
  g public.shift_assignments;
begin
  if tg_op = 'UPDATE' and not (old.status = 'awaiting_member' and new.status = 'awaiting_approval') then return new; end if;

  select c.* into v_block
  from app.trade_rule_check(new.requester_assignment_id, new.counterparty_assignment_id, r, case when tg_op = 'UPDATE' then new.id end) c
  where c.severity = 'block' and not c.ok order by c.seq limit 1;
  if found then
    raise exception 'Trade rule: %', case when v_block.member_id is not distinct from v_me or v_block.member_id is null
                                          then v_block.message else v_block.public_message end;
  end if;

  if v_unf is not null then
    select * into a1 from public.shift_assignments where id = new.requester_assignment_id;
    select * into a2 from public.shift_assignments where id = new.counterparty_assignment_id;
    select t.timezone into v_tz from public.tenants t where t.id = new.tenant_id;
    select string_agg(m.first_name || ' ' || m.last_name, ' and ' order by m.last_name, m.first_name) into v_names
    from public.members m where m.id in (new.requester_id, new.counterparty_id);
    for i in 1..2 loop
      g := case when i = 1 then a1 else a2 end;
      if lower(g.during) < now() + make_interval(hours => app.jnum(v_unf, 'withinHours')::int)
         and not (case when i = 1 then new.requester_unforeseen else new.counterparty_unforeseen end) then
        if i = 1 then new.requester_unforeseen := true; else new.counterparty_unforeseen := true; end if;
        if coalesce((v_unf ->> 'notifyDutyOfficer')::boolean, true) then
          for v_officer in select o from app.trade_duty_officers(g.id) o
                           where o not in (new.requester_id, new.counterparty_id) loop
            perform app.notify_internal(v_officer, 'trade', 'Same-day shift trade',
              v_names || ' have a same-day trade for the shift on '
              || to_char(lower(g.during) at time zone v_tz, 'Dy DD Mon YYYY HH24:MI') || '.', '/trades');
          end loop;
          v_notified := true;
        end if;
      end if;
    end loop;
    if v_notified then new.duty_officer_notified_at := now(); end if;
  end if;
  return new;
end $$;
revoke execute on function app.trade_rules_guard() from public, anon, authenticated;

create trigger trade_rules before insert or update of status on public.shift_trades
  for each row execute function app.trade_rules_guard();

-- Record that the member due to work a traded shift did not show. The hours are charged, unpaid, to the bank in
-- the rules (to the member the shift was traded away from, or to the no-show, as configured).
create or replace function app.record_trade_no_show(p_trade uuid, p_assignment uuid, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_t public.shift_trades;
  v_a public.shift_assignments;
  v_rules public.trade_rules;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_absent_for uuid;
  v_charged uuid;
  v_hours numeric;
  v_id uuid;
  v_tz text;
  v_date date;
begin
  select * into v_t from public.shift_trades where id = p_trade and tenant_id = v_tenant;
  if v_t.id is null or v_t.status <> 'approved' then raise exception 'No-show: the trade is not approved'; end if;
  if p_assignment not in (v_t.requester_assignment_id, v_t.counterparty_assignment_id) then
    raise exception 'No-show: that shift is not part of this trade';
  end if;
  select * into v_a from public.shift_assignments where id = p_assignment and tenant_id = v_tenant for update;
  if not app.has_permission_at('scheduling.roster.edit', app.assignment_unit(v_a.id)) then
    raise exception 'No-show: not in your scope (roster edit at that station is needed)';
  end if;
  if lower(v_a.during) > now() then raise exception 'No-show: the shift has not started yet'; end if;
  if v_note is null or length(v_note) < 5 then raise exception 'No-show: explain what happened (at least 5 characters)'; end if;
  if length(v_note) > 300 then raise exception 'No-show: keep the note under 300 characters'; end if;
  if exists (select 1 from public.trade_no_shows n where n.assignment_id = v_a.id and n.voided_at is null) then
    raise exception 'No-show: already recorded for that shift';
  end if;

  select * into v_rules from public.trade_rules where tenant_id = v_tenant;
  v_absent_for := case when v_a.member_id = v_t.counterparty_id then v_t.requester_id else v_t.counterparty_id end;
  v_charged := case when coalesce(v_rules.no_show_charge, 'absent_for') = 'no_show' then v_a.member_id else v_absent_for end;
  v_hours := round((extract(epoch from upper(v_a.during) - lower(v_a.during)) / 3600)::numeric, 2);
  select t.timezone into v_tz from public.tenants t where t.id = v_tenant;
  v_date := (lower(v_a.during) at time zone v_tz)::date;

  insert into public.trade_no_shows (tenant_id, trade_id, assignment_id, member_id, charged_member_id, bank_id, hours, occurred_at, note)
  values (v_tenant, v_t.id, v_a.id, v_a.member_id, v_charged, v_rules.no_show_bank_id, v_hours, lower(v_a.during), v_note)
  returning id into v_id;

  if v_rules.no_show_bank_id is not null then
    insert into public.leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, run_key, note, explain)
    values (v_tenant, v_charged, v_rules.no_show_bank_id, 'adjust', -v_hours, v_date, 'trade-no-show:' || v_id,
            'Trade no-show on ' || v_date || ', charged unpaid',
            jsonb_build_array(jsonb_build_object('rule', 'trade_no_show', 'message', 'Missed traded shift: ' || v_note)));
  end if;

  perform app.notify_internal(v_a.member_id, 'trade', 'Trade no-show recorded',
    'You were recorded as a no-show for the traded shift on ' || v_date || '.', '/trades');
  if v_charged <> v_a.member_id then
    perform app.notify_internal(v_charged, 'trade', 'Trade no-show charged',
      'The member covering your traded shift on ' || v_date || ' did not show; ' || app.trade_hours_text(v_hours)
      || ' was charged to your leave, unpaid.', '/trades');
  end if;
  return v_id;
end $$;
revoke execute on function app.record_trade_no_show(uuid, uuid, text) from public, anon;
grant execute on function app.record_trade_no_show(uuid, uuid, text) to authenticated;

create or replace function app.void_trade_no_show(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_n public.trade_no_shows;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  select * into v_n from public.trade_no_shows where id = p_id and tenant_id = app.tenant_id() for update;
  if v_n.id is null then raise exception 'No-show: unknown record'; end if;
  if not app.has_permission_at('scheduling.roster.edit', app.assignment_unit(v_n.assignment_id)) then
    raise exception 'No-show: not in your scope (roster edit at that station is needed)';
  end if;
  if v_reason is null or length(v_reason) < 5 then raise exception 'No-show: explain why it is voided (at least 5 characters)'; end if;
  if v_n.voided_at is not null then raise exception 'No-show: already voided'; end if;
  update public.trade_no_shows set voided_at = now(), voided_by = auth.uid(), void_reason = v_reason where id = v_n.id;
  if v_n.bank_id is not null then
    insert into public.leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, run_key, note)
    select v_n.tenant_id, v_n.charged_member_id, v_n.bank_id, 'reversal', v_n.hours, l.effective_date,
           'trade-no-show-void:' || v_n.id, 'Trade no-show voided: ' || v_reason
    from public.leave_ledger l where l.run_key = 'trade-no-show:' || v_n.id and l.tenant_id = v_n.tenant_id;
  end if;
end $$;
revoke execute on function app.void_trade_no_show(uuid, text) from public, anon;
grant execute on function app.void_trade_no_show(uuid, text) to authenticated;
