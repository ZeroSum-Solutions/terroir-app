-- 0152_scope_foundation.sql
--
-- Canonical tenant, actor and scope authority for the fresh candidate database.
-- This migration is intentionally fail-closed when the 0151 pilot organization
-- substrate contains rows: no name-based or retained-state mapping is authorized.

DO $precondition$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'scope_internal') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'scope_internal_schema_already_exists';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'scope_authorizer') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'scope_authorizer_role_already_exists';
  END IF;
  IF pg_catalog.to_regrole('anon') IS NULL
     OR pg_catalog.to_regrole('authenticated') IS NULL
     OR pg_catalog.to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'required_supabase_roles_missing';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pilot_groups)
     OR EXISTS (SELECT 1 FROM public.pilot_businesses)
     OR EXISTS (SELECT 1 FROM public.pilot_venues)
     OR EXISTS (SELECT 1 FROM public.pilot_actor_grants)
     OR EXISTS (SELECT 1 FROM public.pilot_catalog_approvals)
     OR EXISTS (SELECT 1 FROM public.pilot_approval_costs) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'fresh_scope_foundation_requires_empty_pilot_scope';
  END IF;
END
$precondition$;

CREATE ROLE scope_authorizer
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN NOREPLICATION BYPASSRLS;
-- Supautils affected builds crash on special CURRENT_USER grantee nodes.
-- Resolve the same role to a quoted identifier; preserve the explicit grantor.
DO $membership$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'migration_executor_role_missing';
  END IF;
  EXECUTE pg_catalog.format(
    'GRANT scope_authorizer TO %I WITH SET TRUE, INHERIT TRUE, ADMIN FALSE GRANTED BY %I',
    current_user, current_user
  );
END
$membership$;
CREATE SCHEMA scope_internal AUTHORIZATION scope_authorizer;

-- Preserve only the CREATE ACL entries this migration changes so the paired
-- down can restore the exact post-0151 state rather than broadly granting.
CREATE TABLE scope_internal.pre_0152_public_create_acl (
  role_name text PRIMARY KEY,
  is_grantable boolean NOT NULL
);
ALTER TABLE scope_internal.pre_0152_public_create_acl OWNER TO postgres;
REVOKE ALL ON scope_internal.pre_0152_public_create_acl FROM PUBLIC, anon, authenticated, service_role, scope_authorizer;

INSERT INTO scope_internal.pre_0152_public_create_acl (role_name, is_grantable)
SELECT candidate.role_name, pg_catalog.bool_or(acl.is_grantable)
FROM (VALUES
  ('PUBLIC'::text, 0::oid),
  ('anon'::text, pg_catalog.to_regrole('anon')::oid),
  ('authenticated'::text, pg_catalog.to_regrole('authenticated')::oid),
  ('service_role'::text, pg_catalog.to_regrole('service_role')::oid)
) AS candidate(role_name, role_oid)
JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
CROSS JOIN LATERAL pg_catalog.aclexplode(
  COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))
) acl
WHERE acl.grantee = candidate.role_oid
  AND acl.privilege_type = 'CREATE'
GROUP BY candidate.role_name;

REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.actors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);

CREATE TABLE public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('business', 'personal')),
  name text NOT NULL CHECK (
    name = btrim(name) AND char_length(name) BETWEEN 1 AND 200
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (id, kind)
);

