-- Down 0182: removes the rule and the policy changes. Actors it disabled stay disabled: nothing records which rule disabled an actor, and
-- turning one on would give access back to a deleted account.
-- The trigger on auth.users goes with its function. DROP TRIGGER asks for the owner of the table, and postgres does not
-- own auth.users: the local stack allows it through a Supabase setting (supautils.drop_trigger_grants), which another
-- stack may not have. DROP FUNCTION ... CASCADE asks only for the owner of the function, which is postgres.
-- Nothing else depends on that function.
drop function setup_internal.disable_actor_with_account() cascade;
drop trigger actors_account_usable_trg on public.actors;
drop function setup_internal.keep_actor_off_without_account();
-- The three policies go back to their earlier text (0084, 0148).
alter policy "users can read memberships in their restaurants" on public.memberships
 using (user_id = auth.uid() or restaurant_id in (select public.member_restaurant_ids()));
alter policy "authors update own wine_notes" on public.wine_notes
 using (author_user_id = auth.uid())
 with check (
  author_user_id = auth.uid()
  and exists (select 1 from public.wines w where w.id = wine_notes.wine_id and w.restaurant_id = wine_notes.restaurant_id)
 );
alter policy "authors and owners delete wine_notes" on public.wine_notes
 using (author_user_id = auth.uid() or restaurant_id in (select public.member_restaurant_ids_with_role('owner')));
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
