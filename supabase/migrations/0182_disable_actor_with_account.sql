-- 0182: an account that is deleted or becomes anonymous turns its actor off.
-- The stock, count, POS, price, proposal and list writers, and every read, ask for an enabled actor. None of them
-- looks at auth.users, so a soft-deleted account could go on reading and recording until its access token ran out.
-- One rule closes all of them: when auth.users says the account is deleted or anonymous, the linked actor is disabled
-- in the same transaction. Reads gain no cost. A hard delete already unlinks the actor (0152, on delete set null).
--
-- The update is not caught: if it fails, the change to the account fails with it.
--
-- Restoring an account never turns its actor back on, because the actor may have been disabled for another reason.
-- No function or screen turns an actor on; an owner cannot. A database administrator does it, after checking that the
-- account is live and is not anonymous:
--   update public.actors set disabled_at=null where auth_user_id='<account id>';
-- The person's grants are not revoked here, so check them first. If the account is still deleted or anonymous, the next
-- change to it turns the actor off again.
--
-- Locks. The account row comes first, then its actor row: the order a hard delete already uses. Writers that hold the
-- actor FOR SHARE finish first and the deletion waits for them; a writer that starts afterwards is refused.
-- Those writers may then add a row that references auth.users, which asks for KEY SHARE on the account. That does not
-- conflict with a soft delete unless it also changes auth.users.phone, which is unique: then the two can deadlock,
-- PostgreSQL stops one of them and nothing is half done. Send that one again.
do $$begin
 if to_regclass('public.actors') is null or to_regnamespace('setup_internal') is null then
  raise exception using errcode='55000',message='ACCOUNT_ACTOR_REQUIRES_0175';end if;
end $$;

create function setup_internal.disable_actor_with_account() returns trigger
language plpgsql volatile security definer set search_path='' as $$
begin
 update public.actors a set disabled_at=now() where a.auth_user_id=new.id and a.disabled_at is null;
 return null;
end $$;
revoke all on function setup_internal.disable_actor_with_account() from public,anon,authenticated,service_role;

-- Not limited to named columns: a BEFORE trigger may set them too. The condition is false for an ordinary sign-in.
create trigger on_auth_account_unusable after update on auth.users
 for each row when (new.deleted_at is not null or new.is_anonymous is true)
 execute function setup_internal.disable_actor_with_account();

-- Accounts that were already deleted or anonymous. The trigger is in place and its table lock is held until commit, so
-- no account can change between the two statements.
update public.actors a set disabled_at=now() from auth.users u
where u.id=a.auth_user_id and a.disabled_at is null and (u.deleted_at is not null or u.is_anonymous is true);

-- The restaurant screens that came before venues (wines, bins, scans, wine lists, pours, stock adjustments) never look
-- at actors: they ask these four functions about public.memberships, and every sign-up gets a membership. The four now
-- ask the account as well. Names, arguments, owner and grants are unchanged. Here a restored account has its access back
-- at once, because nothing was switched off. The cost is one primary-key lookup in each call.
CREATE OR REPLACE FUNCTION public.is_member(r_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.memberships
    where user_id = auth.uid()
    and exists (select 1 from auth.users u where u.id = auth.uid() and u.deleted_at is null and u.is_anonymous is not true) and restaurant_id = r_id
  );
$function$
;
CREATE OR REPLACE FUNCTION public.is_member_with_role(r_id uuid, required membership_role)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.memberships
    where user_id = auth.uid()
    and exists (select 1 from auth.users u where u.id = auth.uid() and u.deleted_at is null and u.is_anonymous is not true)
      and restaurant_id = r_id
      and (
        role = required
        or (required = 'manager' and role = 'owner')
        or (required = 'staff'   and role in ('owner', 'manager'))
      )
  );
$function$
;
CREATE OR REPLACE FUNCTION public.member_restaurant_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select restaurant_id from public.memberships where user_id = auth.uid()
    and exists (select 1 from auth.users u where u.id = auth.uid() and u.deleted_at is null and u.is_anonymous is not true);
$function$
;
CREATE OR REPLACE FUNCTION public.member_restaurant_ids_with_role(required membership_role)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select restaurant_id from public.memberships
  where user_id = auth.uid()
    and exists (select 1 from auth.users u where u.id = auth.uid() and u.deleted_at is null and u.is_anonymous is not true)
    and (
      role = required
      or (required = 'manager' and role = 'owner')
      or (required = 'staff' and role in ('owner', 'manager'))
    );
$function$
;