CREATE TABLE public.operating_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (
    name = btrim(name) AND char_length(name) BETWEEN 1 AND 200
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

CREATE TABLE public.businesses (
  id uuid PRIMARY KEY,
  tenant_kind text NOT NULL DEFAULT 'business' CHECK (tenant_kind = 'business'),
  group_id uuid NOT NULL REFERENCES public.operating_groups(id) ON DELETE RESTRICT,
  CONSTRAINT businesses_tenant_fk
    FOREIGN KEY (id, tenant_kind)
    REFERENCES public.tenants(id, kind)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  UNIQUE (id, group_id)
);
CREATE INDEX businesses_group_idx ON public.businesses (group_id);

CREATE TABLE public.personal_contexts (
  id uuid PRIMARY KEY,
  tenant_kind text NOT NULL DEFAULT 'personal' CHECK (tenant_kind = 'personal'),
  owner_actor_id uuid NOT NULL REFERENCES public.actors(id) ON DELETE RESTRICT,
  CONSTRAINT personal_contexts_tenant_fk
    FOREIGN KEY (id, tenant_kind)
    REFERENCES public.tenants(id, kind)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX personal_contexts_owner_idx ON public.personal_contexts (owner_actor_id);

CREATE TABLE public.venues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (
    name = btrim(name) AND char_length(name) BETWEEN 1 AND 200
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (id, business_id)
);
CREATE UNIQUE INDEX venues_business_name_idx
  ON public.venues (business_id, lower(btrim(name)));

CREATE TABLE public.scope_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES public.actors(id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL,
  tenant_kind text NOT NULL,
  scope_kind text NOT NULL CHECK (scope_kind IN ('business_all', 'venue', 'personal')),
  venue_id uuid,
  role_label text NOT NULL CHECK (role_label IN ('owner', 'staff')),
  can_view_catalog boolean NOT NULL DEFAULT false,
  view_cost boolean NOT NULL DEFAULT false,
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by_actor_id uuid NOT NULL REFERENCES public.actors(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  revoked_by_actor_id uuid REFERENCES public.actors(id) ON DELETE RESTRICT,
  CONSTRAINT scope_grants_tenant_fk
    FOREIGN KEY (tenant_id, tenant_kind)
    REFERENCES public.tenants(id, kind)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT scope_grants_venue_tenant_fk
    FOREIGN KEY (venue_id, tenant_id)
    REFERENCES public.venues(id, business_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT scope_grants_scope_shape_ck CHECK (
    (tenant_kind = 'business' AND scope_kind = 'business_all' AND venue_id IS NULL)
    OR (tenant_kind = 'business' AND scope_kind = 'venue' AND venue_id IS NOT NULL)
    OR (tenant_kind = 'personal' AND scope_kind = 'personal' AND venue_id IS NULL)
  ),
  CONSTRAINT scope_grants_revocation_pair_ck CHECK (
    (revoked_at IS NULL) = (revoked_by_actor_id IS NULL)
  ),
  CONSTRAINT scope_grants_revocation_time_ck CHECK (
    revoked_at IS NULL OR revoked_at >= granted_at
  ),
  UNIQUE (id, actor_id, tenant_id, scope_kind)
);

CREATE INDEX scope_grants_actor_idx ON public.scope_grants (actor_id);
CREATE INDEX scope_grants_tenant_idx ON public.scope_grants (tenant_id, tenant_kind);
CREATE INDEX scope_grants_venue_tenant_idx ON public.scope_grants (venue_id, tenant_id);
CREATE INDEX scope_grants_granted_by_idx ON public.scope_grants (granted_by_actor_id);
CREATE INDEX scope_grants_revoked_by_idx ON public.scope_grants (revoked_by_actor_id)
  WHERE revoked_by_actor_id IS NOT NULL;
CREATE UNIQUE INDEX scope_grants_active_business_all_uq
  ON public.scope_grants (actor_id, tenant_id)
  WHERE revoked_at IS NULL AND scope_kind = 'business_all';
CREATE UNIQUE INDEX scope_grants_active_venue_uq
  ON public.scope_grants (actor_id, tenant_id, venue_id)
  WHERE revoked_at IS NULL AND scope_kind = 'venue';
CREATE UNIQUE INDEX scope_grants_active_personal_uq
  ON public.scope_grants (actor_id, tenant_id)
  WHERE revoked_at IS NULL AND scope_kind = 'personal';

CREATE FUNCTION scope_internal.assert_tenant_subtype()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  affected_id uuid;
  affected_ids uuid[];
  tenant_kind_value text;
  business_count integer;
  personal_count integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    affected_ids := ARRAY[NEW.id];
  ELSIF TG_OP = 'DELETE' THEN
    affected_ids := ARRAY[OLD.id];
  ELSE
    affected_ids := ARRAY[OLD.id, NEW.id];
  END IF;

  FOR affected_id IN
    SELECT DISTINCT candidate_id
    FROM pg_catalog.unnest(affected_ids) AS candidate(candidate_id)
    WHERE candidate_id IS NOT NULL
  LOOP
    SELECT t.kind
      INTO tenant_kind_value
      FROM public.tenants t
      WHERE t.id = affected_id;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT count(*)::integer INTO business_count
      FROM public.businesses b WHERE b.id = affected_id;
    SELECT count(*)::integer INTO personal_count
      FROM public.personal_contexts p WHERE p.id = affected_id;

    IF (tenant_kind_value = 'business' AND (business_count <> 1 OR personal_count <> 0))
       OR (tenant_kind_value = 'personal' AND (personal_count <> 1 OR business_count <> 0)) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'tenant_subtype_incomplete';
    END IF;
  END LOOP;

  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION scope_internal.assert_tenant_subtype() FROM PUBLIC, anon, authenticated, service_role, scope_authorizer;

CREATE CONSTRAINT TRIGGER tenants_subtype_integrity_ct
AFTER INSERT OR UPDATE OR DELETE ON public.tenants
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION scope_internal.assert_tenant_subtype();
CREATE CONSTRAINT TRIGGER businesses_subtype_integrity_ct
AFTER INSERT OR UPDATE OR DELETE ON public.businesses
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION scope_internal.assert_tenant_subtype();
CREATE CONSTRAINT TRIGGER personal_contexts_subtype_integrity_ct
AFTER INSERT OR UPDATE OR DELETE ON public.personal_contexts
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION scope_internal.assert_tenant_subtype();

CREATE FUNCTION scope_internal.reject_foundation_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'actors' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'actor_identity_immutable';
    END IF;
  ELSIF TG_TABLE_NAME = 'tenants' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'tenant_identity_immutable';
    END IF;
  ELSIF TG_TABLE_NAME = 'operating_groups' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'operating_group_identity_immutable';
    END IF;
  ELSIF TG_TABLE_NAME = 'businesses' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_kind IS DISTINCT FROM OLD.tenant_kind THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'business_identity_immutable';
    END IF;
  ELSIF TG_TABLE_NAME = 'personal_contexts' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_kind IS DISTINCT FROM OLD.tenant_kind
       OR NEW.owner_actor_id IS DISTINCT FROM OLD.owner_actor_id THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'personal_context_identity_immutable';
    END IF;
  ELSIF TG_TABLE_NAME = 'venues' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'venue_identity_immutable';
    END IF;
  ELSIF TG_TABLE_NAME = 'scope_grants' THEN
    IF OLD.revoked_at IS NOT NULL AND (
      NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
      OR NEW.revoked_by_actor_id IS DISTINCT FROM OLD.revoked_by_actor_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'scope_grant_revocation_immutable';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.tenant_kind IS DISTINCT FROM OLD.tenant_kind
       OR NEW.scope_kind IS DISTINCT FROM OLD.scope_kind
       OR NEW.venue_id IS DISTINCT FROM OLD.venue_id
       OR NEW.role_label IS DISTINCT FROM OLD.role_label
       OR NEW.granted_at IS DISTINCT FROM OLD.granted_at
       OR NEW.granted_by_actor_id IS DISTINCT FROM OLD.granted_by_actor_id THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'scope_grant_identity_immutable';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION scope_internal.reject_foundation_identity_mutation() FROM PUBLIC, anon, authenticated, service_role, scope_authorizer;

CREATE TRIGGER actors_identity_immutable_trg
BEFORE UPDATE ON public.actors
FOR EACH ROW EXECUTE FUNCTION scope_internal.reject_foundation_identity_mutation();
CREATE TRIGGER tenants_identity_immutable_trg
BEFORE UPDATE ON public.tenants
FOR EACH ROW EXECUTE FUNCTION scope_internal.reject_foundation_identity_mutation();
CREATE TRIGGER operating_groups_identity_immutable_trg
BEFORE UPDATE ON public.operating_groups
FOR EACH ROW EXECUTE FUNCTION scope_internal.reject_foundation_identity_mutation();
CREATE TRIGGER businesses_identity_immutable_trg
BEFORE UPDATE ON public.businesses
FOR EACH ROW EXECUTE FUNCTION scope_internal.reject_foundation_identity_mutation();
CREATE TRIGGER personal_contexts_identity_immutable_trg
BEFORE UPDATE ON public.personal_contexts
FOR EACH ROW EXECUTE FUNCTION scope_internal.reject_foundation_identity_mutation();
CREATE TRIGGER venues_identity_immutable_trg
BEFORE UPDATE ON public.venues
FOR EACH ROW EXECUTE FUNCTION scope_internal.reject_foundation_identity_mutation();
CREATE TRIGGER scope_grants_identity_immutable_trg
BEFORE UPDATE ON public.scope_grants
FOR EACH ROW EXECUTE FUNCTION scope_internal.reject_foundation_identity_mutation();

CREATE FUNCTION scope_internal.assert_personal_grant_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NEW.scope_kind = 'personal' THEN
    IF NEW.can_view_catalog OR NEW.view_cost OR NOT EXISTS (
      SELECT 1
      FROM public.personal_contexts p
      WHERE p.id = NEW.tenant_id
        AND p.owner_actor_id = NEW.actor_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'personal_grant_owner_only';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION scope_internal.assert_personal_grant_owner() FROM PUBLIC, anon, authenticated, service_role, scope_authorizer;

CREATE TRIGGER scope_grants_personal_owner_trg
BEFORE INSERT OR UPDATE ON public.scope_grants
FOR EACH ROW EXECUTE FUNCTION scope_internal.assert_personal_grant_owner();

ALTER TABLE public.actors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operating_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.personal_contexts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scope_grants ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.actors,
  public.tenants,
  public.operating_groups,
  public.businesses,
  public.personal_contexts,
  public.venues,
  public.scope_grants
FROM PUBLIC, anon, authenticated, service_role;

GRANT USAGE ON SCHEMA public TO scope_authorizer;
GRANT SELECT ON
  public.actors,
  public.tenants,
  public.businesses,
  public.personal_contexts,
  public.venues,
  public.scope_grants
TO scope_authorizer;
REVOKE CREATE ON SCHEMA public FROM scope_authorizer;

CREATE FUNCTION scope_internal.current_actor_id()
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
ALTER FUNCTION scope_internal.current_actor_id() OWNER TO scope_authorizer;

CREATE FUNCTION scope_internal.scope_visible(p_tenant_id uuid, p_venue_id uuid)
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
ALTER FUNCTION scope_internal.scope_visible(uuid, uuid) OWNER TO scope_authorizer;

CREATE FUNCTION scope_internal.scope_capability(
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
ALTER FUNCTION scope_internal.scope_capability(uuid, uuid, text) OWNER TO scope_authorizer;

REVOKE ALL ON SCHEMA scope_internal FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA scope_internal FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA scope_internal TO authenticated;
GRANT EXECUTE ON FUNCTION scope_internal.current_actor_id() TO authenticated;
GRANT EXECUTE ON FUNCTION scope_internal.scope_visible(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION scope_internal.scope_capability(uuid, uuid, text) TO authenticated;

CREATE POLICY actors_select_self
  ON public.actors FOR SELECT TO authenticated
  USING (id = scope_internal.current_actor_id());
CREATE POLICY scope_grants_select_self
  ON public.scope_grants FOR SELECT TO authenticated
  USING (actor_id = scope_internal.current_actor_id());
CREATE POLICY tenants_select_visible
  ON public.tenants FOR SELECT TO authenticated
  USING (scope_internal.scope_visible(id, NULL));
CREATE POLICY businesses_select_visible
  ON public.businesses FOR SELECT TO authenticated
  USING (scope_internal.scope_visible(id, NULL));
CREATE POLICY personal_contexts_select_owner
  ON public.personal_contexts FOR SELECT TO authenticated
  USING (
    owner_actor_id = scope_internal.current_actor_id()
    AND scope_internal.scope_visible(id, NULL)
  );
CREATE POLICY venues_select_visible
  ON public.venues FOR SELECT TO authenticated
  USING (scope_internal.scope_visible(business_id, id));
CREATE POLICY operating_groups_select_visible_business
  ON public.operating_groups FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.businesses b
    WHERE b.group_id = operating_groups.id
  ));

GRANT SELECT ON
  public.actors,
  public.tenants,
  public.operating_groups,
  public.businesses,
  public.personal_contexts,
  public.venues,
  public.scope_grants
TO authenticated;

-- Cut the admitted pilot catalog away from the old pilot organization/grant
-- authority. Empty-scope preconditions above make the FK replacement explicit.
DROP VIEW public.pilot_v1_approved_catalog_cost;
DROP VIEW public.pilot_v1_approved_catalog;

DROP POLICY pilot_producers_select_approved ON public.pilot_producers;
DROP POLICY pilot_wines_select_approved ON public.pilot_wines;
DROP POLICY pilot_releases_select_approved ON public.pilot_releases;
DROP POLICY pilot_packages_select_approved ON public.pilot_packages;
DROP POLICY pilot_approval_costs_select_cost_granted ON public.pilot_approval_costs;
DROP POLICY pilot_catalog_approvals_select_granted ON public.pilot_catalog_approvals;
DROP POLICY pilot_groups_select_granted ON public.pilot_groups;
DROP POLICY pilot_businesses_select_granted ON public.pilot_businesses;
DROP POLICY pilot_venues_select_granted ON public.pilot_venues;
DROP POLICY pilot_actor_grants_select_self ON public.pilot_actor_grants;

REVOKE ALL ON
  public.pilot_groups,
  public.pilot_businesses,
  public.pilot_venues,
  public.pilot_actor_grants,
  public.pilot_producers,
  public.pilot_wines,
  public.pilot_releases,
  public.pilot_packages,
  public.pilot_catalog_approvals,
  public.pilot_approval_costs
FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.pilot_catalog_approvals
  DROP CONSTRAINT pilot_catalog_approvals_venue_business_fk,
  ADD CONSTRAINT pilot_catalog_approvals_venue_business_fk
    FOREIGN KEY (venue_id, business_id)
    REFERENCES public.venues(id, business_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT;

CREATE POLICY pilot_catalog_approvals_select_granted
  ON public.pilot_catalog_approvals FOR SELECT TO authenticated
  USING (
    withdrawn_at IS NULL
    AND effective_from <= current_date
    AND (effective_to IS NULL OR effective_to >= current_date)
    AND scope_internal.scope_capability(business_id, venue_id, 'catalog')
  );

CREATE POLICY pilot_approval_costs_select_cost_granted
  ON public.pilot_approval_costs FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_catalog_approvals a
    WHERE a.id = pilot_approval_costs.approval_id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND pilot_approval_costs.effective_at <= current_date
      AND scope_internal.scope_capability(a.business_id, a.venue_id, 'catalog_cost')
  ));

CREATE POLICY pilot_packages_select_approved
  ON public.pilot_packages FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_catalog_approvals a
    WHERE a.package_id = pilot_packages.id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND scope_internal.scope_capability(a.business_id, a.venue_id, 'catalog')
  ));

CREATE POLICY pilot_releases_select_approved
  ON public.pilot_releases FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_packages p
    JOIN public.pilot_catalog_approvals a ON a.package_id = p.id
    WHERE p.release_id = pilot_releases.id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND scope_internal.scope_capability(a.business_id, a.venue_id, 'catalog')
  ));

CREATE POLICY pilot_wines_select_approved
  ON public.pilot_wines FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_releases r
    JOIN public.pilot_packages p ON p.release_id = r.id
    JOIN public.pilot_catalog_approvals a ON a.package_id = p.id
    WHERE r.wine_id = pilot_wines.id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND scope_internal.scope_capability(a.business_id, a.venue_id, 'catalog')
  ));

