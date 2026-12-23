-- Removes every row the fixture and the schedules made, and nothing else. Safe to run when there is nothing to remove.
begin;
create temporary table t_0182_users on commit drop as select id from auth.users where id in
 ('f1829000-0000-4000-8000-000000000001','f1829000-0000-4000-8000-000000000002','f1829000-0000-4000-8000-000000000003');
create temporary table t_0182_actors on commit drop as select id from public.actors where auth_user_id in (select id from t_0182_users);
create temporary table t_0182 on commit drop as select distinct tenant_id id from public.scope_grants where actor_id in (select id from t_0182_actors);
create temporary table t_0182_groups on commit drop as select group_id id from public.businesses where id in (select id from t_0182);
-- The sign-up trigger (0001, 0053) gives every account a restaurant of the older screens.
create temporary table t_0182_older on commit drop as select restaurant_id id from public.memberships where user_id in (select id from t_0182_users);
delete from public.pilot_setup_requests where business_id in (select id from t_0182);
delete from public.scope_grants where tenant_id in (select id from t_0182);
delete from public.custody_locations where tenant_id in (select id from t_0182) and parent_location_id is not null;
delete from public.custody_locations where tenant_id in (select id from t_0182);
delete from public.venues where business_id in (select id from t_0182);
delete from public.businesses where id in (select id from t_0182);
delete from public.tenants where id in (select id from t_0182);
delete from public.operating_groups where id in (select id from t_0182_groups);
delete from public.actors where id in (select id from t_0182_actors);
delete from public.restaurants where id in (select id from t_0182_older);
delete from auth.users where id in (select id from t_0182_users);
select 'left_behind '||((select count(*) from public.tenants where id in (select id from t_0182))
 +(select count(*) from public.operating_groups where id in (select id from t_0182_groups))
 +(select count(*) from public.actors where id in (select id from t_0182_actors))
 +(select count(*) from public.restaurants where id in (select id from t_0182_older))
 +(select count(*) from auth.users where email like 'race-0182-%@example.test')) answer;
commit;
