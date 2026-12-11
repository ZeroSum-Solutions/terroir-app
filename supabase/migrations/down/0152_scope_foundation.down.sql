-- Down for 0152_scope_foundation.sql.
-- No CASCADE. This local rollback refuses to remove canonical records or a
-- catalog that already references canonical business/venue rows.

DO $precondition$
BEGIN
  IF EXISTS (SELECT 1 FROM public.scope_grants)
     OR EXISTS (SELECT 1 FROM public.venues)
     OR EXISTS (SELECT 1 FROM public.personal_contexts)
     OR EXISTS (SELECT 1 FROM public.businesses)
     OR EXISTS (SELECT 1 FROM public.operating_groups)
     OR EXISTS (SELECT 1 FROM public.tenants)
     OR EXISTS (SELECT 1 FROM public.actors) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'scope_foundation_down_requires_empty_canonical_tables';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pilot_catalog_approvals)
     OR EXISTS (SELECT 1 FROM public.pilot_approval_costs) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'scope_foundation_down_requires_empty_pilot_catalog';
  END IF;
END
$precondition$;

-- Supautils affected builds crash on special CURRENT_USER grantee nodes.
-- Resolve the same role to a quoted identifier; preserve the explicit grantor.
DO $membership$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'migration_executor_role_missing';
  END IF;
  EXECUTE pg_catalog.format(
    'GRANT scope_authorizer TO %I WITH SET FALSE, INHERIT TRUE, ADMIN FALSE GRANTED BY %I',
    current_user, current_user
  );
END
$membership$;

DROP VIEW public.pilot_v1_approved_catalog_cost;
DROP VIEW public.pilot_v1_approved_catalog;

DROP POLICY pilot_producers_select_approved ON public.pilot_producers;
DROP POLICY pilot_wines_select_approved ON public.pilot_wines;
DROP POLICY pilot_releases_select_approved ON public.pilot_releases;
DROP POLICY pilot_packages_select_approved ON public.pilot_packages;
DROP POLICY pilot_approval_costs_select_cost_granted ON public.pilot_approval_costs;
DROP POLICY pilot_catalog_approvals_select_granted ON public.pilot_catalog_approvals;

DROP POLICY operating_groups_select_visible_business ON public.operating_groups;
DROP POLICY venues_select_visible ON public.venues;
DROP POLICY personal_contexts_select_owner ON public.personal_contexts;
DROP POLICY businesses_select_visible ON public.businesses;
DROP POLICY tenants_select_visible ON public.tenants;
DROP POLICY scope_grants_select_self ON public.scope_grants;
DROP POLICY actors_select_self ON public.actors;

REVOKE ALL ON
  public.actors,
  public.tenants,
  public.operating_groups,
  public.businesses,
  public.personal_contexts,
  public.venues,
  public.scope_grants
FROM PUBLIC, anon, authenticated, service_role, scope_authorizer;

ALTER TABLE public.pilot_catalog_approvals
  DROP CONSTRAINT pilot_catalog_approvals_venue_business_fk,
  ADD CONSTRAINT pilot_catalog_approvals_venue_business_fk
    FOREIGN KEY (venue_id, business_id)
    REFERENCES public.pilot_venues(id, business_id)
    ON DELETE RESTRICT;

CREATE POLICY pilot_actor_grants_select_self
  ON public.pilot_actor_grants FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY pilot_venues_select_granted
  ON public.pilot_venues FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.pilot_actor_grants g
    WHERE g.user_id = (SELECT auth.uid())
      AND g.revoked_at IS NULL
      AND g.venue_id = pilot_venues.id
  ));

CREATE POLICY pilot_businesses_select_granted
  ON public.pilot_businesses FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.pilot_actor_grants g
    WHERE g.user_id = (SELECT auth.uid())
      AND g.revoked_at IS NULL
      AND g.business_id = pilot_businesses.id
  ));