CREATE POLICY pilot_producers_select_approved
  ON public.pilot_producers FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_wines w
    JOIN public.pilot_releases r ON r.wine_id = w.id
    JOIN public.pilot_packages p ON p.release_id = r.id
    JOIN public.pilot_catalog_approvals a ON a.package_id = p.id
    WHERE w.producer_id = pilot_producers.id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND scope_internal.scope_capability(a.business_id, a.venue_id, 'catalog')
  ));

CREATE VIEW public.pilot_v1_approved_catalog
WITH (security_invoker = true, security_barrier = true) AS
SELECT
  a.id AS approval_id,
  a.business_id,
  t.name AS business_name,
  a.venue_id,
  v.name AS venue_name,
  p.id AS package_id,
  p.canonical_key AS package_canonical_key,
  p.source_system AS package_source_system,
  p.source_id AS package_source_id,
  p.package_kind,
  p.volume_ml,
  r.id AS release_id,
  r.canonical_key AS release_canonical_key,
  r.source_system AS release_source_system,
  r.source_id AS release_source_id,
  r.vintage_kind,
  r.vintage_year,
  w.id AS wine_id,
  w.canonical_key AS wine_canonical_key,
  w.source_system AS wine_source_system,
  w.source_id AS wine_source_id,
  w.name AS wine_name,
  pr.id AS producer_id,
  pr.canonical_key AS producer_canonical_key,
  pr.source_system AS producer_source_system,
  pr.source_id AS producer_source_id,
  pr.name AS producer_name,
  pr.country_code,
  a.source_system AS approval_source_system,
  a.source_ref,
  a.approved_at,
  a.effective_from,
  a.effective_to
