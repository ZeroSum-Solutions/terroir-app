-- Synthetic SQL-only fixture; caller owns transaction and rolls it back.
-- Auth triggers deliberately run; resulting legacy rows confer no stock authority.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
select ('f1531000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'authenticated','authenticated',
 'stock-'||i||'@example.test','{}','{"restaurant_name":"Synthetic stock legacy"}',now(),now() from generate_series(1,5) i;
insert into public.actors(id,auth_user_id)
select ('f1532000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,('f1531000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from generate_series(1,5) i;
insert into public.operating_groups(id,name) values('f1533000-0000-4000-8000-000000000001','Synthetic stock group');
insert into public.tenants(id,kind,name) values
 ('f1534000-0000-4000-8000-000000000001','business','Synthetic stock A'),
 ('f1534000-0000-4000-8000-000000000002','business','Synthetic stock B');
insert into public.businesses(id,group_id) select id,'f1533000-0000-4000-8000-000000000001' from public.tenants where id in
 ('f1534000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000002');
insert into public.venues(id,business_id,name) values
 ('f1535000-0000-4000-8000-000000000001','f1534000-0000-4000-8000-000000000001','Stock A1'),
 ('f1535000-0000-4000-8000-000000000002','f1534000-0000-4000-8000-000000000001','Stock A2'),
 ('f1535000-0000-4000-8000-000000000003','f1534000-0000-4000-8000-000000000002','Stock B1');
-- 1 full write+cost, 2 costless receiver, 3 correct-only, 4 read-only, 5 legacy-only.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,
 can_view_catalog,view_cost,can_receive,can_correct,enter_cost,granted_by_actor_id)
select ('f1536000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,('f1532000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
 'f1534000-0000-4000-8000-000000000001','business','venue','f1535000-0000-4000-8000-000000000001','staff',
 true,i=1,i in(1,2),i in(1,3),i=1,'f1532000-0000-4000-8000-000000000001' from generate_series(1,4) i;
insert into public.pilot_producers(id,canonical_key,source_system,source_id,name)
 values('f1537000-0000-4000-8000-000000000001','stock-fixture/producer','synthetic','stock-fixture/producer','Synthetic producer');
insert into public.pilot_wines(id,producer_id,canonical_key,source_system,source_id,name)
 values('f1537100-0000-4000-8000-000000000001','f1537000-0000-4000-8000-000000000001','stock-fixture/wine','synthetic','stock-fixture/wine','Synthetic wine');
insert into public.pilot_releases(id,wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year)
select ('f1537200-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'f1537100-0000-4000-8000-000000000001',
 'stock-fixture/release-'||i,'synthetic','stock-fixture/release-'||i,
 case i when 1 then 'unknown' when 2 then 'non_vintage' else 'year' end,case when i=3 then 2020 end from generate_series(1,3) i;
insert into public.pilot_packages(id,release_id,canonical_key,source_system,source_id,package_kind,volume_ml)
select ('f1537300-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,('f1537200-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
 'stock-fixture/package-'||i,'synthetic','stock-fixture/package-'||i,'bottle',case i when 1 then 375 when 2 then 750 else 1500 end from generate_series(1,3) i;
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by)
select ('f1537400-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,('f1537300-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
 'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','synthetic','Synthetic approval',
 'f1531000-0000-4000-8000-000000000001' from generate_series(1,3) i;
