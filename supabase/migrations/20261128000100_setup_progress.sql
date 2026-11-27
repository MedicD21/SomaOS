-- Setup progress: where an administrator is in a guided setup wizard, so a wizard can stop and
-- resume. One open row per (department, wizard, subject, owner, permission); finishing marks it
-- completed and the next save starts a fresh row. Rows are never deleted (discard marks them).
--
-- * wizard_key  - the wizard's registry key (e.g. 'department-setup', 'add-member').
-- * permission  - the permission the wizard needs. Reading and writing a row needs it, so a
--                 draft is only visible to people who could run the wizard.
-- * subject_id  - optional: the record the wizard is about (a member, an asset). No FK, because
--                 wizards are about different tables; the wizard's own commit checks it.
-- * user_id     - null for a department-wide wizard (shared by every holder of the permission);
--                 the author's user id for a personal draft (only they see it).
-- * data        - the wizard's answers so far, keyed by step (jsonb object, at most 256 kB).
-- Writes go only through app.save_setup_progress, app.complete_setup_progress and
-- app.discard_setup_progress, which check the permission in SQL.

create table public.setup_progress (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  wizard_key text not null check (wizard_key ~ '^[a-z][a-z0-9_.-]{1,63}$'),
  permission text not null check (length(permission) between 3 and 80),
  subject_id uuid,
  user_id uuid references auth.users(id) on delete cascade,
  step_key text not null check (step_key ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  completed_steps text[] not null default '{}',
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  discarded_at timestamptz,
  unique (tenant_id, id),
  constraint setup_progress_one_end check (completed_at is null or discarded_at is null)
);

-- At most one open row per wizard, subject, owner and permission.
create unique index setup_progress_one_open on public.setup_progress
  (tenant_id, wizard_key, permission,
   coalesce(subject_id, '00000000-0000-0000-0000-000000000000'::uuid),
   coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where completed_at is null and discarded_at is null;
create index setup_progress_lookup on public.setup_progress (tenant_id, wizard_key, updated_at desc);

revoke insert, update, delete, truncate on public.setup_progress from authenticated, anon;
alter table public.setup_progress enable row level security;

create policy tenant_read on public.setup_progress for select to authenticated
  using (tenant_id = app.tenant_id()
         and app.has_permission(permission)
         and (user_id is null or user_id = auth.uid()));

create trigger audit after insert or update or delete on public.setup_progress
  for each row execute function app.audit_trigger();

-- Shared checks -----------------------------------------------------------------------------

create or replace function app.setup_require(p_wizard text, p_permission text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if app.tenant_id() is null then raise exception 'not allowed: no active department'; end if;
  if p_wizard is null or p_wizard !~ '^[a-z][a-z0-9_.-]{1,63}$' then raise exception 'invalid wizard key'; end if;
  if p_permission is null or not app.has_permission(p_permission) then
    raise exception 'not allowed: % required', coalesce(p_permission, 'a permission');
  end if;
end $$;
revoke execute on function app.setup_require(text, text) from public, anon, authenticated;

-- The caller's open row for this wizard, locked; null when there is none.
create or replace function app.setup_open_row(p_wizard text, p_permission text, p_subject uuid, p_personal boolean)
returns public.setup_progress
language plpgsql security definer set search_path = '' as $$
declare v public.setup_progress;
begin
  select * into v from public.setup_progress
  where tenant_id = app.tenant_id() and wizard_key = p_wizard and permission = p_permission
    and subject_id is not distinct from p_subject
    and user_id is not distinct from (case when p_personal then auth.uid() end)
    and completed_at is null and discarded_at is null
  for update;
  return v;
end $$;
revoke execute on function app.setup_open_row(text, text, uuid, boolean) from public, anon, authenticated;

-- Write functions ---------------------------------------------------------------------------

-- Saves the caller's answers and current step; returns the row id. Creates the open row when
-- there is none, otherwise updates it (so a wizard resumes where it stopped).
create or replace function app.save_setup_progress(
  p_wizard text, p_permission text, p_subject uuid, p_personal boolean,
  p_step text, p_completed_steps text[], p_data jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v public.setup_progress;
  v_data jsonb := coalesce(p_data, '{}'::jsonb);
  v_done text[] := coalesce(p_completed_steps, '{}');
begin
  perform app.setup_require(p_wizard, p_permission);
  if p_step is null or p_step !~ '^[a-z][a-z0-9_.-]{0,63}$' then raise exception 'invalid step key'; end if;
  if exists (select 1 from unnest(v_done) s where s !~ '^[a-z][a-z0-9_.-]{0,63}$') then raise exception 'invalid step key'; end if;
  if jsonb_typeof(v_data) <> 'object' then raise exception 'wizard data must be an object'; end if;
  if octet_length(v_data::text) > 262144 then raise exception 'wizard data is too large'; end if;

  v := app.setup_open_row(p_wizard, p_permission, p_subject, p_personal);
  if v.id is null then
    insert into public.setup_progress (tenant_id, wizard_key, permission, subject_id, user_id, step_key, completed_steps, data)
    values (app.tenant_id(), p_wizard, p_permission, p_subject, case when p_personal then auth.uid() end,
            p_step, v_done, v_data)
    returning id into v.id;
  else
    update public.setup_progress
    set step_key = p_step, completed_steps = v_done, data = v_data,
        updated_by = auth.uid(), updated_at = clock_timestamp()
    where id = v.id;
  end if;
  return v.id;
end $$;
revoke execute on function app.save_setup_progress(text, text, uuid, boolean, text, text[], jsonb) from public, anon;
grant execute on function app.save_setup_progress(text, text, uuid, boolean, text, text[], jsonb) to authenticated;

-- Marks the open row completed (creating an empty completed row when the wizard was finished
-- without saving progress, so the setup hub can still show it as done).
create or replace function app.complete_setup_progress(p_wizard text, p_permission text, p_subject uuid, p_personal boolean)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v public.setup_progress;
begin
  perform app.setup_require(p_wizard, p_permission);
  v := app.setup_open_row(p_wizard, p_permission, p_subject, p_personal);
  if v.id is null then
    insert into public.setup_progress (tenant_id, wizard_key, permission, subject_id, user_id, step_key, completed_at)
    values (app.tenant_id(), p_wizard, p_permission, p_subject, case when p_personal then auth.uid() end,
            'done', clock_timestamp())
    returning id into v.id;
  else
    update public.setup_progress
    set completed_at = clock_timestamp(), updated_by = auth.uid(), updated_at = clock_timestamp()
    where id = v.id;
  end if;
  return v.id;
end $$;
revoke execute on function app.complete_setup_progress(text, text, uuid, boolean) from public, anon;
grant execute on function app.complete_setup_progress(text, text, uuid, boolean) to authenticated;

-- Abandons the open row ("Start over"). The row is kept, marked discarded.
create or replace function app.discard_setup_progress(p_wizard text, p_permission text, p_subject uuid, p_personal boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare v public.setup_progress;
begin
  perform app.setup_require(p_wizard, p_permission);
  v := app.setup_open_row(p_wizard, p_permission, p_subject, p_personal);
  if v.id is not null then
    update public.setup_progress
    set discarded_at = clock_timestamp(), updated_by = auth.uid(), updated_at = clock_timestamp()
    where id = v.id;
  end if;
end $$;
revoke execute on function app.discard_setup_progress(text, text, uuid, boolean) from public, anon;
grant execute on function app.discard_setup_progress(text, text, uuid, boolean) to authenticated;
