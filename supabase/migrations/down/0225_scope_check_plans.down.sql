-- Down 0225: the four functions in SQL again, as 0152 and 0154 wrote them. The answers stay the same and get slower, and nothing is lost.
-- They read actors, so the lock waits for every transaction that has asked about a person. While it waits, whoever wants to read actors
-- waits behind it: set a lock_timeout first. A read that starts meanwhile may stop once with 42601, because it began with the newer
-- function: ask again.
lock table public.actors in access exclusive mode;
do $$begin
 if exists(select 1 from pg_auth_members m where m.roleid='scope_authorizer'::regrole and m.member=current_user::regrole and m.grantor=current_user::regrole) then
  raise exception using errcode='55000',message='SCOPE_CHECK_PLANS_ROLE_ALREADY_BORROWED';end if;
end $$;
do $$begin
 execute format('grant scope_authorizer to %I with set false,inherit true,admin false granted by %I',current_user,current_user);
end $$;
CREATE OR REPLACE FUNCTION scope_internal.current_actor_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT a.id
  FROM public.actors a
  -- Match Supabase auth.uid() claim precedence without cross-owner auth ACLs.
  WHERE a.auth_user_id = (SELECT coalesce(
    nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), ''),
    (nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb ->> 'sub')
  )::pg_catalog.uuid)
    AND a.disabled_at IS NULL
$function$;
CREATE OR REPLACE FUNCTION scope_internal.scope_visible(p_tenant_id uuid, p_venue_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(EXISTS (
    SELECT 1
    FROM public.tenants t
    JOIN public.actors actor
      ON actor.id = scope_internal.current_actor_id()
     AND actor.disabled_at IS NULL
    JOIN public.scope_grants g
      ON g.actor_id = actor.id
     AND g.tenant_id = t.id
     AND g.tenant_kind = t.kind
     AND g.revoked_at IS NULL
    LEFT JOIN public.personal_contexts pc
      ON pc.id = t.id AND t.kind = 'personal'
    WHERE t.id = p_tenant_id
      AND t.archived_at IS NULL
      AND (
        (
          t.kind = 'business'
          AND EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = t.id)
          AND (
            (p_venue_id IS NULL AND g.scope_kind IN ('business_all', 'venue'))
            OR (
              p_venue_id IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM public.venues v
                WHERE v.id = p_venue_id
                  AND v.business_id = t.id
                  AND v.archived_at IS NULL
              )
              AND (g.scope_kind = 'business_all' OR (g.scope_kind = 'venue' AND g.venue_id = p_venue_id))
            )
          )
        )
        OR (
          t.kind = 'personal'
          AND p_venue_id IS NULL
          AND g.scope_kind = 'personal'
          AND pc.owner_actor_id = actor.id
        )
      )
  ), false)
$function$;
CREATE OR REPLACE FUNCTION scope_internal.scope_capability(
  p_tenant_id uuid,
  p_venue_id uuid,
  p_capability text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(EXISTS (
    SELECT 1
    FROM public.tenants t
    JOIN public.businesses b ON b.id = t.id
    JOIN public.actors actor
      ON actor.id = scope_internal.current_actor_id()
     AND actor.disabled_at IS NULL
    JOIN public.scope_grants g
      ON g.actor_id = actor.id
     AND g.tenant_id = t.id
     AND g.tenant_kind = 'business'
     AND g.revoked_at IS NULL
    WHERE t.id = p_tenant_id
      AND t.kind = 'business'
      AND t.archived_at IS NULL
      AND p_capability IN ('catalog', 'catalog_cost')
      AND (
        (p_venue_id IS NULL AND g.scope_kind = 'business_all')
        OR (
          p_venue_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM public.venues v
            WHERE v.id = p_venue_id
              AND v.business_id = t.id
              AND v.archived_at IS NULL
          )
          AND (g.scope_kind = 'business_all' OR (g.scope_kind = 'venue' AND g.venue_id = p_venue_id))
        )
      )
      AND g.can_view_catalog
      AND (p_capability = 'catalog' OR g.view_cost)
  ), false)
$function$;
do $$begin
 execute format('revoke scope_authorizer from %I granted by %I restrict',current_user,current_user);
end $$;
create or replace function public.pilot_stock_scope_visible(p_tenant_id uuid,p_venue_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select case when exists(select 1 from public.personal_contexts pc where pc.id=p_tenant_id)
 then p_venue_id is null and scope_internal.scope_visible(p_tenant_id,null)
 else p_venue_id is not null and scope_internal.scope_capability(p_tenant_id,p_venue_id,'catalog') end $$;
notify pgrst,'reload schema';
