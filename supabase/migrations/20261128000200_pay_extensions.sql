-- Pay extensions: a department holiday calendar, members' holiday pay-or-comp elections, and comp time
-- payout requests. Closing a pay period now also posts comp payouts and expiries to the leave ledger,
-- and reopening reverses them. Nothing here is department-specific: every holiday, hour and rule is data.
--
-- * holidays            - the calendar: a date rule (fixed / nth weekday / explicit), a weekend
--                         observed-date rule and the hours credited. Written only by app.save_holiday
--                         and app.set_holiday_archived (department-wide pay.manage). Never deleted.
-- * holiday_elections   - append-only: a member's choice of pay or comp for one observed holiday; the
--                         latest one made inside the pay rules' election window counts.
-- * comp_payout_requests- a member asks to be paid out comp hours; payroll approves or denies; closing
--                         the pay period pays approved requests and marks them paid.

-- Holidays ------------------------------------------------------------------------------------------

create or replace function app.holiday_rule_valid(p_rule jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case p_rule->>'kind'
    when 'fixed' then
      (p_rule->>'month') ~ '^\d{1,2}$' and (p_rule->>'month')::int between 1 and 12
      and (p_rule->>'day') ~ '^\d{1,2}$' and (p_rule->>'day')::int between 1 and 31
    when 'nth_weekday' then
      (p_rule->>'month') ~ '^\d{1,2}$' and (p_rule->>'month')::int between 1 and 12
      and (p_rule->>'weekday') ~ '^\d$' and (p_rule->>'weekday')::int between 1 and 7
      and (p_rule->>'nth') ~ '^-?\d$' and (p_rule->>'nth')::int in (-1, 1, 2, 3, 4, 5)
    when 'explicit' then
      (p_rule->>'date') ~ '^\d{4}-\d{2}-\d{2}$'
    else false
  end
$$;
grant execute on function app.holiday_rule_valid(jsonb) to authenticated, service_role;

create table public.holidays (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(trim(label)) between 1 and 80),
  rule jsonb not null check (jsonb_typeof(rule) = 'object' and app.holiday_rule_valid(rule)),
  observed text not null default 'none' check (observed in ('none', 'nearest_weekday', 'next_weekday', 'previous_weekday')),
  hours numeric(6,2) not null check (hours > 0 and hours <= 48),
  sort int not null default 0,
  archived_at timestamptz,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tenant_id, key),
  unique (tenant_id, id)
);

revoke insert, update, delete, truncate on public.holidays from authenticated, anon;
alter table public.holidays enable row level security;
-- Every member may see the calendar (they elect pay or comp for it).
create policy tenant_read on public.holidays for select to authenticated
  using (tenant_id = app.tenant_id());
create trigger audit after insert or update or delete on public.holidays
  for each row execute function app.audit_trigger();

-- Add a holiday or update the one with the same key (an archived one is restored).
create or replace function app.save_holiday(p_key text, p_label text, p_rule jsonb, p_observed text, p_hours numeric)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.has_permission_dept('pay.manage') then raise exception 'not allowed: pay.manage required'; end if;
  if p_rule is null or jsonb_typeof(p_rule) <> 'object' or not app.holiday_rule_valid(p_rule) then
    raise exception 'That holiday date rule is not valid';
  end if;
  begin
    if p_rule->>'kind' = 'fixed' then perform make_date(2024, (p_rule->>'month')::int, (p_rule->>'day')::int); end if;
    if p_rule->>'kind' = 'explicit' then perform (p_rule->>'date')::date; end if;
  exception when others then
    raise exception 'That date does not exist';
  end;
  if p_hours is null or p_hours <= 0 or p_hours > 48 then raise exception 'Holiday hours must be between 0 and 48'; end if;
  insert into public.holidays (tenant_id, key, label, rule, observed, hours, sort)
  values (app.tenant_id(), p_key, trim(p_label), p_rule, coalesce(p_observed, 'none'), p_hours,
          (select coalesce(max(sort), 0) + 1 from public.holidays where tenant_id = app.tenant_id()))
  on conflict (tenant_id, key) do update
    set label = excluded.label, rule = excluded.rule, observed = excluded.observed, hours = excluded.hours, archived_at = null
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.save_holiday(text, text, jsonb, text, numeric) from public, anon;
grant execute on function app.save_holiday(text, text, jsonb, text, numeric) to authenticated;

