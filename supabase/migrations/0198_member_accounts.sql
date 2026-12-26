-- 0198: member accounts. A person can sign up for Terroir without a restaurant. The contract is
-- src/domains/pilot/people/port.ts; joining, with a profile, age and consent, comes with 0199.
-- Additive. Requires 0053 (sign-up trigger), 0152 (scope) and 0175 (setup_internal).
--
-- The member mark. Auth's admin call inserts the account first and writes app_metadata in a later statement of the
-- same transaction, so the sign-up trigger cannot read a mark there. So the server announces the account first:
--   1. open_member_signup(<uuid it chose>) stores the id here. Its own call, committed before step 2.
--   2. The server creates the account with that id. The trigger finds the id and makes no restaurant.
-- member_internal.accounts is the mark the database trusts. app_metadata carries a copy for the app: a soft delete
-- empties that copy, and nothing here reads it. An id whose account is already committed is refused, so a restaurant
-- account can't become a member account. An account that is not announced behaves exactly as before.
--
-- Nobody has proved the email of a marked account, so no restaurant can be given to it:
--   * Every restaurant owner's command (0175, 0179) starts with setup_internal.serialize_caller. It now answers a marked
--     account SETUP_DENIED there, before it can take the grant gate, one lock that all restaurants share.
--   * Triggers on scope_grants and on the older memberships table refuse the row, whoever writes it, with
--     TEAM_ACCOUNT_UNAVAILABLE. Whoever moves an existing actor to a marked account by hand must check its grants first.
--
-- Refusals (SQLSTATE, message):
--   22023 PEOPLE_REQUEST_INVALID    no id
--   23505 MEMBER_ACCOUNT_EXISTS     an account is announced after it was made
--   42501 SETUP_DENIED              22023 TEAM_ACCOUNT_UNAVAILABLE      both as in 0175
do $$begin
 if to_regprocedure('setup_internal.serialize_caller()') is null or to_regclass('public.scope_grants') is null then
  raise exception using errcode='55000',message='MEMBER_ACCOUNTS_REQUIRES_0175';end if;
end $$;

create schema member_internal;
revoke all on schema member_internal from public,anon,authenticated,service_role;

-- No foreign key: the row is written before the account exists.
create table member_internal.accounts (
 account_id uuid primary key,
 opened_at timestamptz not null default clock_timestamp()
);
alter table member_internal.accounts enable row level security;

create function member_internal.is_member_account(p_account_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from member_internal.accounts a where a.account_id=p_account_id) $$;

-- Announces one account. Calling it again before the account exists changes nothing.
create function public.open_member_signup(p_account_id uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 if p_account_id is null then raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 if exists(select 1 from auth.users u where u.id=p_account_id) then
  raise exception using errcode='23505',message='MEMBER_ACCOUNT_EXISTS';end if;
 insert into member_internal.accounts(account_id) values(p_account_id) on conflict (account_id) do nothing;
end $$;

-- 0053's body with one step in front.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  new_restaurant_id uuid;
  restaurant_name   text;
begin
  -- 0198: an announced member account gets no restaurant.
  if member_internal.is_member_account(new.id) then
    return new;
  end if;

  restaurant_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'restaurant_name'), ''),
    'My Restaurant'
  );

  insert into public.restaurants (name)
  values (restaurant_name)
  returning id into new_restaurant_id;

  insert into public.memberships (user_id, restaurant_id, role)
  values (new.id, new_restaurant_id, 'owner');

  perform public.seed_reason_codes(new_restaurant_id);

  return new;
end;
$$;

-- 0175's body with one step in front.
create or replace function setup_internal.serialize_caller() returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 if member_internal.is_member_account(auth.uid()) then raise exception using errcode='42501',message='SETUP_DENIED';end if;
 if auth.uid() is null then raise exception using errcode='42501',message='SETUP_AUTH_REQUIRED';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pilot_setup:'||auth.uid()::text,175));
end $$;

-- No business grant and no older membership for a marked account, whoever writes it.
create function member_internal.refuse_member_account() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if member_internal.is_member_account(case tg_table_name when 'memberships' then (to_jsonb(new)->>'user_id')::uuid
  else (select a.auth_user_id from public.actors a where a.id=(to_jsonb(new)->>'actor_id')::uuid) end) then
  raise exception using errcode='22023',message='TEAM_ACCOUNT_UNAVAILABLE';end if;
 return new;
end $$;
create trigger scope_grants_member_account_trg before insert on public.scope_grants
 for each row when (new.tenant_kind='business') execute function member_internal.refuse_member_account();
create trigger memberships_member_account_trg before insert or update of user_id on public.memberships
 for each row execute function member_internal.refuse_member_account();

-- Announcing an account is for the server alone. No API role reads the table or runs a private helper.
revoke all on all tables in schema member_internal from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.open_member_signup(uuid) from public,anon,authenticated,service_role;
grant execute on function public.open_member_signup(uuid) to service_role;
notify pgrst,'reload schema';
