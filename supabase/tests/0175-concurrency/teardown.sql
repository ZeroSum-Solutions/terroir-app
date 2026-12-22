-- Removes every row fixture.sql made (the fixture account, its actor, restaurant, venue, places, grant and request).
begin;
create temporary table t_0175(id uuid) on commit drop;
insert into t_0175 select g.tenant_id from public.scope_grants g join public.actors a on a.id=g.actor_id
 where a.auth_user_id='f1759000-0000-4000-8000-000000000001';
delete from public.pilot_setup_requests where business_id in (select id from t_0175);
delete from public.scope_grants where tenant_id in (select id from t_0175);
delete from public.custody_locations where tenant_id in (select id from t_0175) and parent_location_id is not null;
delete from public.custody_locations where tenant_id in (select id from t_0175);
delete from public.venues where business_id in (select id from t_0175);
create temporary table t_0175_groups(id uuid) on commit drop;
insert into t_0175_groups select group_id from public.businesses where id in (select id from t_0175);
delete from public.businesses where id in (select id from t_0175);
delete from public.tenants where id in (select id from t_0175);
delete from public.operating_groups where id in (select id from t_0175_groups);
delete from public.actors where auth_user_id='f1759000-0000-4000-8000-000000000001';
delete from auth.users where id='f1759000-0000-4000-8000-000000000001';
select (select count(*) from public.tenants where id in (select id from t_0175))
 +(select count(*) from auth.users where id='f1759000-0000-4000-8000-000000000001') left_behind;
commit;
