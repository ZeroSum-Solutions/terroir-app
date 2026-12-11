-- Down for 0151_pilot_scope_identity.sql.
-- No CASCADE: later consumers must be removed explicitly before this substrate.

drop view if exists public.pilot_v1_approved_catalog_cost;
drop view if exists public.pilot_v1_approved_catalog;

-- Policy subqueries create dependencies opposite the FK direction (identity
-- policies read approvals/grants). Remove them explicitly before table drops;
-- CASCADE would hide an unreviewed later consumer.
drop policy if exists pilot_producers_select_approved on public.pilot_producers;
drop policy if exists pilot_wines_select_approved on public.pilot_wines;
drop policy if exists pilot_releases_select_approved on public.pilot_releases;
drop policy if exists pilot_packages_select_approved on public.pilot_packages;
drop policy if exists pilot_approval_costs_select_cost_granted on public.pilot_approval_costs;
drop policy if exists pilot_catalog_approvals_select_granted on public.pilot_catalog_approvals;
drop policy if exists pilot_groups_select_granted on public.pilot_groups;
drop policy if exists pilot_businesses_select_granted on public.pilot_businesses;
drop policy if exists pilot_venues_select_granted on public.pilot_venues;
drop policy if exists pilot_actor_grants_select_self on public.pilot_actor_grants;

drop table if exists public.pilot_approval_costs;
drop table if exists public.pilot_catalog_approvals;
drop table if exists public.pilot_packages;
drop table if exists public.pilot_releases;
drop table if exists public.pilot_wines;
drop table if exists public.pilot_producers;
drop table if exists public.pilot_actor_grants;
drop table if exists public.pilot_venues;
drop table if exists public.pilot_businesses;
drop table if exists public.pilot_groups;
