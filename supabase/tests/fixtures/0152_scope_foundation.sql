-- Synthetic-only fixture for 0152_scope_foundation.sql.
-- The including test owns the surrounding transaction and rollback.

INSERT INTO auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
VALUES
  ('11000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'scope-a@test.invalid', '{}', '{"restaurant_name":"Legacy Scope A"}', now(), now()),
  ('11000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'scope-cost@test.invalid', '{}', '{"restaurant_name":"Legacy Scope Cost"}', now(), now()),
  ('11000000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'scope-b@test.invalid', '{}', '{"restaurant_name":"Legacy Scope B"}', now(), now()),
  ('11000000-0000-0000-0000-000000000004', 'authenticated', 'authenticated', 'scope-no-catalog@test.invalid', '{}', '{"restaurant_name":"Legacy No Catalog"}', now(), now()),
  ('11000000-0000-0000-0000-000000000005', 'authenticated', 'authenticated', 'scope-disabled@test.invalid', '{}', '{"restaurant_name":"Legacy Disabled"}', now(), now()),
  ('11000000-0000-0000-0000-000000000006', 'authenticated', 'authenticated', 'scope-legacy-only@test.invalid', '{}', '{"restaurant_name":"Legacy Only"}', now(), now()),
  ('11000000-0000-0000-0000-000000000007', 'authenticated', 'authenticated', 'scope-auth-delete@test.invalid', '{}', '{"restaurant_name":"Legacy Auth Delete"}', now(), now());

INSERT INTO public.actors (id, auth_user_id, disabled_at)
VALUES
  ('12000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001', NULL),
  ('12000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-000000000002', NULL),
  ('12000000-0000-0000-0000-000000000003', '11000000-0000-0000-0000-000000000003', NULL),
  ('12000000-0000-0000-0000-000000000004', '11000000-0000-0000-0000-000000000004', NULL),
  ('12000000-0000-0000-0000-000000000005', '11000000-0000-0000-0000-000000000005', now()),
  ('12000000-0000-0000-0000-000000000006', '11000000-0000-0000-0000-000000000006', NULL),
  ('12000000-0000-0000-0000-000000000007', '11000000-0000-0000-0000-000000000007', NULL);

INSERT INTO public.operating_groups (id, name)
VALUES ('13000000-0000-0000-0000-000000000001', 'Synthetic Operating Group');

INSERT INTO public.tenants (id, kind, name)
VALUES
  ('14000000-0000-0000-0000-000000000001', 'business', 'Synthetic Business A'),
  ('14000000-0000-0000-0000-000000000002', 'business', 'Synthetic Business B'),
  ('14000000-0000-0000-0000-000000000003', 'personal', 'Synthetic Personal Context');

INSERT INTO public.businesses (id, group_id)
VALUES
  ('14000000-0000-0000-0000-000000000001', '13000000-0000-0000-0000-000000000001'),
  ('14000000-0000-0000-0000-000000000002', '13000000-0000-0000-0000-000000000001');
INSERT INTO public.personal_contexts (id, owner_actor_id)
VALUES ('14000000-0000-0000-0000-000000000003', '12000000-0000-0000-0000-000000000001');

INSERT INTO public.venues (id, business_id, name)
VALUES
  ('15000000-0000-0000-0000-000000000001', '14000000-0000-0000-0000-000000000001', 'Venue A1'),
  ('15000000-0000-0000-0000-000000000002', '14000000-0000-0000-0000-000000000001', 'Venue A2'),
  ('15000000-0000-0000-0000-000000000003', '14000000-0000-0000-0000-000000000002', 'Venue B1');

INSERT INTO public.scope_grants
  (id, actor_id, tenant_id, tenant_kind, scope_kind, venue_id, role_label,
   can_view_catalog, view_cost, granted_by_actor_id, revoked_at, revoked_by_actor_id)
VALUES
  ('16000000-0000-0000-0000-000000000001', '12000000-0000-0000-0000-000000000001', '14000000-0000-0000-0000-000000000001', 'business', 'venue', '15000000-0000-0000-0000-000000000001', 'staff', true, false, '12000000-0000-0000-0000-000000000002', NULL, NULL),
  ('16000000-0000-0000-0000-000000000002', '12000000-0000-0000-0000-000000000002', '14000000-0000-0000-0000-000000000001', 'business', 'business_all', NULL, 'owner', true, true, '12000000-0000-0000-0000-000000000002', NULL, NULL),
  ('16000000-0000-0000-0000-000000000003', '12000000-0000-0000-0000-000000000003', '14000000-0000-0000-0000-000000000002', 'business', 'venue', '15000000-0000-0000-0000-000000000003', 'owner', true, true, '12000000-0000-0000-0000-000000000003', NULL, NULL),
  ('16000000-0000-0000-0000-000000000004', '12000000-0000-0000-0000-000000000001', '14000000-0000-0000-0000-000000000003', 'personal', 'personal', NULL, 'owner', false, false, '12000000-0000-0000-0000-000000000001', NULL, NULL),
  ('16000000-0000-0000-0000-000000000005', '12000000-0000-0000-0000-000000000004', '14000000-0000-0000-0000-000000000001', 'business', 'venue', '15000000-0000-0000-0000-000000000001', 'staff', false, true, '12000000-0000-0000-0000-000000000002', NULL, NULL),
  ('16000000-0000-0000-0000-000000000006', '12000000-0000-0000-0000-000000000005', '14000000-0000-0000-0000-000000000001', 'business', 'venue', '15000000-0000-0000-0000-000000000001', 'staff', true, true, '12000000-0000-0000-0000-000000000002', NULL, NULL),
  ('16000000-0000-0000-0000-000000000007', '12000000-0000-0000-0000-000000000001', '14000000-0000-0000-0000-000000000002', 'business', 'business_all', NULL, 'staff', true, false, '12000000-0000-0000-0000-000000000003', now(), '12000000-0000-0000-0000-000000000003');

-- Old pilot authority remains data-only and cannot authorize the canonical surface.
INSERT INTO public.pilot_groups (id, name)
VALUES ('17000000-0000-0000-0000-000000000001', 'Inert Pilot Group');
INSERT INTO public.pilot_businesses (id, group_id, name)
VALUES ('17000000-0000-0000-0000-000000000002', '17000000-0000-0000-0000-000000000001', 'Inert Pilot Business');
INSERT INTO public.pilot_venues (id, business_id, name)
VALUES ('17000000-0000-0000-0000-000000000003', '17000000-0000-0000-0000-000000000002', 'Inert Pilot Venue');
INSERT INTO public.pilot_actor_grants
  (id, user_id, business_id, venue_id, role, can_view_catalog, view_cost, granted_by)
VALUES
  ('17000000-0000-0000-0000-000000000004', '11000000-0000-0000-0000-000000000006', '17000000-0000-0000-0000-000000000002', '17000000-0000-0000-0000-000000000003', 'owner', true, true, '11000000-0000-0000-0000-000000000006');

INSERT INTO public.pilot_producers (id, canonical_key, source_system, source_id, name, country_code)
VALUES ('18000000-0000-0000-0000-000000000001', 'foundation-producer', 'synthetic', 'foundation-producer', 'Foundation Producer', 'FR');
INSERT INTO public.pilot_wines (id, producer_id, canonical_key, source_system, source_id, name)
VALUES ('18000000-0000-0000-0000-000000000002', '18000000-0000-0000-0000-000000000001', 'foundation-wine', 'synthetic', 'foundation-wine', 'Foundation Wine');
INSERT INTO public.pilot_releases
  (id, wine_id, canonical_key, source_system, source_id, vintage_kind, vintage_year)
VALUES ('18000000-0000-0000-0000-000000000003', '18000000-0000-0000-0000-000000000002', 'foundation-wine/2020', 'synthetic', 'foundation-release', 'year', 2020);
INSERT INTO public.pilot_packages
  (id, release_id, canonical_key, source_system, source_id, package_kind, volume_ml)
VALUES ('18000000-0000-0000-0000-000000000004', '18000000-0000-0000-0000-000000000003', 'foundation-wine/2020/750', 'synthetic', 'foundation-package', 'bottle', 750);
INSERT INTO public.pilot_catalog_approvals
  (id, package_id, business_id, venue_id, source_system, source_ref, approved_by, effective_from)
VALUES
  ('18000000-0000-0000-0000-000000000005', '18000000-0000-0000-0000-000000000004', '14000000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000001', 'synthetic', 'foundation A1', '11000000-0000-0000-0000-000000000002', current_date - 1),
  ('18000000-0000-0000-0000-000000000006', '18000000-0000-0000-0000-000000000004', '14000000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000002', 'synthetic', 'foundation A2', '11000000-0000-0000-0000-000000000002', current_date - 1);
INSERT INTO public.pilot_approval_costs (approval_id, cost_minor, currency, recorded_by)
VALUES
  ('18000000-0000-0000-0000-000000000005', 4250, 'USD', '11000000-0000-0000-0000-000000000002'),
  ('18000000-0000-0000-0000-000000000006', 4300, 'USD', '11000000-0000-0000-0000-000000000002');

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
