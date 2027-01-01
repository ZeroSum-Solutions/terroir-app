-- 0225: the four functions that answer "may this person see this?" keep their plan. Additive. Requires 0224. No rule, table or grant changes.
--
-- Row security asks pilot_stock_scope_visible (0154), scope_visible, scope_capability and current_actor_id (0152) once for each row. They
-- were written in SQL. Postgres parses and plans such a function anew at every call from another function: about 3 milliseconds for a
-- bottle, so a collection of 2,000 bottles took 4 to 7 seconds. PL/pgSQL keeps the plan of a query for the connection, and the same
-- collection takes about 0.2 seconds. The questions are the old ones, word for word, inside "return (...)".
--
-- What is kept is the plan and not the answer. Each call reads the grants as the statement that asks sees them, as before. The three
-- functions with arguments say force_generic_plan, one plan for all arguments: pilot_stock_summary (0174) asks for a new plan at each
-- call, and they would inherit that.
--
-- One answer differs, towards "no". A signed-in id that is no uuid stopped every question with 22P02. It still stops each one that has to
-- know the person. One that is "no" for everybody, such as a tenant that doesn't exist, can now be answered with that "no".
--
-- "return (...)" would refuse a second row, where SQL took the first. There is none: actors.auth_user_id is unique, and the others give
-- one row by themselves.
--
-- scope_authorizer owns three of them, in a schema of its own. So the migration borrows that role as 0164 did, and gives it back. A replaced
-- function keeps its owner and its grants. No table is locked, and a read that runs goes on: the old and the new functions agree.
do $$begin
 if to_regprocedure('public.public_wine_entry(text,text)') is null
 or (select count(*) from pg_proc p join pg_language l on l.oid=p.prolang where l.lanname='sql' and p.oid in (to_regprocedure('public.pilot_stock_scope_visible(uuid,uuid)'),
  to_regprocedure('scope_internal.current_actor_id()'),to_regprocedure('scope_internal.scope_visible(uuid,uuid)'),to_regprocedure('scope_internal.scope_capability(uuid,uuid,text)')))<>4 then
  raise exception using errcode='55000',message='SCOPE_CHECK_PLANS_REQUIRES_0224';end if;
end $$;
do $$begin
 if exists(select 1 from pg_auth_members m where m.roleid='scope_authorizer'::regrole and m.member=current_user::regrole and m.grantor=current_user::regrole) then
  raise exception using errcode='55000',message='SCOPE_CHECK_PLANS_ROLE_ALREADY_BORROWED';end if;
end $$;
do $$begin
 execute format('grant scope_authorizer to %I with set false,inherit true,admin false granted by %I',current_user,current_user);
end $$;
create or replace function scope_internal.current_actor_id() returns uuid language plpgsql stable security definer set search_path='' as $$ begin return (
  SELECT a.id
  FROM public.actors a
  -- Match Supabase auth.uid() claim precedence without cross-owner auth ACLs.
  WHERE a.auth_user_id = (SELECT coalesce(
    nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), ''),
    (nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb ->> 'sub')
  )::pg_catalog.uuid)
    AND a.disabled_at IS NULL
);end $$;
create or replace function scope_internal.scope_visible(p_tenant_id uuid,p_venue_id uuid) returns boolean language plpgsql stable security definer set search_path='' set plan_cache_mode='force_generic_plan' as $$ begin return (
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
);end $$;
create or replace function scope_internal.scope_capability(p_tenant_id uuid,p_venue_id uuid,p_capability text) returns boolean language plpgsql stable security definer set search_path='' set plan_cache_mode='force_generic_plan' as $$ begin return (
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
);end $$;
do $$begin
 execute format('revoke scope_authorizer from %I granted by %I restrict',current_user,current_user);
end $$;
create or replace function public.pilot_stock_scope_visible(p_tenant_id uuid,p_venue_id uuid) returns boolean language plpgsql stable security definer set search_path='' set plan_cache_mode='force_generic_plan' as $$ begin return (
 select case when exists(select 1 from public.personal_contexts pc where pc.id=p_tenant_id)
 then p_venue_id is null and scope_internal.scope_visible(p_tenant_id,null)
 else p_venue_id is not null and scope_internal.scope_capability(p_tenant_id,p_venue_id,'catalog') end
);end $$;
notify pgrst,'reload schema';
