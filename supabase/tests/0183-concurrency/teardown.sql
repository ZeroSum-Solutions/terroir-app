-- Removes every row fixture.sql made. Fails, and removes nothing, if a schedule committed a level by mistake.
begin;
create temporary table t_0183_people(id uuid) on commit drop;
insert into t_0183_people values('f1839000-0000-4000-8000-000000000001'),('f1839000-0000-4000-8000-000000000002');
create temporary table t_0183(id uuid) on commit drop;
insert into t_0183 select distinct g.tenant_id from public.scope_grants g join public.actors a on a.id=g.actor_id
 where a.auth_user_id in (select id from t_0183_people);
create temporary table t_0183_groups(id uuid) on commit drop;
insert into t_0183_groups select group_id from public.businesses where id in (select id from t_0183);
create temporary table t_0183_packages(id uuid) on commit drop;
insert into t_0183_packages select package_id from public.pilot_catalog_approvals where business_id in (select id from t_0183);
create temporary table t_0183_releases(id uuid) on commit drop;
insert into t_0183_releases select release_id from public.pilot_packages where id in (select id from t_0183_packages);
create temporary table t_0183_wines(id uuid) on commit drop;
insert into t_0183_wines select wine_id from public.pilot_releases where id in (select id from t_0183_releases);
create temporary table t_0183_producers(id uuid) on commit drop;
insert into t_0183_producers select producer_id from public.pilot_wines where id in (select id from t_0183_wines);
delete from public.pilot_setup_requests where business_id in (select id from t_0183);
delete from public.pilot_catalog_approvals where business_id in (select id from t_0183);
delete from public.pilot_packages where id in (select id from t_0183_packages);
delete from public.pilot_releases where id in (select id from t_0183_releases);
delete from public.pilot_wines where id in (select id from t_0183_wines);
delete from public.pilot_producers where id in (select id from t_0183_producers);
delete from public.scope_grants where tenant_id in (select id from t_0183);
delete from public.custody_locations where tenant_id in (select id from t_0183) and parent_location_id is not null;
delete from public.custody_locations where tenant_id in (select id from t_0183);
delete from public.venues where business_id in (select id from t_0183);
delete from public.businesses where id in (select id from t_0183);
delete from public.tenants where id in (select id from t_0183);
delete from public.operating_groups where id in (select id from t_0183_groups);
delete from public.actors where auth_user_id in (select id from t_0183_people);
delete from auth.users where id in (select id from t_0183_people);
select (select count(*) from public.tenants where id in (select id from t_0183))
 +(select count(*) from public.pilot_packages where id in (select id from t_0183_packages))
 +(select count(*) from auth.users where id in (select id from t_0183_people)) left_behind;
commit;
