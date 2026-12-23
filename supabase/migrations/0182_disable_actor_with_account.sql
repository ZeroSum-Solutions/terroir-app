-- 0182: an account that is deleted or becomes anonymous turns its actor off.
-- The stock, count, POS, price, proposal and list writers, and every read, ask for an enabled actor. None of them
-- looks at auth.users, so a soft-deleted account could go on reading and recording until its access token ran out.
-- Two triggers close all of them. When auth.users says the account is deleted or anonymous, the linked actor is disabled
-- in the same transaction. And an actor that is created, linked to an account or turned on while that account is deleted,
-- anonymous or missing is stored disabled. A hard delete already unlinks the actor (0152, on delete set null).
--
-- The first update is not caught: if it fails, the change to the account fails with it. The second trigger does not
-- raise: the setup and team functions (0175) already answer SETUP_ACTOR_DISABLED and TEAM_ACCOUNT_UNAVAILABLE for a
-- disabled actor. A missing account still fails on the foreign key.
--
-- Restoring an account never turns its actor back on, because the actor may have been disabled for another reason.
-- No function or screen turns an actor on; an owner cannot. A database administrator does it, after checking the
-- person's grants, which are not revoked here. Lock the account first, then the actor:
--   begin;
--   select deleted_at,is_anonymous from auth.users where id='<account id>' for share;
--   update public.actors set disabled_at=null where auth_user_id='<account id>' returning disabled_at;
--   commit;
-- While the account is deleted or anonymous the actor stays off: the update still reports one row, but the time it
-- returns is not null. Restore the account first, then run it again.
--
-- Locks. The account row comes first, then its actor row: the order a hard delete already uses. Creating an actor takes
-- SHARE on the account (KEY SHARE would let a soft delete through), so a deletion and a creation wait for each other:
-- the second one sees what the first one did. Writers that hold the actor FOR SHARE finish first and the deletion waits
-- for them; a writer that starts afterwards is refused.
-- Known limits: these can deadlock. PostgreSQL then stops one of them with 40P01, which undoes all of that one, and
-- nothing sends it again by itself.
--  * pilot_setup_add_wines, pilot_list_remove, pilot_list_put_back and pilot_list_replace hold the actor and then write
--    a catalogue approval's approved_by or withdrawn_by, which asks for KEY SHARE on the account. A deletion conflicts
--    with that when it locked the account FOR UPDATE, or changes a column with a full unique index: auth.users.phone on
--    the local stack. Which statements Auth sends was not checked.
--  * An administrator turns an actor on or links it to another account without locking the account first, during a hard
--    delete of that account.
--  * One transaction deletes several accounts, among them an owner and the person that owner is giving access to.
--
-- The file must run in one transaction, as pnpm db:migrate runs it. Creating the two triggers locks auth.users and
-- public.actors against writes until commit, so nothing changes between the triggers and the one-time update after them.
-- Sign-ins and sign-ups wait for that long, so the membership functions, which need neither lock, come first. The
-- policies come last: a sign-up writes auth.users and then public.memberships, and this file locks them in that order.
do $$begin
 if to_regclass('public.actors') is null or to_regnamespace('setup_internal') is null then
  raise exception using errcode='55000',message='ACCOUNT_ACTOR_REQUIRES_0175';end if;
end $$;

-- The restaurant screens that came before venues (wines, bins, scans, wine lists, pours, stock adjustments) never look
-- at actors: they ask these four functions about public.memberships, and every sign-up gets a membership. The four now
-- ask the account as well. Names, arguments, owner and grants are unchanged. Here a restored account has its access back
-- at once, because nothing was switched off.
-- Cost: one more primary-key lookup in each call. A policy that passes a column, such as is_member(restaurant_id), makes
-- that call for each row it checks; the two that return a set usually run once in a query. No plan was measured. Reads
-- that ask for an actor gain no cost.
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
CREATE OR REPLACE FUNCTION public.is_member_with_role(r_id uuid, required public.membership_role)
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
CREATE OR REPLACE FUNCTION public.member_restaurant_ids_with_role(required public.membership_role)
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

-- The other direction. FOR SHARE waits for a deletion under way and then reads the account as that deletion left it.
-- An unlinked or disabled actor is not looked at, so a hard delete and the update above do not come here.
create function setup_internal.keep_actor_off_without_account() returns trigger
language plpgsql volatile security definer set search_path='' as $$
declare usable boolean;
begin
 -- Writing an actor that is already on for the same account changes nothing here, so it takes no lock on the account.
 if tg_op='UPDATE' and old.disabled_at is null and old.auth_user_id=new.auth_user_id then return new;end if;
 select u.deleted_at is null and u.is_anonymous is not true into usable from auth.users u where u.id=new.auth_user_id for share;
 if usable is not true then new.disabled_at:=now();end if;
 return new;
end $$;
revoke all on function setup_internal.keep_actor_off_without_account() from public,anon,authenticated,service_role;

create trigger actors_account_usable_trg before insert or update of auth_user_id,disabled_at on public.actors
 for each row when (new.auth_user_id is not null and new.disabled_at is null)
 execute function setup_internal.keep_actor_off_without_account();

-- Accounts that were already deleted or anonymous. An actor that was already off keeps its own time.
update public.actors a set disabled_at=now() from auth.users u
where u.id=a.auth_user_id and a.disabled_at is null and (u.deleted_at is not null or u.is_anonymous is true);

-- Three policies let the caller in by user id alone, without asking those functions. Now they ask them.
-- A person still reads every membership of their own; a deleted or anonymous one reads none. src/lib/api takes the
-- active restaurant from this read.
alter policy "users can read memberships in their restaurants" on public.memberships
 using (restaurant_id in (select public.member_restaurant_ids()));
-- Tasting notes: an author changes or deletes their own note while they are a member of that restaurant. This also stops
-- an author who has left it; an owner can still delete the note.
alter policy "authors update own wine_notes" on public.wine_notes
 using (author_user_id = auth.uid() and restaurant_id in (select public.member_restaurant_ids()))
 with check (
  author_user_id = auth.uid() and restaurant_id in (select public.member_restaurant_ids())
  and exists (select 1 from public.wines w where w.id = wine_notes.wine_id and w.restaurant_id = wine_notes.restaurant_id)
 );
alter policy "authors and owners delete wine_notes" on public.wine_notes
 using (
  (author_user_id = auth.uid() and restaurant_id in (select public.member_restaurant_ids()))
  or restaurant_id in (select public.member_restaurant_ids_with_role('owner'))
 );
-- Not here: the catalogue insert policies (0097, 0099) still ask only for a signed-in session.