CREATE POLICY pilot_groups_select_granted
  ON public.pilot_groups FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_actor_grants g
    JOIN public.pilot_businesses b ON b.id = g.business_id
    WHERE g.user_id = (SELECT auth.uid())
      AND g.revoked_at IS NULL
      AND b.group_id = pilot_groups.id
  ));

CREATE POLICY pilot_catalog_approvals_select_granted
  ON public.pilot_catalog_approvals FOR SELECT TO authenticated
  USING (
    withdrawn_at IS NULL
    AND effective_from <= current_date
    AND (effective_to IS NULL OR effective_to >= current_date)
    AND EXISTS (
      SELECT 1 FROM public.pilot_actor_grants g
      WHERE g.user_id = (SELECT auth.uid())
        AND g.revoked_at IS NULL
        AND g.can_view_catalog
        AND g.business_id = pilot_catalog_approvals.business_id
        AND g.venue_id = pilot_catalog_approvals.venue_id
    )
  );

CREATE POLICY pilot_approval_costs_select_cost_granted
  ON public.pilot_approval_costs FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_catalog_approvals a
    JOIN public.pilot_actor_grants g
      ON g.business_id = a.business_id AND g.venue_id = a.venue_id
    WHERE a.id = pilot_approval_costs.approval_id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND g.user_id = (SELECT auth.uid())
      AND g.revoked_at IS NULL
      AND g.can_view_catalog
      AND g.view_cost
      AND pilot_approval_costs.effective_at <= current_date
  ));

CREATE POLICY pilot_packages_select_approved
  ON public.pilot_packages FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_catalog_approvals a
    JOIN public.pilot_actor_grants g
      ON g.business_id = a.business_id AND g.venue_id = a.venue_id
    WHERE a.package_id = pilot_packages.id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND g.user_id = (SELECT auth.uid())
      AND g.revoked_at IS NULL
      AND g.can_view_catalog
  ));

CREATE POLICY pilot_releases_select_approved
  ON public.pilot_releases FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_packages p
    JOIN public.pilot_catalog_approvals a ON a.package_id = p.id
    JOIN public.pilot_actor_grants g
      ON g.business_id = a.business_id AND g.venue_id = a.venue_id
    WHERE p.release_id = pilot_releases.id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND g.user_id = (SELECT auth.uid())
      AND g.revoked_at IS NULL
      AND g.can_view_catalog
  ));

CREATE POLICY pilot_wines_select_approved
  ON public.pilot_wines FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_releases r
    JOIN public.pilot_packages p ON p.release_id = r.id
    JOIN public.pilot_catalog_approvals a ON a.package_id = p.id
    JOIN public.pilot_actor_grants g
      ON g.business_id = a.business_id AND g.venue_id = a.venue_id
    WHERE r.wine_id = pilot_wines.id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND g.user_id = (SELECT auth.uid())
      AND g.revoked_at IS NULL
      AND g.can_view_catalog
  ));

CREATE POLICY pilot_producers_select_approved
  ON public.pilot_producers FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM public.pilot_wines w
    JOIN public.pilot_releases r ON r.wine_id = w.id
    JOIN public.pilot_packages p ON p.release_id = r.id
    JOIN public.pilot_catalog_approvals a ON a.package_id = p.id
    JOIN public.pilot_actor_grants g
      ON g.business_id = a.business_id AND g.venue_id = a.venue_id
    WHERE w.producer_id = pilot_producers.id
      AND a.withdrawn_at IS NULL
      AND a.effective_from <= current_date
      AND (a.effective_to IS NULL OR a.effective_to >= current_date)
      AND g.user_id = (SELECT auth.uid())
      AND g.revoked_at IS NULL
      AND g.can_view_catalog
  ));

CREATE VIEW public.pilot_v1_approved_catalog
WITH (security_invoker = true, security_barrier = true) AS
SELECT
  a.id AS approval_id,
  a.business_id,
  b.name AS business_name,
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
JOIN public.pilot_businesses b ON b.id = a.business_id
JOIN public.pilot_venues v ON v.id = a.venue_id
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

