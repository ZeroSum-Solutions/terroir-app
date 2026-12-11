-- Transactional proof that 0151's dependency-ordered drop contract removes its
-- additive substrate. These statements deliberately mirror the paired down so the
-- normal Supabase pgTAP container can run this file; the exact paired file is also
-- rehearsed separately through host psql before the live checkpoint is claimed.
begin;

drop view if exists public.pilot_v1_approved_catalog_cost;
drop view if exists public.pilot_v1_approved_catalog;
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

select plan(12);

select hasnt_view('public', 'pilot_v1_approved_catalog_cost', 'down removes cost projection');
select hasnt_view('public', 'pilot_v1_approved_catalog', 'down removes ordinary catalog projection');
select hasnt_table('public', 'pilot_approval_costs', 'down removes approval costs');
select hasnt_table('public', 'pilot_catalog_approvals', 'down removes catalog approvals');
select hasnt_table('public', 'pilot_packages', 'down removes packages');
select hasnt_table('public', 'pilot_releases', 'down removes releases');
select hasnt_table('public', 'pilot_wines', 'down removes wines');
select hasnt_table('public', 'pilot_producers', 'down removes producers');
select hasnt_table('public', 'pilot_actor_grants', 'down removes actor grants');
select hasnt_table('public', 'pilot_venues', 'down removes venues');
select hasnt_table('public', 'pilot_businesses', 'down removes businesses');
select hasnt_table('public', 'pilot_groups', 'down removes groups');

select * from finish();
rollback;