create or replace function app.set_holiday_archived(p_id uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_permission_dept('pay.manage') then raise exception 'not allowed: pay.manage required'; end if;
  update public.holidays set archived_at = case when p_archived then coalesce(archived_at, now()) end
   where id = p_id and tenant_id = app.tenant_id();
  if not found then raise exception 'unknown holiday'; end if;
end $$;
revoke execute on function app.set_holiday_archived(uuid, boolean) from public, anon;
grant execute on function app.set_holiday_archived(uuid, boolean) to authenticated;

-- Holiday elections (append-only) ---------------------------------------------------------------

create table public.holiday_elections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null,
  holiday_id uuid not null,
  observed_on date not null,
  choice text not null check (choice in ('pay', 'comp')),
  made_on date not null,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  unique (tenant_id, id),
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade,
  foreign key (tenant_id, holiday_id) references public.holidays(tenant_id, id)
);
create index holiday_elections_member_idx on public.holiday_elections (tenant_id, member_id, observed_on);

revoke insert, update, delete, truncate on public.holiday_elections from authenticated, anon;
revoke update, delete, truncate on public.holiday_elections from service_role;
alter table public.holiday_elections enable row level security;
create policy own_or_pay_read on public.holiday_elections for select to authenticated
  using (tenant_id = app.tenant_id() and (member_id = app.my_member_id() or app.can_view_pay()));
create trigger audit after insert or update or delete on public.holiday_elections
  for each row execute function app.audit_trigger();

-- A member records their own choice; payroll (department-wide pay.manage) may record it for anyone.
create or replace function app.elect_holiday(p_member uuid, p_holiday uuid, p_observed date, p_choice text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_id uuid;
begin
  if v_tenant is null then raise exception 'not allowed: no active department'; end if;
  if p_member is distinct from app.my_member_id() and not app.has_permission_dept('pay.manage') then
    raise exception 'not allowed: you can only choose for yourself';
  end if;
  if p_choice not in ('pay', 'comp') then raise exception 'Choose pay or comp'; end if;
  if not exists (select 1 from public.members where id = p_member and tenant_id = v_tenant) then raise exception 'unknown member'; end if;
  if not exists (select 1 from public.holidays where id = p_holiday and tenant_id = v_tenant and archived_at is null) then
    raise exception 'unknown holiday';
  end if;
  if p_observed is null then raise exception 'Choose the holiday date'; end if;
  if app.is_date_closed(p_observed) then raise exception 'That pay period is closed'; end if;
  insert into public.holiday_elections (tenant_id, member_id, holiday_id, observed_on, choice, made_on)
  values (v_tenant, p_member, p_holiday, p_observed, p_choice,
          (select (now() at time zone t.timezone)::date from public.tenants t where t.id = v_tenant))
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.elect_holiday(uuid, uuid, date, text) from public, anon;
grant execute on function app.elect_holiday(uuid, uuid, date, text) to authenticated;

-- Comp payout requests --------------------------------------------------------------------------

create table public.comp_payout_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null,
  bank_id uuid not null,
  hours numeric(8,2) not null check (hours > 0 and hours <= 2000),
  note text check (note is null or length(note) <= 500),
  status text not null default 'requested' check (status in ('requested', 'approved', 'denied', 'cancelled', 'paid')),
  requested_by uuid default auth.uid() references auth.users(id) on delete set null,
  requested_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 500),
  paid_close_id uuid,
  unique (tenant_id, id),
  check ((status = 'paid') = (paid_close_id is not null)),
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade,
  foreign key (tenant_id, bank_id) references public.leave_banks(tenant_id, id),
  foreign key (tenant_id, paid_close_id) references public.pay_period_closes(tenant_id, id)
);
create index comp_payout_requests_member_idx on public.comp_payout_requests (tenant_id, member_id, status);