FROM public.pilot_catalog_approvals a
JOIN public.businesses b ON b.id = a.business_id
JOIN public.tenants t ON t.id = b.id
JOIN public.venues v ON v.id = a.venue_id AND v.business_id = a.business_id
JOIN public.pilot_packages p ON p.id = a.package_id
JOIN public.pilot_releases r ON r.id = p.release_id
JOIN public.pilot_wines w ON w.id = r.wine_id
JOIN public.pilot_producers pr ON pr.id = w.producer_id
WHERE a.withdrawn_at IS NULL
  AND a.effective_from <= current_date
  AND (a.effective_to IS NULL OR a.effective_to >= current_date);

CREATE VIEW public.pilot_v1_approved_catalog_cost
WITH (security_invoker = true, security_barrier = true) AS
SELECT
  c.approval_id,
  a.business_id,
  a.venue_id,
  a.package_id,
  c.cost_minor,
  c.currency,
  c.cost_basis,
  c.effective_at
FROM public.pilot_approval_costs c
JOIN public.pilot_catalog_approvals a ON a.id = c.approval_id
WHERE a.withdrawn_at IS NULL
  AND a.effective_from <= current_date
  AND (a.effective_to IS NULL OR a.effective_to >= current_date)
  AND c.effective_at <= current_date;