COMMENT ON VIEW public.pilot_v1_approved_catalog IS
  'V1 read-only approved package projection for the current JWT actor. SECURITY INVOKER preserves RLS and the view structurally contains no cost field.';
COMMENT ON VIEW public.pilot_v1_approved_catalog_cost IS
  'V1 cost overlay. Rows require the same active exact-venue grant to carry both can_view_catalog and view_cost.';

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
  public.pilot_approval_costs,
  public.pilot_v1_approved_catalog,
  public.pilot_v1_approved_catalog_cost
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON
  public.pilot_groups,
  public.pilot_businesses,
  public.pilot_venues,
  public.pilot_actor_grants,
  public.pilot_producers,
  public.pilot_wines,
  public.pilot_releases,
  public.pilot_packages,
  public.pilot_catalog_approvals,
  public.pilot_approval_costs,
  public.pilot_v1_approved_catalog,
  public.pilot_v1_approved_catalog_cost
TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON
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
TO service_role;
GRANT SELECT ON
  public.pilot_v1_approved_catalog,
  public.pilot_v1_approved_catalog_cost
TO service_role;

DO $restore_public_create$
DECLARE
  captured_acl record;
BEGIN
  REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated, service_role;
  FOR captured_acl IN
    SELECT role_name, is_grantable
    FROM scope_internal.pre_0152_public_create_acl
    ORDER BY role_name
  LOOP
    IF captured_acl.role_name = 'PUBLIC' THEN
      GRANT CREATE ON SCHEMA public TO PUBLIC;
    ELSE
      EXECUTE pg_catalog.format(
        'GRANT CREATE ON SCHEMA public TO %I%s',
        captured_acl.role_name,
        CASE WHEN captured_acl.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
      );
    END IF;
  END LOOP;
END
$restore_public_create$;

DROP TRIGGER scope_grants_personal_owner_trg ON public.scope_grants;
DROP TRIGGER scope_grants_identity_immutable_trg ON public.scope_grants;
DROP TRIGGER venues_identity_immutable_trg ON public.venues;
DROP TRIGGER personal_contexts_identity_immutable_trg ON public.personal_contexts;
DROP TRIGGER businesses_identity_immutable_trg ON public.businesses;
DROP TRIGGER operating_groups_identity_immutable_trg ON public.operating_groups;
DROP TRIGGER tenants_identity_immutable_trg ON public.tenants;
DROP TRIGGER actors_identity_immutable_trg ON public.actors;
DROP TRIGGER personal_contexts_subtype_integrity_ct ON public.personal_contexts;
DROP TRIGGER businesses_subtype_integrity_ct ON public.businesses;
DROP TRIGGER tenants_subtype_integrity_ct ON public.tenants;

DROP FUNCTION scope_internal.scope_capability(uuid, uuid, text);
DROP FUNCTION scope_internal.scope_visible(uuid, uuid);
DROP FUNCTION scope_internal.current_actor_id();
DROP FUNCTION scope_internal.assert_personal_grant_owner();
DROP FUNCTION scope_internal.reject_foundation_identity_mutation();
DROP FUNCTION scope_internal.assert_tenant_subtype();

DROP TABLE public.scope_grants;
DROP TABLE public.venues;
DROP TABLE public.personal_contexts;
DROP TABLE public.businesses;
DROP TABLE public.operating_groups;
DROP TABLE public.tenants;
DROP TABLE public.actors;

DROP TABLE scope_internal.pre_0152_public_create_acl;
REVOKE USAGE ON SCHEMA public FROM scope_authorizer;
REVOKE ALL ON SCHEMA scope_internal FROM PUBLIC, anon, authenticated, service_role, scope_authorizer;
DROP SCHEMA scope_internal;
DO $membership$
BEGIN
  EXECUTE pg_catalog.format(
    'REVOKE scope_authorizer FROM %I GRANTED BY %I RESTRICT', current_user, current_user
  );
END
$membership$;
DROP ROLE scope_authorizer;