revoke insert, update, delete, truncate on public.comp_payout_requests from authenticated, anon;
alter table public.comp_payout_requests enable row level security;
create policy own_or_pay_read on public.comp_payout_requests for select to authenticated
  using (tenant_id = app.tenant_id() and (member_id = app.my_member_id() or app.can_view_pay()));
create trigger audit after insert or update or delete on public.comp_payout_requests
  for each row execute function app.audit_trigger();

-- A member asks for a payout from their own bank (or payroll on their behalf). The hours must be in the
-- bank, net of their other open requests.
create or replace function app.request_comp_payout(p_member uuid, p_bank_key text, p_hours numeric, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_bank uuid;
  v_balance numeric;
  v_open numeric;
  v_id uuid;
begin
  if v_tenant is null then raise exception 'not allowed: no active department'; end if;
  if p_member is distinct from app.my_member_id() and not app.has_permission_dept('pay.manage') then
    raise exception 'not allowed: you can only ask for your own payout';
  end if;
  if p_hours is null or p_hours <= 0 then raise exception 'Enter the hours to be paid out'; end if;
  select id into v_bank from public.leave_banks where tenant_id = v_tenant and key = p_bank_key and archived_at is null;
  if v_bank is null then raise exception 'Unknown leave bank'; end if;
  select coalesce(sum(hours), 0) into v_balance from public.leave_ledger where tenant_id = v_tenant and member_id = p_member and bank_id = v_bank;
  select coalesce(sum(hours), 0) into v_open from public.comp_payout_requests
   where tenant_id = v_tenant and member_id = p_member and bank_id = v_bank and status in ('requested', 'approved');
  if round(p_hours, 2) > v_balance - v_open then
    raise exception 'Only % h are available to pay out', greatest(v_balance - v_open, 0);
  end if;
  insert into public.comp_payout_requests (tenant_id, member_id, bank_id, hours, note)
  values (v_tenant, p_member, v_bank, round(p_hours, 2), nullif(trim(coalesce(p_note, '')), ''))
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.request_comp_payout(uuid, text, numeric, text) from public, anon;
grant execute on function app.request_comp_payout(uuid, text, numeric, text) to authenticated;

create or replace function app.decide_comp_payout(p_id uuid, p_approve boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_permission_dept('pay.manage') then raise exception 'not allowed: pay.manage required'; end if;
  update public.comp_payout_requests
     set status = case when p_approve then 'approved' else 'denied' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = nullif(trim(coalesce(p_note, '')), '')
   where id = p_id and tenant_id = app.tenant_id() and status = 'requested';
  if not found then raise exception 'That payout request is not waiting for a decision'; end if;
end $$;
revoke execute on function app.decide_comp_payout(uuid, boolean, text) from public, anon;
grant execute on function app.decide_comp_payout(uuid, boolean, text) to authenticated;

-- The member (or payroll) withdraws a request that has not been paid.
create or replace function app.cancel_comp_payout(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.comp_payout_requests set status = 'cancelled'
   where id = p_id and tenant_id = app.tenant_id() and status in ('requested', 'approved')
     and (member_id = app.my_member_id() or app.has_permission_dept('pay.manage'));
  if not found then raise exception 'That payout request cannot be cancelled'; end if;
end $$;
revoke execute on function app.cancel_comp_payout(uuid) from public, anon;
grant execute on function app.cancel_comp_payout(uuid) to authenticated;

-- Close and reopen: earn, payout and expire postings ----------------------------------------------

-- p_comp is [{member_id, bank_key, hours, kind?, request_id?}], all hours positive:
--   kind 'earn' (default)  credit, run_key comp:<close>
--   kind 'payout'          debit for an approved payout request (marked paid), run_key comp-payout:<request>:<close>
--   kind 'expire'          debit for comp hours past their use-by date, run_key comp-expire:<close>
create or replace function app.close_pay_period(p_start date, p_end date, p_snapshot jsonb, p_comp jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_id uuid;
  v_row record;
  v_bank uuid;
  v_hours numeric;
  v_kind text;
  v_posted jsonb := '[]'::jsonb;
begin
  if not app.has_permission_dept('pay.manage') then raise exception 'not allowed: pay.manage required'; end if;
  if p_start is null or p_end is null or p_end <= p_start then raise exception 'invalid pay period'; end if;
  if p_snapshot is null or jsonb_typeof(p_snapshot) is distinct from 'object' then raise exception 'missing pay period snapshot'; end if;
  if p_comp is null or jsonb_typeof(p_comp) is distinct from 'array' then raise exception 'comp credits must be a list'; end if;
  if exists (select 1 from public.pay_period_closes c
             where c.tenant_id = v_tenant and c.status = 'closed'
               and daterange(c.period_start, c.period_end) && daterange(p_start, p_end)) then
    raise exception 'That pay period overlaps a closed period';
  end if;

  insert into public.pay_period_closes (tenant_id, period_start, period_end, snapshot)
  values (v_tenant, p_start, p_end, p_snapshot) returning id into v_id;

  for v_row in select (e->>'member_id')::uuid as member_id, e->>'bank_key' as bank_key, (e->>'hours')::numeric as hours,
                      coalesce(e->>'kind', 'earn') as kind, (e->>'request_id')::uuid as request_id
               from jsonb_array_elements(p_comp) e loop
    v_hours := round(coalesce(v_row.hours, 0), 2);
    v_kind := v_row.kind;
    continue when v_hours <= 0;
    if v_kind not in ('earn', 'payout', 'expire') then raise exception 'unknown comp posting kind "%"', v_kind; end if;
    select b.id into v_bank from public.leave_banks b where b.tenant_id = v_tenant and b.key = v_row.bank_key;
    if v_bank is null then raise exception 'Unknown leave bank "%" for comp time', v_row.bank_key; end if;
    if not exists (select 1 from public.members m where m.id = v_row.member_id and m.tenant_id = v_tenant) then
      raise exception 'unknown member in comp credits';
    end if;
    if v_kind = 'earn' then
      insert into public.leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, run_key, note)
      values (v_tenant, v_row.member_id, v_bank, 'earn', v_hours, p_end - 1, 'comp:' || v_id,
              'Comp time earned ' || p_start || ' to ' || (p_end - 1));
    elsif v_kind = 'payout' then
      update public.comp_payout_requests set status = 'paid', paid_close_id = v_id
       where id = v_row.request_id and tenant_id = v_tenant and member_id = v_row.member_id and bank_id = v_bank and status = 'approved';
      if not found then raise exception 'That comp payout request is not approved'; end if;
      insert into public.leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, run_key, note)
      values (v_tenant, v_row.member_id, v_bank, 'payout', -v_hours, p_end - 1, 'comp-payout:' || v_row.request_id || ':' || v_id,
              'Comp time paid out in the pay period ' || p_start || ' to ' || (p_end - 1));
    else
      insert into public.leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, run_key, note)
      values (v_tenant, v_row.member_id, v_bank, 'expire', -v_hours, p_end - 1, 'comp-expire:' || v_id,
              'Comp time past its use-by date, expired at the close of ' || p_start || ' to ' || (p_end - 1));
    end if;
    v_posted := v_posted || jsonb_build_object('member_id', v_row.member_id, 'bank_id', v_bank, 'hours', v_hours,
                                               'kind', v_kind, 'request_id', v_row.request_id);
  end loop;

  update public.pay_period_closes set comp_posted = v_posted where id = v_id;
  return v_id;
end $$;
revoke execute on function app.close_pay_period(date, date, jsonb, jsonb) from public, anon;
grant execute on function app.close_pay_period(date, date, jsonb, jsonb) to authenticated;

-- Reopen: every posting is reversed once (earn back out, payouts and expiries back in) and paid
-- payout requests return to approved.
create or replace function app.reopen_pay_period(p_close uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_tenant uuid := app.tenant_id();
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_close public.pay_period_closes;
  v_row record;
  v_today date;
  v_sign numeric;
begin
  if not app.has_permission_dept('pay.manage') then raise exception 'not allowed: pay.manage required'; end if;
  if length(coalesce(v_reason, '')) < 5 then raise exception 'explain why the period is reopened (at least 5 characters)'; end if;
  select * into v_close from public.pay_period_closes where id = p_close and tenant_id = v_tenant for update;
  if not found then raise exception 'unknown pay period close'; end if;
  if v_close.status <> 'closed' then raise exception 'That pay period is already reopened'; end if;
  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = v_tenant;

  for v_row in select (e->>'member_id')::uuid as member_id, (e->>'bank_id')::uuid as bank_id, (e->>'hours')::numeric as hours,
                      coalesce(e->>'kind', 'earn') as kind, (e->>'request_id')::uuid as request_id
               from jsonb_array_elements(v_close.comp_posted) e loop
    v_sign := case when v_row.kind = 'earn' then -1 else 1 end;
    insert into public.leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, run_key, note)
    values (v_tenant, v_row.member_id, v_row.bank_id, 'reversal', v_sign * v_row.hours, v_today,
            case v_row.kind when 'earn' then 'comp-reversal:' || v_close.id
                            when 'payout' then 'comp-reversal-payout:' || v_row.request_id || ':' || v_close.id
                            else 'comp-reversal-expire:' || v_close.id end,
            case v_row.kind when 'earn' then 'Comp time reversed: pay period ' || v_close.period_start || ' reopened'
                            when 'payout' then 'Comp payout reversed: pay period ' || v_close.period_start || ' reopened'
                            else 'Comp expiry reversed: pay period ' || v_close.period_start || ' reopened' end);
    if v_row.kind = 'payout' then
      update public.comp_payout_requests set status = 'approved', paid_close_id = null
       where id = v_row.request_id and tenant_id = v_tenant and paid_close_id = v_close.id;
    end if;
  end loop;

  update public.pay_period_closes
     set status = 'reopened', reopened_by = auth.uid(), reopened_at = now(), reopen_reason = v_reason
   where id = v_close.id;
end $$;
revoke execute on function app.reopen_pay_period(uuid, text) from public, anon;
grant execute on function app.reopen_pay_period(uuid, text) to authenticated;

-- Pay eligibility facts -------------------------------------------------------------------------

-- What hourly add-ons and supplements check, for pay viewers (who may not hold credentials.view or
-- admin rights): each member's rank key, the keys of roles granted on p_on, and the credential type
-- keys valid on p_on. Returns nothing for callers without department-wide pay.view / pay.manage.
create or replace function app.pay_member_facts(p_members uuid[], p_on date)
returns table (member_id uuid, rank_key text, role_keys text[], credential_keys text[])
language sql stable security definer set search_path = '' as $$
  select m.id,
         r.key,
         coalesce((select array_agg(distinct ro.key order by ro.key)
                   from public.role_grants g join public.roles ro on ro.id = g.role_id and ro.tenant_id = g.tenant_id
                   where g.tenant_id = m.tenant_id and g.member_id = m.id
                     and g.valid @> (p_on::timestamp at time zone t.timezone)), '{}'),
         coalesce((select array_agg(distinct ct.key order by ct.key)
                   from public.member_credentials c join public.credential_types ct on ct.id = c.type_id and ct.tenant_id = c.tenant_id
                   where c.tenant_id = m.tenant_id and c.member_id = m.id and c.status = 'active'
                     and c.issued_on <= p_on and (c.expires_on is null or c.expires_on >= p_on)), '{}')
  from public.members m
  join public.tenants t on t.id = m.tenant_id
  left join public.ranks r on r.id = m.rank_id and r.tenant_id = m.tenant_id
  where m.tenant_id = app.tenant_id() and m.id = any(p_members) and app.can_view_pay()
$$;
revoke execute on function app.pay_member_facts(uuid[], date) from public, anon;
grant execute on function app.pay_member_facts(uuid[], date) to authenticated;
