-- Leave engine: use-count limits per leave type, and age-based expiry held for a leave manager's decision.
-- Accrual-policy additions (anniversary grants, front-load date, paid-status basis, age expiry) live in the
-- versioned policy document (config_versions kind 'leave.accrual'); nothing here is department-specific.

-- 1. Use-count limits ---------------------------------------------------------------------------------
-- "At most N uses per calendar year / 12 months, each at least H hours." A use is a pending or approved
-- request of that type; denied and cancelled requests do not count. Blank = no limit.
alter table public.leave_types
  add column use_limit_count int constraint leave_types_use_limit_count_check check (use_limit_count between 1 and 365),
  add column use_limit_period text constraint leave_types_use_limit_period_check
    check (use_limit_period in ('calendar_year', 'rolling_12_months')),
  add column min_hours_per_use numeric(6,2) constraint leave_types_min_hours_per_use_check check (min_hours_per_use > 0 and min_hours_per_use <= 168),
  add constraint leave_types_use_limit_pair_check check ((use_limit_count is null) = (use_limit_period is null));

-- The window a use starting on p_on is counted in (mirrors usePeriodRange in @soma/schedule-engine).
create or replace function app.leave_use_window(p_period text, p_on date)
returns daterange language sql immutable set search_path = '' as $$
  select case p_period
    when 'calendar_year' then daterange(date_trunc('year', p_on)::date, (date_trunc('year', p_on) + interval '1 year')::date)
    else daterange(((p_on + 1) - interval '12 months')::date, p_on + 1)
  end
$$;
grant execute on function app.leave_use_window(text, date) to authenticated, service_role;

-- Same as 20261127000001 (audience), plus the type's minimum length and use-count limit, checked after the
-- hours are known and before the balance. Wording matches checkUseLimit in @soma/schedule-engine.
create or replace function app.request_leave(p_type uuid, p_start date, p_end date, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_member uuid := app.my_member_id();
  v_type public.leave_types;
  v_hours numeric;
  v_today date;
  v_balance numeric := 0;
  v_pending numeric := 0;
  v_uses int;
  v_window daterange;
  v_id uuid;
begin
  if v_member is null then raise exception 'not a member of this department'; end if;
  if not app.has_permission('leave.request') then raise exception 'not allowed: leave.request required'; end if;
  if p_end < p_start then raise exception 'the end date is before the start date'; end if;

  select * into v_type from public.leave_types
  where id = p_type and tenant_id = app.tenant_id() and archived_at is null
    and (audience = 'member' or app.can_use_officer_leave());
  if v_type.id is null then raise exception 'unknown leave type'; end if;

  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = app.tenant_id();
  if v_type.lead_time_days > 0 and p_start < v_today + v_type.lead_time_days then
    raise exception 'lead time: % must be requested at least % days ahead', v_type.label, v_type.lead_time_days;
  end if;

  select coalesce(sum(s.hours), 0) into v_hours from app.leave_shifts(v_member, p_start, p_end) s;
  if v_hours <= 0 then raise exception 'No scheduled shifts in that range'; end if;

  if v_type.min_hours_per_use is not null and v_hours < v_type.min_hours_per_use then
    raise exception 'Minimum use: % must be at least % h each time (this request is % h).',
      v_type.label, trim_scale(v_type.min_hours_per_use), trim_scale(v_hours);
  end if;

  if v_type.use_limit_count is not null then
    v_window := app.leave_use_window(v_type.use_limit_period, p_start);
    -- Serialise concurrent requests by the same member for the same type.
    perform pg_advisory_xact_lock(hashtextextended(v_member::text || ':' || v_type.id::text, 0));
    select count(*) into v_uses from public.leave_requests r
    where r.member_id = v_member and r.leave_type_id = v_type.id and r.status in ('pending', 'approved')
      and r.start_date <@ v_window;
    if v_uses >= v_type.use_limit_count then
      raise exception 'Use limit: % can be used at most % % per % (% already requested or approved in %).',
        v_type.label, v_type.use_limit_count, case when v_type.use_limit_count = 1 then 'time' else 'times' end,
        case v_type.use_limit_period when 'calendar_year' then 'calendar year' else '12 months' end,
        v_uses,
        case v_type.use_limit_period when 'calendar_year' then extract(year from p_start)::text
             else 'the 12 months to ' || p_start::text end;
    end if;
  end if;

  if v_type.bank_id is not null
     and not coalesce((app.leave_policy(v_type.bank_id) ->> 'negativeAllowed')::boolean, false) then
    select coalesce(sum(hours), 0) into v_balance from public.leave_ledger
    where member_id = v_member and bank_id = v_type.bank_id;
    select coalesce(sum(r.hours), 0) into v_pending
    from public.leave_requests r join public.leave_types lt on lt.id = r.leave_type_id
    where r.member_id = v_member and r.status = 'pending' and lt.bank_id = v_type.bank_id;
    if v_hours > v_balance - v_pending then
      raise exception 'insufficient balance: % h available, % h needed', trim_scale(round(v_balance - v_pending, 2)), trim_scale(v_hours);
    end if;
  end if;

  insert into public.leave_requests (tenant_id, member_id, leave_type_id, start_date, end_date, hours, reason)
  values (app.tenant_id(), v_member, p_type, p_start, p_end, v_hours, nullif(trim(p_reason), ''))
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.request_leave(uuid, date, date, text) from public, anon;
grant execute on function app.request_leave(uuid, date, date, text) to authenticated;

-- 2. Age expiry held for approval -----------------------------------------------------------------------
-- When an accrual policy sets carryover.maxAgeYears with ageExpiryNeedsApproval, the accrual worker does not
-- expire aged hours itself: it records a review here (one per member, bank and due date). A department-wide
-- leave manager then expires them (an 'expire' ledger row) or keeps them (with a reason). Rows are never
-- deleted; the decision is recorded on the row.
create table public.leave_expiry_reviews (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null,
  bank_id uuid not null,
  due_date date not null,
  hours numeric(8,2) not null check (hours > 0),
  policy_version int,
  explain jsonb not null default '[]',
  status text not null default 'pending' check (status in ('pending', 'expired', 'kept')),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, member_id, bank_id, due_date),
  foreign key (tenant_id, member_id) references public.members(tenant_id, id) on delete cascade,
  foreign key (tenant_id, bank_id) references public.leave_banks(tenant_id, id),
  constraint leave_expiry_reviews_decided_check check ((status = 'pending') = (decided_at is null))
);
create index leave_expiry_reviews_pending_idx on public.leave_expiry_reviews (tenant_id, status, due_date);

