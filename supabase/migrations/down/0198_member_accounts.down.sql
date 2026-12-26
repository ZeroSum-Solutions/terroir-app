-- Down 0198: sign-up and the first step of an owner's command as 0053 and 0175 left them. It stops while an account is
-- announced: without the mark it would count as a restaurant account.
-- Live work takes these locks in both orders: an accepted invite writes its membership and then reads the mark, a sign-up and
-- an owner's command read the mark first. So only the first lock waits. When another is not free at once, the file stops
-- with 55P03 before it changes anything, and is run again. The two triggers go with the schema that holds their function:
-- for a "drop trigger" Supabase also locks its own tables of sign-in and photos, and waits for each of them.
lock table public.scope_grants in access exclusive mode;
lock table public.memberships,member_internal.accounts in access exclusive mode nowait;
do $$begin
 if exists(select 1 from member_internal.accounts) then raise exception using errcode='55000',message='MEMBER_ACCOUNTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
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
create or replace function setup_internal.serialize_caller() returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 if auth.uid() is null then raise exception using errcode='42501',message='SETUP_AUTH_REQUIRED';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pilot_setup:'||auth.uid()::text,175));
end $$;
drop function public.open_member_signup(uuid);
drop schema member_internal cascade;
notify pgrst,'reload schema';
