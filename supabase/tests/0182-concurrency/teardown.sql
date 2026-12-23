-- Removes the rows the fixture and the schedules made. It never takes ownership from a grant or a membership:
--  * accounts: the three fixed ids with their fixed email addresses, all three or none;
--  * restaurants of the older screens: the id each account recorded in fixture.sql, with the name given there;
--  * businesses and their venues: the stored answers to the two fixed setup keys of accounts 1 and 2, and only when the
--    business, its group and its venue have the names given in fixture.sql and create-own.sql.
-- Then it looks at every foreign key that points at these rows. One row that is not part of the fixture stops it with
-- RACE_0182_LINKED_ELSEWHERE, and nothing is deleted. A link kept in a column without a foreign key is not seen.
-- Safe to run when there is nothing to remove.
begin;
create temporary table t_0182_users on commit drop as select u.id,right(u.id::text,1)::integer n,u.email,u.raw_app_meta_data->>'race_0182_restaurant' older from auth.users u where u.id in
 ('f1829000-0000-4000-8000-000000000001','f1829000-0000-4000-8000-000000000002','f1829000-0000-4000-8000-000000000003') for update;
create temporary table t_0182_actors on commit drop as select a.id,u.n from public.actors a join t_0182_users u on u.id=a.auth_user_id for update of a;
create temporary table t_0182_setup on commit drop as select r.business_id id,(r.result->>'venueId')::uuid venue_id,
 case a.n when 1 then 'Race 0182 Bistro' else 'Race 0182 Second' end name,case a.n when 1 then 'Race room' else 'Second room' end venue_name from public.pilot_setup_requests r join t_0182_actors a on a.id=r.actor_id
 where r.kind='create_restaurant' and (a.n,r.request_key) in ((1,'f1829000-0000-4000-8000-0000000000aa'::uuid),(2,'f1829000-0000-4000-8000-0000000000ab'::uuid));
create temporary table t_0182_groups on commit drop as select group_id id from public.businesses where id in (select id from t_0182_setup);
create temporary table t_0182_older on commit drop as select r.id,u.id user_id from t_0182_users u join public.restaurants r on r.id=u.older::uuid and r.name='Race 0182 older '||u.n for update of r;
-- Locked before the look at the foreign keys, so no session can link to these rows between the look and the deletes.
select 1 from public.tenants where id in (select id from t_0182_setup) for update;
select 1 from public.businesses where id in (select id from t_0182_setup) for update;
select 1 from public.venues where business_id in (select id from t_0182_setup) for update;
select 1 from public.operating_groups where id in (select id from t_0182_groups) for update;
select 1 from public.custody_locations where tenant_id in (select id from t_0182_setup) for update;
select 1 from public.scope_grants where tenant_id in (select id from t_0182_setup) for update;
do $$
declare fk record;expected text;found bigint;
begin
 if (select count(*) from t_0182_users) not in (0,3) or exists(select 1 from t_0182_users where email is distinct from 'race-0182-'||n||'@example.test')
 or exists(select 1 from auth.users where email like 'race-0182-%@example.test' and id not in (select id from t_0182_users)) then
  raise exception 'RACE_0182_ACCOUNTS_NOT_THE_FIXTURE';end if;
 if (select count(*) from t_0182_older)<>(select count(*) from t_0182_users) then raise exception 'RACE_0182_RESTAURANT_NOT_RECORDED';end if;
 if exists(select 1 from t_0182_setup s left join public.tenants t on t.id=s.id left join public.businesses b on b.id=s.id left join public.operating_groups g on g.id=b.group_id
  left join public.venues v on v.id=s.venue_id and v.business_id=s.id
  where t.name is distinct from s.name or g.name is distinct from s.name or v.name is distinct from s.venue_name) then
  raise exception 'RACE_0182_LINKED_ELSEWHERE: a business under a fixed setup key does not have the names of the fixture. Nothing was deleted.';end if;
 for fk in select c.conrelid::regclass::text source,a.attname source_column,t.target,t.ids
  from (values ('auth.users','select id from t_0182_users'),('public.actors','select id from t_0182_actors'),('public.restaurants','select id from t_0182_older'),
   ('public.tenants','select id from t_0182_setup'),('public.businesses','select id from t_0182_setup'),('public.venues','select id from public.venues where business_id in (select id from t_0182_setup)'),
   ('public.operating_groups','select id from t_0182_groups'),('public.custody_locations','select id from public.custody_locations where tenant_id in (select id from t_0182_setup)'),
   ('public.scope_grants','select id from public.scope_grants where tenant_id in (select id from t_0182_setup)')) t(target,ids)
  join pg_constraint c on c.contype='f' and c.confrelid=t.target::regclass
  cross join lateral unnest(c.conkey,c.confkey) k(source_no,target_no)
  join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.source_no
  join pg_attribute b on b.attrelid=c.confrelid and b.attnum=k.target_no and b.attname='id'
 loop
  -- The rows of the fixture itself, by table. In every other table one row is too many.
  expected:=case fk.source::regclass
   when 'public.actors'::regclass then 'x.id in (select id from t_0182_actors)'
   when 'public.memberships'::regclass then '(x.user_id,x.restaurant_id) in (select user_id,id from t_0182_older)'
   when 'public.reason_codes'::regclass then 'x.restaurant_id in (select id from t_0182_older)'
   when 'public.businesses'::regclass then 'x.id in (select id from t_0182_setup)'
   when 'public.venues'::regclass then '(x.business_id,x.id) in (select id,venue_id from t_0182_setup)'
   when 'public.custody_locations'::regclass then '(x.tenant_id,x.venue_id) in (select id,venue_id from t_0182_setup) and x.kind=''venue'' and x.parent_location_id is null'
   when 'public.scope_grants'::regclass then 'x.tenant_id in (select id from t_0182_setup) and x.actor_id in (select id from t_0182_actors) and x.granted_by_actor_id in (select id from t_0182_actors)'
   when 'public.pilot_setup_requests'::regclass then 'x.actor_id in (select id from t_0182_actors) and x.kind=''create_restaurant'' and x.business_id in (select id from t_0182_setup)'
   else 'false' end;
  execute format('select count(*) from %s x where x.%I in (%s) and (%s) is not true',fk.source,fk.source_column,fk.ids,expected) into found;
  if found>0 then raise exception 'RACE_0182_LINKED_ELSEWHERE: % row(s) of %.% point at % and are not the fixture''s. Nothing was deleted.',found,fk.source,fk.source_column,fk.target;end if;
 end loop;
end $$;
delete from public.pilot_setup_requests where business_id in (select id from t_0182_setup);
delete from public.scope_grants where tenant_id in (select id from t_0182_setup);
delete from public.custody_locations where tenant_id in (select id from t_0182_setup);
delete from public.venues where business_id in (select id from t_0182_setup);
delete from public.businesses where id in (select id from t_0182_setup);
delete from public.tenants where id in (select id from t_0182_setup);
delete from public.operating_groups where id in (select id from t_0182_groups);
delete from public.actors where id in (select id from t_0182_actors);
delete from public.restaurants where id in (select id from t_0182_older);
delete from auth.users where id in (select id from t_0182_users);
select 'left_behind '||((select count(*) from public.tenants where id in (select id from t_0182_setup))
 +(select count(*) from public.operating_groups where id in (select id from t_0182_groups))
 +(select count(*) from public.actors where id in (select id from t_0182_actors))
 +(select count(*) from public.restaurants where id in (select id from t_0182_older))
 +(select count(*) from auth.users where id in (select id from t_0182_users))) answer;
commit;