REVOKE ALL ON
  public.pilot_producers,
  public.pilot_wines,
  public.pilot_releases,
  public.pilot_packages,
  public.pilot_catalog_approvals,
  public.pilot_approval_costs,
  public.pilot_v1_approved_catalog,
  public.pilot_v1_approved_catalog_cost
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON
  public.pilot_producers,
  public.pilot_wines,
  public.pilot_releases,
  public.pilot_packages,
  public.pilot_catalog_approvals,
  public.pilot_approval_costs,
  public.pilot_v1_approved_catalog,
  public.pilot_v1_approved_catalog_cost
TO authenticated;

COMMENT ON TABLE public.scope_grants IS
  'Canonical scope authority. One active row must independently contain every capability used by a read or command; group links and legacy memberships confer nothing.';
COMMENT ON FUNCTION scope_internal.scope_capability(uuid, uuid, text) IS
  'Cost-safe canonical read authorization. Unknown capabilities and personal scope return false; capabilities never union across grants.';
COMMENT ON VIEW public.pilot_v1_approved_catalog IS
  'V1 approved-package projection using canonical tenant and scope-grant RLS. It contains no cost field.';
COMMENT ON VIEW public.pilot_v1_approved_catalog_cost IS
  'V1 cost overlay requiring catalog and cost capabilities on one active canonical grant.';

DO $membership$
BEGIN
  EXECUTE pg_catalog.format(
    'REVOKE scope_authorizer FROM %I GRANTED BY %I RESTRICT', current_user, current_user
  );
END
$membership$;
