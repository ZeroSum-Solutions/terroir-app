-- Down 0182: removes the two triggers only. Actors it disabled stay disabled: nothing records which rule disabled an actor, and
-- turning one on would give access back to a deleted account.
-- postgres does not own auth.users. Supabase lets it drop a trigger there (supautils.drop_trigger_grants).
drop trigger actors_account_usable_trg on public.actors;
drop function setup_internal.keep_actor_off_without_account();
drop trigger on_auth_account_unusable on auth.users;
drop function setup_internal.disable_actor_with_account();
-- The four membership functions go back to their earlier text, so a deleted account can use them again until its token ends.
CREATE OR REPLACE FUNCTION public.is_member(r_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.memberships
    where user_id = auth.uid() and restaurant_id = r_id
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
  select restaurant_id from public.memberships where user_id = auth.uid();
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
    and (
      role = required
      or (required = 'manager' and role = 'owner')
      or (required = 'staff' and role in ('owner', 'manager'))
    );
$function$
;