alter table public.leave_expiry_reviews enable row level security;
create policy own_or_all_read on public.leave_expiry_reviews for select to authenticated
  using (tenant_id = app.tenant_id() and (member_id = app.my_member_id() or app.can_view_all_leave()));
revoke insert, update, delete, truncate on public.leave_expiry_reviews from authenticated, anon;
revoke delete, truncate on public.leave_expiry_reviews from service_role;
create trigger audit after insert or update or delete on public.leave_expiry_reviews
  for each row execute function app.audit_trigger();

-- Expire (p_expire = true) or keep the held hours. Keeping needs a reason of at least 5 characters.
-- Expiring removes at most the member's current balance in that bank (hours used since the hold are gone already).
create or replace function app.decide_leave_expiry(p_review uuid, p_expire boolean, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_review public.leave_expiry_reviews;
  v_balance numeric;
  v_hours numeric;
  v_today date;
begin
  if not app.has_permission_dept('leave.manage') then raise exception 'not allowed: leave.manage required'; end if;
  if p_expire is null then raise exception 'choose expire or keep'; end if;
  select * into v_review from public.leave_expiry_reviews
  where id = p_review and tenant_id = app.tenant_id() for update;
  if v_review.id is null then raise exception 'unknown expiry review'; end if;
  if v_review.status <> 'pending' then raise exception 'already decided'; end if;
  if not p_expire and length(coalesce(v_note, '')) < 5 then
    raise exception 'give a reason for keeping the hours (at least 5 characters)';
  end if;
  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = app.tenant_id();

  if p_expire then
    select coalesce(sum(hours), 0) into v_balance from public.leave_ledger
    where member_id = v_review.member_id and bank_id = v_review.bank_id;
    v_hours := least(v_review.hours, greatest(v_balance, 0));
    if v_hours > 0 then
      insert into public.leave_ledger (tenant_id, member_id, bank_id, kind, hours, effective_date, run_key, policy_version, note, explain)
      values (v_review.tenant_id, v_review.member_id, v_review.bank_id, 'expire', -v_hours, v_today,
              'age-review:' || v_review.id::text, v_review.policy_version,
              coalesce('Age limit reached ' || v_review.due_date::text || ': ' || v_note, 'Age limit reached ' || v_review.due_date::text),
              v_review.explain);
    end if;
  end if;

  update public.leave_expiry_reviews
  set status = case when p_expire then 'expired' else 'kept' end,
      decided_by = auth.uid(), decided_at = now(), decision_note = v_note
  where id = v_review.id;
end $$;
revoke execute on function app.decide_leave_expiry(uuid, boolean, text) from public, anon;
grant execute on function app.decide_leave_expiry(uuid, boolean, text) to authenticated;
