-- 0185 wine list guards. Run as postgres against the bootstrapped candidate; rollback-only. Synthetic data only.
-- Every call here is one that a signed-in member can send past the server code, so each check must hold in the database.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.user_id(i integer) returns uuid language sql immutable as $$ select ('f1841000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1842000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.user_id(i),'role','authenticated')::text,true) $$;
-- 1 owner, 2 server.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,email_confirmed_at)
select pg_temp.user_id(i),'authenticated','authenticated','guard-'||i||'@example.test','{}','{}',now(),now(),now() from generate_series(1,2) i;
create temporary table s_ids(name text primary key,id uuid not null);
create temporary table s_results(name text primary key,r jsonb not null);
grant all on s_ids,s_results to authenticated;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select id from s_ids where name=p $$;
create function pg_temp.r(p text) returns jsonb language sql stable as $$ select r from s_results where name=p $$;
create function pg_temp.wine(p_wine text) returns jsonb language sql immutable as $$
 select jsonb_build_object('producer','Guard Estate','wine',p_wine,'vintageKind','year','vintageYear',2020,'volumeMl',750) $$;
create function pg_temp.line(p_approval text,p_pour integer,p_newest uuid,p_current uuid,p_amount text,p_starts text) returns jsonb language sql stable as $$
 select jsonb_build_object('approvalId',pg_temp.id(p_approval),'serving',case when p_pour is null then 'bottle' else 'glass' end,'pourMl',p_pour,'expectedPriceId',p_newest,'expectedCurrentPriceId',p_current,
  'amountMinor',p_amount,'taxBasis',case when p_amount is not null then 'before_tax' end,'startsAt',p_starts) $$;
create function pg_temp.save(k integer,p_zone text,p_line jsonb) returns jsonb language sql as $$
 select public.pilot_set_wine_prices(pg_temp.key(k),pg_temp.id('business'),pg_temp.id('venue'),'EUR',p_zone,jsonb_build_array(p_line)) $$;
create function pg_temp.read(p_off boolean) returns jsonb language sql as $$
 select public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),array[pg_temp.id('alpha-package'),pg_temp.id('beta-package')],p_off)->'prices' $$;
create function pg_temp.glass(p_pour integer) returns jsonb language sql as $$
 select x.value from jsonb_array_elements(pg_temp.read(false)) x where (x.value->>'pourMl')::integer=p_pour $$;
create function pg_temp.replace_with(k integer,p_old text,p_wine jsonb,p_target jsonb) returns jsonb language sql as $$
 select public.pilot_list_replace(pg_temp.key(k),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id(p_old),p_wine,p_target) $$;
create function pg_temp.page(p_view text,p_after uuid) returns jsonb language sql as $$
 select public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('venue'),p_view,'',p_after,50) $$;
create function pg_temp.names(p jsonb) returns text[] language sql immutable as $$ select array(select w.value->>'wine' from jsonb_array_elements(p->'wines') w order by 1) $$;
create function pg_temp.price_of(p_name text) returns text language sql as $$
 select public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),array[pg_temp.id(p_name||'-package')],false)#>>'{prices,0,current,amountMinor}' $$;
create function pg_temp.local_time(p interval) returns text language sql as $$ select to_char(date_trunc('day',(clock_timestamp()+p) at time zone 'Europe/Paris')+interval '12 hours','YYYY-MM-DD"T"HH24:MI') $$;

set local role authenticated;
select pg_temp.as_user(1);
insert into s_results select 'create',public.pilot_setup_create_restaurant(pg_temp.key(1),'Guard Bistro','Dining room',null);
insert into s_ids select 'business',(pg_temp.r('create')->>'businessId')::uuid;
insert into s_ids select 'venue',(pg_temp.r('create')->>'venueId')::uuid;
insert into s_results select 'wines',public.pilot_setup_add_wines(pg_temp.key(2),pg_temp.id('business'),pg_temp.id('venue'),
 jsonb_build_array(pg_temp.wine('Alpha'),pg_temp.wine('Beta'),pg_temp.wine('Gamma'),pg_temp.wine('Delta')));
insert into s_ids select lower(w.value->>'wine'),(w.value->>'approvalId')::uuid from jsonb_array_elements(pg_temp.r('wines')->'wines') w;
insert into s_ids select lower(w.value->>'wine')||'-package',(w.value->>'packageId')::uuid from jsonb_array_elements(pg_temp.r('wines')->'wines') w;
select public.pilot_team_set_access(pg_temp.id('business'),pg_temp.id('venue'),'guard-2@example.test','server');
select public.pilot_setup_save_venue_settings(pg_temp.key(3),pg_temp.id('business'),pg_temp.id('venue'),0,'{"timeZone":"Europe/Paris","dayStartHour":null,"currency":"EUR"}');

-- No unguarded version is left, and the new ones are for signed-in people only.
select ok(to_regprocedure(f) is null,f||' is gone') from unnest(array['public.pilot_read_wine_prices(uuid,uuid,uuid[])','public.pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb)',
 'public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb)']) f;
select is((select array_agg(p.proname::text order by p.proname) from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('pilot_read_wine_prices','pilot_set_wine_prices','pilot_list_replace','pilot_read_wine_list')),
 array['pilot_list_replace','pilot_read_wine_list','pilot_read_wine_prices','pilot_set_wine_prices'],'each has one version');
select ok(p.prosecdef and coalesce(p.proconfig,'{}')@>array['search_path=""'] and has_function_privilege('authenticated',p.oid,'EXECUTE') and not has_function_privilege('anon',p.oid,'EXECUTE')
  and not has_function_privilege('service_role',p.oid,'EXECUTE'),f||' is for signed-in people only')
 from unnest(array['public.pilot_read_wine_prices(uuid,uuid,uuid[],boolean)','public.pilot_set_wine_prices(uuid,uuid,uuid,text,text,jsonb)','public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb,jsonb)']) f
 join pg_proc p on p.oid=f::regprocedure;

-- 1. Prices of a wine off the list.
insert into s_ids select 'alpha-price',(pg_temp.save(10,null,pg_temp.line('alpha',null,null,null,'4800',null))#>>'{lines,0,priceId}')::uuid;
select pg_temp.as_user(2);
select is(pg_temp.read(false)#>>'{0,current,amountMinor}','4800','a server reads the price of a listed wine');
select throws_ok($$select pg_temp.read(true)$$,'42501','SETUP_NOT_OWNER','but may not ask for wines off the list, not even while there are none');
select throws_ok($$select public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),array[]::uuid[],true)$$,'42501','SETUP_NOT_OWNER','nor with no wine named');
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.read(null)$$,'22023','SETUP_REQUEST_INVALID','the question must be answered yes or no');
select throws_ok(format($$select public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),%s,false)$$,c.ids),'22023','SETUP_REQUEST_INVALID',c.label) from (values
 ('array[array[pg_temp.id(''alpha-package'')],array[pg_temp.id(''beta-package'')]]','a list of lists is refused in the same words'),
 ('array[pg_temp.id(''alpha-package''),null]','and so is an empty place in the list'),('null','and no list')) c(ids,label);
select is(public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),array[]::uuid[],false)->'canEdit','true'::jsonb,'an empty list is a question about the caller');
select is(public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),array[]::uuid[],false)->>'readAt',
 to_char(statement_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'prices are read at the moment the request began');
insert into s_results select 'remove',public.pilot_list_remove(pg_temp.key(11),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('alpha'));
select is(pg_temp.read(false),'[]'::jsonb,'a removed wine has no price now, for an owner either');
select is(pg_temp.read(true)#>>'{0,current,amountMinor}','4800','an owner who asks gets the price it would have if it went back');
select pg_temp.as_user(2);
select is(pg_temp.read(false),'[]'::jsonb,'a server gets nothing about it');
select throws_ok($$select pg_temp.read(true)$$,'42501','SETUP_NOT_OWNER','and is refused its history');
select pg_temp.as_user(1);
insert into s_ids select 'alpha-again',(public.pilot_list_put_back(pg_temp.key(12),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('alpha'))->>'approvalId')::uuid;
select is(pg_temp.read(false)#>>'{0,current,amountMinor}','4800','put back, it has its price again');
reset role;
update public.pilot_catalog_approvals set effective_from=current_date-10,effective_to=current_date-1 where id=pg_temp.id('alpha-again');
set local role authenticated;
select is(pg_temp.read(false),'[]'::jsonb,'an approval that ended by its date is off the list as well');
select is(pg_temp.names(pg_temp.page('removed',null)),array['Alpha'],'it is in the removed view');
select ok(pg_temp.page('removed',null)#>>'{wines,0,removedAt}' is not null,'with the day it ended');
insert into s_ids select 'alpha-third',(public.pilot_list_put_back(pg_temp.key(13),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('alpha-again'))->>'approvalId')::uuid;
select is(pg_temp.read(false)#>>'{0,current,amountMinor}','4800','and can be put back');

-- 2. The price in force. Rows as they are after a planned price has started: the newest row is the same as before.
reset role;
create function pg_temp.versions(p_pour integer,p_versions integer[]) returns void language plpgsql as $$
declare n integer;prior uuid;latest uuid;
begin
 for n in 1..array_length(p_versions,1) loop
  insert into public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_ml,ordinal,previous_price_id,amount_minor,currency,tax_basis,effective_from,created_at,actor_id,request_key)
   select pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('beta-package'),'glass',p_pour,n,prior,n*100,'EUR','before_tax',
    now()+p_versions[n][2]*interval '1 day',now()+p_versions[n][1]*interval '1 day',a.id,gen_random_uuid() from public.actors a where a.auth_user_id=pg_temp.user_id(1) returning id into latest;
  insert into s_ids values('g'||p_pour||'-'||n,latest);prior:=latest;
 end loop;
end $$;
select pg_temp.versions(101,array[[-3,-3],[-2,-1]]);
select pg_temp.versions(102,array[[-3,-3],[-2,9]]);
set local role authenticated;
select throws_ok($$select pg_temp.save(20,null,pg_temp.line('beta',101,pg_temp.id('g101-2'),pg_temp.id('g101-1'),'900',null))$$,'PT409','LIST_PRICE_STALE','a planned price that started since the person looked is not overwritten');
select throws_ok($$select pg_temp.save(20,null,pg_temp.line('beta',101,pg_temp.id('g101-2'),null,'900',null))$$,'PT409','LIST_PRICE_STALE','nor by a page that saw no price');
select is(pg_temp.glass(101)#>>'{current,amountMinor}','200','it is still the price');
insert into s_results select 'line20',pg_temp.line('beta',101,pg_temp.id('g101-2'),pg_temp.id('g101-2'),'900',null);
insert into s_results select 'save20',pg_temp.save(20,null,pg_temp.r('line20'));
select is(pg_temp.r('save20')#>>'{lines,0,outcome}','saved','a page that saw it may change it');
insert into s_ids select 'g101-3',(pg_temp.r('save20')#>>'{lines,0,priceId}')::uuid;
insert into s_results select 'save21',pg_temp.save(21,null,pg_temp.line('beta',101,pg_temp.id('g101-3'),pg_temp.id('g101-3'),'950',null));
select is(pg_temp.save(20,null,pg_temp.r('line20')),pg_temp.r('save20')||'{"replayed":true}'::jsonb,'the stored answer comes before every check, also when the price has moved on');
select throws_ok($$select pg_temp.save(22,null,pg_temp.line('beta',101,(pg_temp.r('save21')#>>'{lines,0,priceId}')::uuid,null,'1',null)-'expectedCurrentPriceId')$$,'22023','SETUP_REQUEST_INVALID','a line without the price in force is refused');
select throws_ok($$select pg_temp.save(22,null,pg_temp.line('beta',101,null,null,'1',null)||'{"expectedCurrentPriceId":"x"}')$$,'22023','SETUP_REQUEST_INVALID','and so is one that names no price at all');

-- The time zone the person saw.
insert into s_results select 'line23',pg_temp.line('beta',103,null,null,'700',pg_temp.local_time('5 days'));
select throws_ok($$select pg_temp.save(23,'America/New_York',pg_temp.r('line23'))$$,'PT409','LIST_TIME_ZONE_CHANGED','a later start read in another time zone is refused');
select throws_ok($$select pg_temp.save(23,null,pg_temp.r('line23'))$$,'22023','SETUP_REQUEST_INVALID','a later start without a time zone is refused');
select throws_ok($$select pg_temp.save(23,'',pg_temp.r('line23'))$$,'22023','SETUP_REQUEST_INVALID','and so is an empty one');
select is(pg_temp.save(23,'Europe/Paris',pg_temp.r('line23'))#>>'{lines,0,outcome}','saved','the time zone of the venue is taken');
select is((pg_temp.save(23,'Europe/Paris',pg_temp.r('line23'))->>'replayed')::boolean,true,'and the same save replays');
select throws_ok($$select pg_temp.save(23,'America/New_York',pg_temp.r('line23'))$$,'23505','SETUP_KEY_CONFLICT','the time zone is part of the stored request');
select is(pg_temp.save(24,'America/New_York',pg_temp.line('beta',104,null,null,'700',null))#>>'{lines,0,outcome}','saved','a price from now needs no time zone');

-- An hour that happens twice, and one that does not happen.
select throws_ok($$select pg_temp.save(25,'Europe/Paris',pg_temp.line('beta',105,null,null,'700','2027-10-31T02:30'))$$,'22023','LIST_START_REPEATED','an hour that happens twice is refused');
reset role;
select throws_ok($$select list_internal.venue_instant('2027-10-31T02:00','Europe/Paris')$$,'22023','LIST_START_REPEATED','from its first minute');
select is(list_internal.venue_instant('2027-10-31T01:59','Europe/Paris'),'2027-10-30T23:59:00Z'::timestamptz,'the minute before happens once');
select is(list_internal.venue_instant('2027-10-31T03:00','Europe/Paris'),'2027-10-31T02:00:00Z'::timestamptz,'and so does the hour after');
select throws_ok($$select list_internal.venue_instant('2027-04-04T01:45','Australia/Lord_Howe')$$,'22023','LIST_START_REPEATED','clocks that go back half an hour repeat half an hour');
select throws_ok($$select list_internal.venue_instant('2027-03-28T02:30','Europe/Paris')$$,'22023','LIST_START_INVALID','an hour the clocks skip is no time');
set local role authenticated;

-- One planned change per price. Glass 102 costs 100 now and 200 in nine days.
select throws_ok($$select pg_temp.save(30,'Europe/Paris',pg_temp.line('beta',102,pg_temp.id('g102-2'),pg_temp.id('g102-1'),'300',pg_temp.local_time('20 days')))$$,'PT409','LIST_PLAN_WAITING','a second plan behind the first is refused');
insert into s_ids select 'g102-3',(pg_temp.save(31,'Europe/Paris',pg_temp.line('beta',102,pg_temp.id('g102-2'),pg_temp.id('g102-1'),'300',pg_temp.local_time('5 days')))#>>'{lines,0,priceId}')::uuid;
select is(pg_temp.glass(102)#>>'{next,amountMinor}','300','an earlier start takes the place of the plan');
select throws_ok($$select pg_temp.save(32,'Europe/Paris',pg_temp.line('beta',102,pg_temp.id('g102-3'),pg_temp.id('g102-1'),'300',pg_temp.local_time('5 days')))$$,'PT409','LIST_PLAN_SAME','the same plan again is refused');
insert into s_ids select 'g102-4',(pg_temp.save(33,'Europe/Paris',pg_temp.line('beta',102,pg_temp.id('g102-3'),pg_temp.id('g102-1'),'5500',pg_temp.local_time('5 days')))#>>'{lines,0,priceId}')::uuid;
select is(pg_temp.glass(102)#>>'{next,amountMinor}','5500','another amount at the same moment is not');
insert into s_ids select 'g102-5',(pg_temp.save(34,'Europe/Paris',pg_temp.line('beta',102,pg_temp.id('g102-4'),pg_temp.id('g102-1'),null,pg_temp.local_time('5 days')))#>>'{lines,0,priceId}')::uuid;
select throws_ok($$select pg_temp.save(35,'Europe/Paris',pg_temp.line('beta',102,pg_temp.id('g102-5'),pg_temp.id('g102-1'),null,pg_temp.local_time('5 days')))$$,'PT409','LIST_PLAN_SAME','nor is the same planned end taken twice');
insert into s_ids select 'g102-6',(pg_temp.save(36,'Europe/Paris',pg_temp.line('beta',102,pg_temp.id('g102-5'),pg_temp.id('g102-1'),'5500',pg_temp.local_time('5 days')))#>>'{lines,0,priceId}')::uuid;
select is(pg_temp.save(37,null,pg_temp.line('beta',102,pg_temp.id('g102-6'),pg_temp.id('g102-1'),'5500',null))#>>'{lines,0,outcome}','saved','the planned amount from now is a save, not "unchanged"');
select is(pg_temp.glass(102)#>>'{current,amountMinor}','5500','it is in force');
select is(pg_temp.glass(102)->'next','null'::jsonb,'and the plan is gone');

-- 10000 versions of one price. The last one can be saved, sent again and kept; another change says why not.
reset role;
insert into public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_ml,ordinal,previous_price_id,amount_minor,currency,tax_basis,effective_from,created_at,actor_id,request_key)
 select x.owner_tenant_id,x.venue_id,x.package_id,x.serving,120,1,null,100,'EUR','before_tax',x.effective_from,x.created_at,x.actor_id,gen_random_uuid() from public.pilot_wine_prices x where x.id=pg_temp.id('g101-1');
insert into s_ids select 'g120-first',id from public.pilot_wine_prices where package_id=pg_temp.id('beta-package') and pour_ml=120;
insert into public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_ml,ordinal,previous_price_id,amount_minor,currency,tax_basis,effective_from,created_at,actor_id,request_key)
 select owner_tenant_id,venue_id,package_id,serving,pour_ml,9999,id,amount_minor,currency,tax_basis,effective_from,created_at,actor_id,gen_random_uuid() from public.pilot_wine_prices where id=pg_temp.id('g120-first');
insert into s_ids select 'g120-9999',id from public.pilot_wine_prices where previous_price_id=pg_temp.id('g120-first');
set local role authenticated;
insert into s_results select 'line38',pg_temp.line('beta',120,pg_temp.id('g120-9999'),pg_temp.id('g120-9999'),'200',null);
insert into s_results select 'save38',pg_temp.save(38,null,pg_temp.r('line38'));
insert into s_ids select 'g120-10000',(pg_temp.r('save38')#>>'{lines,0,priceId}')::uuid;
select is(pg_temp.r('save38')#>>'{lines,0,outcome}','saved','the ten thousandth version is saved');
select throws_ok($$select pg_temp.save(39,null,pg_temp.line('beta',120,pg_temp.id('g120-10000'),pg_temp.id('g120-10000'),'300',null))$$,'55000','LIST_PRICE_LIMIT','the next one is refused in words of its own');
select is(pg_temp.save(39,null,pg_temp.line('beta',120,pg_temp.id('g120-10000'),pg_temp.id('g120-10000'),'200',null))#>>'{lines,0,outcome}','unchanged','the same price again is still no change');
select is(pg_temp.save(38,null,pg_temp.r('line38')),pg_temp.r('save38')||'{"replayed":true}'::jsonb,'and the last save still replays');

-- Bottles only. An imported catalog has kegs, and wines nobody here typed.
reset role;
create function pg_temp.imported(p_name text,p_wine text,p_kind text,p_ml integer,p_producer text default 'Guard  Estate') returns void language plpgsql as $$
declare source text:=pg_temp.id('business')::text||':'||p_name;p uuid;w uuid;r uuid;k uuid;a uuid;
begin
 insert into public.pilot_producers(canonical_key,source_system,source_id,name) values('import/'||source,'synthetic_import',source,p_producer) returning id into p;
 insert into public.pilot_wines(producer_id,canonical_key,source_system,source_id,name) values(p,'import/'||source,'synthetic_import',source,p_wine) returning id into w;
 insert into public.pilot_releases(wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year) values(w,'import/'||source,'synthetic_import',source,'year',2020) returning id into r;
 insert into public.pilot_packages(release_id,canonical_key,source_system,source_id,package_kind,volume_ml) values(r,'import/'||source,'synthetic_import',source,p_kind,p_ml) returning id into k;
 insert into public.pilot_catalog_approvals(package_id,business_id,venue_id,source_system,source_ref,approved_by)
  values(k,pg_temp.id('business'),pg_temp.id('venue'),'synthetic_import','Synthetic',pg_temp.user_id(1)) returning id into a;
 insert into s_ids values(p_name,a),(p_name||'-package',k);
end $$;
select pg_temp.imported('keg','House Red','keg',20000);
select pg_temp.imported('import','Imported Rouge','bottle',750);
select pg_temp.imported('import-off','Imported Blanc','bottle',750);
select pg_temp.imported('sigma','Οίνοσ','bottle',750);
select pg_temp.imported('spaced','Two'||chr(160)||'Words','bottle',750);
select pg_temp.imported('dashed','Cuvée-Rouge No1','bottle',750);
select pg_temp.imported('dashed-off','L’Été','bottle',750);
select pg_temp.imported('plain','Chateau Vieux','bottle',750);
select pg_temp.imported('apart',normalize('Épine Dorée',NFD),'bottle',750);
select pg_temp.imported('joined',normalize('Rosé Pâle',NFC),'bottle',750);
select pg_temp.imported('tabbed',chr(9)||'Tabbed','bottle',750);
select pg_temp.imported('wide',chr(12288)||'Wide'||chr(8239)||'Name'||chr(160),'bottle',750);
select pg_temp.imported('house-apart','Blanc','bottle',750,normalize('Château Été',NFD));
select pg_temp.imported('house-joined','Gris','bottle',750,normalize('Château Été',NFC));
select pg_temp.imported('house-tabbed','Clairet','bottle',750,chr(9)||'Guard'||chr(160)||'House ');
create temporary table s_same(n integer,name text,wine jsonb,label text);
insert into s_same values
 (1,'apart',pg_temp.wine(normalize('Épine Dorée',NFC)),'a name with its accents in two pieces is not corrected into itself'),
 (2,'joined',pg_temp.wine(normalize('Rosé Pâle',NFD)),'nor the other way round'),
 (3,'house-apart',pg_temp.wine('Blanc')||jsonb_build_object('producer',normalize('Château Été',NFC)),'nor is a producer with its accents in two pieces'),
 (4,'house-joined',pg_temp.wine('Gris')||jsonb_build_object('producer',normalize('Château Été',NFD)),'nor one with them in one'),
 (5,'tabbed',pg_temp.wine('Tabbed'),'a tab in front of a name is no other name'),
 (6,'spaced',pg_temp.wine('Two Words'),'nor is a space that does not break'),
 (7,'wide',pg_temp.wine('wide name'),'nor any other kind, at either end'),
 (8,'house-tabbed',pg_temp.wine('Clairet')||'{"producer":"Guard House"}','and the same in the name of the producer');
grant select on s_same to authenticated;
create temporary table s_catalog as select (select count(*) from public.pilot_packages) packages,(select count(*) from public.pilot_catalog_approvals) approvals;
set local role authenticated;
select throws_ok($$select pg_temp.save(40,null,pg_temp.line('keg',null,null,null,'9000',null))$$,'55000','LIST_BOTTLE_ONLY','a keg has no bottle price');
select is(pg_temp.save(41,null,pg_temp.line('keg',150,null,null,'900',null))#>>'{lines,0,outcome}','saved','but it has a glass price');
select lives_ok($$select pg_temp.save(42,null,pg_temp.line('keg',null,null,null,null,null))$$,'and a bottle price it never should have had can be ended');

-- 3. Replacing: what the corrected wine was here, from every source.
insert into s_results select 'remove-import',public.pilot_list_remove(pg_temp.key(50),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('import-off'));
insert into s_results select 'remove-dashed',public.pilot_list_remove(pg_temp.key(55),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('dashed-off'));
select throws_ok(format($$select pg_temp.replace_with(51,'gamma',pg_temp.wine(%L),'{"state":"new"}')$$,c.wine),'PT409','LIST_TARGET_EXISTS',c.label) from (values
 ('Imported Rouge','an imported wine on the list is not listed a second time'),('imported  ROUGE','whatever the case and spaces'),('Imported Blanc','a removed one is not listed again past its removal'),
 ('Beta','nor is a wine somebody typed'),('οίνος','the two forms of a Greek letter are one name'),('ΟΊΝΟΣ','in capitals too'),('Two Words','and one kind of space is as good as another'),
 ('Cuvee Rouge No 1','accents, a dash and a digit next to a letter do not make another wine: Receiving could not tell the two apart'),('L Ete','nor past a removal'),
 ('Béta','nor against a wine somebody typed'),('Cuvée－Rouge No1','a full-width dash is a dash'),('（Cuvée） Rouge！ No1','so are full-width brackets'),
 ('Cuvée ★ Rouge 🍷 No1 €','and a symbol is no name')) c(wine,label);
select throws_ok($$select pg_temp.replace_with(51,'gamma',pg_temp.wine('House Red')||'{"volumeMl":20000}','{"state":"new"}')$$,'PT409','LIST_TARGET_EXISTS','nor does a bottle of the size of a keg that is here: Receiving does not see the difference');
select throws_ok($$select pg_temp.replace_with(51,'gamma',pg_temp.wine('Estate Beta')||'{"producer":"Guard"}','{"state":"new"}')$$,'PT409','LIST_TARGET_EXISTS','nor does moving a word from the producer to the wine');
reset role;
select is((select count(*)::integer from list_internal.targets(pg_temp.id('business'),pg_temp.id('venue'),c.wine,current_date)),c.found,c.label) from (values
 (pg_temp.wine('Cuvee Rouge No 1'),1,'the wine as it is here is found'),(pg_temp.wine('Cuvee Rouge No 1')||'{"vintageYear":2021}',0,'another vintage is another wine'),
 (pg_temp.wine('Cuvee Rouge No 1')||'{"volumeMl":1500}',0,'another size as well'),(pg_temp.wine('Cuvee Rouge No 2'),0,'and another number'),
 ((pg_temp.wine('Cuvee Rouge No 1')-'vintageYear')||'{"vintageKind":"unknown"}',0,'and a vintage nobody knows'),
 (pg_temp.wine('Κρασί'),0,'two names in Greek letters are two wines'),(pg_temp.wine('Ο ί ν ο σ'),0,'and so are other words of the same letters')) c(wine,found,label);
-- The name as Receiving makes it (answers.test.ts has the same cases for its side).
select is(list_internal.bottle_key(c.producer,c.wine,c.kind,c.year,750),c.answer,'a bottle reads as '||c.answer) from (values
 ('Domaine d’Été','Cuvée "No1"','year',2020,'domaine d ete cuvee no 1 2020 750 ml'),(' A&B ','3B1','non_vintage',null,'a b 3 b 1 nv 750 ml'),('X','Y','unknown',null,'x y unknown 750 ml'),
 ('Viña 1ª','Nº2－（Tinto）★🍷€','year',2020,'vina 1 n 2 tinto 2020 750 ml')) c(producer,wine,kind,year,answer);
set local role authenticated;
select throws_ok($$select pg_temp.replace_with(51,'gamma',pg_temp.wine('Imported Rouge'),jsonb_build_object('state','listed','approvalId',pg_temp.id('import')))$$,'PT409','LIST_TARGET_EXISTS','a target seen as it is says so');
select throws_ok($$select pg_temp.replace_with(51,'gamma',pg_temp.wine('Imported Blanc'),jsonb_build_object('state','removed','approvalId',pg_temp.id('import-off')))$$,'PT409','LIST_TARGET_EXISTS','a removed one as well');
select throws_ok(format($$select pg_temp.replace_with(51,'gamma',pg_temp.wine(%L),jsonb_build_object('state',%L,'approvalId',pg_temp.id(%L)))$$,c.wine,c.state,c.approval),'PT409','LIST_TARGET_CHANGED',c.label) from (values
 ('Imported Blanc','listed','import-off','a target removed since the person looked'),('Imported Rouge','listed','beta','another approval than the one they saw'),
 ('Never Here','listed','import','a target that is not here at all')) c(wine,state,approval,label);
select throws_ok(format($$select pg_temp.replace_with(51,'gamma',pg_temp.wine('Never Here'),%L)$$,bad),'22023','SETUP_REQUEST_INVALID','a target of '||bad||' is refused')
 from unnest(array['{}','[]','"new"','{"state":"gone"}','{"state":"new","approvalId":null}','{"state":"listed"}','{"state":"listed","approvalId":"x"}','{"state":"listed","approvalId":null}']) bad;
select throws_ok($$select pg_temp.replace_with(51,'gamma',pg_temp.wine('Never Here'),null)$$,'22023','SETUP_REQUEST_INVALID','and so is none');
select throws_ok($$select pg_temp.replace_with(51,'keg',pg_temp.wine('Never Here'),'{"state":"new"}')$$,'55000','LIST_BOTTLE_ONLY','a keg is not corrected into a bottle');
select throws_ok($$select pg_temp.replace_with(51,'import',pg_temp.wine('imported rouge'),'{"state":"new"}')$$,'22023','LIST_SAME_WINE','an imported wine is not replaced by itself');
-- An accent stored in one piece or in two is the same name. Taking it for another wine would leave the price behind.
-- So is another kind of space, or one at an end.
select pg_temp.save(70+n,null,pg_temp.line(name,null,null,null,(6000+n)::text,null)) from s_same order by n;
select throws_ok(format($$select pg_temp.replace_with(51,%L,%L,'{"state":"new"}')$$,name,wine),'22023','LIST_SAME_WINE',label) from s_same order by n;
select is(pg_temp.price_of(name),(6000+n)::text,name||' keeps its price') from s_same order by n;
select is((select count(*)::integer from jsonb_array_elements(pg_temp.page('listed',null)->'wines') w where w.value->>'wine'='Imported Rouge'),1,'the imported wine is listed once');
reset role;
select ok((select count(*) from public.pilot_packages)=c.packages and (select count(*) from public.pilot_catalog_approvals)=c.approvals,'no refused replacement left a wine or an approval') from s_catalog c;
set local role authenticated;
insert into s_results select 'replace',pg_temp.replace_with(52,'gamma',pg_temp.wine('Never Here'),'{"state":"new"}');
select is(pg_temp.r('replace')->>'outcome','added','a new wine is added');
select is(pg_temp.replace_with(52,'gamma',pg_temp.wine('Never Here'),'{"state":"new"}'),pg_temp.r('replace')||'{"replayed":true}'::jsonb,'sent again it is the same answer, although its target is listed now');
select throws_ok($$select pg_temp.replace_with(52,'gamma',pg_temp.wine('Never Here'),jsonb_build_object('state','listed','approvalId',pg_temp.r('replace')->>'approvalId'))$$,'23505','SETUP_KEY_CONFLICT','the target is part of the stored request');
select is(pg_temp.replace_with(53,'sigma',pg_temp.wine('Οίνος'),'{"state":"new"}')#>>'{replaced,wine}','Οίνοσ','a wrong last letter can still be corrected');
insert into s_results select 'accent',pg_temp.replace_with(54,'plain',pg_temp.wine('Château Vieux'),'{"state":"new"}');
select is(pg_temp.r('accent')#>>'{wine,wine}','Château Vieux','and so can the accents of the wine itself');
insert into s_ids select 'accented',(pg_temp.r('accent')->>'approvalId')::uuid;
select throws_ok($$select pg_temp.replace_with(58,'accented',pg_temp.wine('Chateau Vieux'),'{"state":"new"}')$$,'PT409','LIST_TARGET_EXISTS','the earlier spelling is put back, not made a second time');

-- A save that waited past midnight: what is on the list is asked for the day of the save, not the day the request began.
reset role;
update public.pilot_catalog_approvals set effective_to=current_date where id=pg_temp.id('keg');
select is((list_internal.lock_listed_on(pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('keg'),current_date)).id,pg_temp.id('keg'),'on its last day a wine is on the list');
select throws_ok($$select list_internal.lock_listed_on(pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('keg'),current_date+1)$$,'PT409','LIST_CHANGED','the day after it is not');
select throws_ok($$select list_internal.lock_listed_on(pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('gamma'),current_date)$$,'PT409','LIST_CHANGED','nor is a replaced wine on any day');
set local role authenticated;

-- 4. A page of the list that starts after a wine that is not on it.
select is(pg_temp.names(pg_temp.page('listed',pg_temp.id('beta-package'))) @> array['Never Here'],true,'an owner pages on from a listed wine');
select lives_ok($$select pg_temp.page('removed',pg_temp.id('gamma-package'))$$,'and from a removed one');
select pg_temp.as_user(2);
select lives_ok($$select pg_temp.page('listed',pg_temp.id('beta-package'))$$,'a server pages on from a listed wine');
select throws_ok(format($$select pg_temp.page('listed',%L)$$,c.package),'22023','SETUP_REQUEST_INVALID',c.label) from (values
 (pg_temp.id('gamma-package'),'a replaced wine answers a server'),(pg_temp.id('import-off-package'),'a removed one'),(pg_temp.key(999),'and one that was never here, all alike')) c(package,label);
select throws_ok(format($$select pg_temp.page('removed',%L)$$,c.package),'42501','SETUP_NOT_OWNER',c.label) from (values
 (pg_temp.id('gamma-package'),'the removed view is refused before the place is looked at'),(pg_temp.key(999),'whether or not it was ever here')) c(package,label);
reset role;

-- 5. A deleted or anonymous account. These are the list and price commands of the 0182 suite: they reach main here. Each is
-- run and undone while the account is normal, so a refusal later is about the account and never about the command.
select ok(exists(select 1 from pg_trigger where tgname='on_auth_account_unusable' and tgrelid='auth.users'::regclass),'0182 is installed: the cases below need it');
create temporary table s_calls(n integer generated always as identity,name text,call text,when_gone text,when_off text);
grant select on s_calls to authenticated;
insert into s_calls(name,call,when_gone,when_off) select c.name,c.call,'42501 SETUP_AUTH_REQUIRED','42501 SETUP_ACTOR_DISABLED' from (values
 ('take a wine off the list',$$select public.pilot_list_remove(pg_temp.key(60),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('delta'))$$),
 ('replace a wine on the list',$$select pg_temp.replace_with(61,'delta',pg_temp.wine('Also New'),'{"state":"new"}')$$),
 ('put a wine back on the list',$$select public.pilot_list_put_back(pg_temp.key(62),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('import-off'))$$),
 ('set a price',$$select pg_temp.save(63,null,pg_temp.line('delta',null,null,null,'4800',null))$$)) c(name,call);
insert into s_calls(name,call,when_gone,when_off) select c.name,c.call,'42501 LIST_DENIED','42501 LIST_DENIED' from (values
 ('read the wine list',$$select pg_temp.page('listed',null)$$),('read the removed wines',$$select pg_temp.page('removed',null)$$),
 ('read prices',$$select pg_temp.read(false)$$),('read prices of wines off the list',$$select pg_temp.read(true)$$)) c(name,call);
-- What a call answers. Whatever it did is undone.
create function pg_temp.try(p_call text) returns text language plpgsql as $$
begin
 execute p_call;
 raise exception using errcode='ZZ185',message='accepted';
exception when others then
 if sqlstate='ZZ185' then return 'accepted';end if;
 return sqlstate||' '||sqlerrm;
end $$;
set local role authenticated;
select pg_temp.as_user(1);
select is(pg_temp.try(call),'accepted','normal account: '||name) from s_calls order by n;
reset role;
update auth.users set deleted_at=now() where id=pg_temp.user_id(1);
set local role authenticated;
select is(pg_temp.try(call),when_gone,'deleted account: '||name) from s_calls order by n;
reset role;
update auth.users set deleted_at=null where id=pg_temp.user_id(1);
set local role authenticated;
select is(pg_temp.try(call),when_off,'restored account, its actor still off: '||name) from s_calls order by n;
reset role;
update public.actors set disabled_at=null where auth_user_id=pg_temp.user_id(1);
set local role authenticated;
select is(pg_temp.try(call),'accepted','turned on again by an administrator: '||name) from s_calls order by n;
reset role;
update auth.users set is_anonymous=true where id=pg_temp.user_id(1);
set local role authenticated;
select is(pg_temp.try(call),when_gone,'anonymous account: '||name) from s_calls order by n;
reset role;

-- What a save is checked against is read after the lock. Comments are taken out first.
create function pg_temp.source(f text) returns text language sql stable as $$ select regexp_replace(prosrc,'[-]{2}[^\n]*','','g') from pg_proc where oid=f::regprocedure $$;
select ok(pg_temp.source('public.pilot_set_wine_prices(uuid,uuid,uuid,text,text,jsonb)') ~ 'list_internal\.begin_write\(.*list_internal\.venue_terms\(.*at_time:=clock_timestamp\(\).*list_internal\.lock_listed_on\([^;]*at_time::date\).*in_force:=.*into planned .*insert into public\.pilot_wine_prices',
 'a price save reads the time zone, the moment, the price in force and the plan under the lock');
select ok(pg_temp.source('public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb,jsonb)') ~ 'list_internal\.begin_write\(.*at_time:=clock_timestamp\(\).*list_internal\.lock_listed_on\([^;]*at_time::date\).*list_internal\.targets\([^;]*at_time::date\).*public\.pilot_setup_add_wines\(',
 'a replacement looks for its target under the lock');
select ok(pg_temp.source('public.pilot_read_wine_prices(uuid,uuid,uuid[],boolean)') ~ 'statement_timestamp' and pg_temp.source('public.pilot_read_wine_prices(uuid,uuid,uuid[],boolean)') !~ 'clock_timestamp',
 'one read of prices has one moment, as a stable function must');
select ok(pg_temp.source(f) ~ 'statement_timestamp\(\)' and pg_temp.source(f) !~ 'current_date|now\(\)',f||' takes the day of an approval from the statement too, not from the start of the transaction')
 from unnest(array['public.pilot_read_wine_list(uuid,uuid,text,text,uuid,integer)','public.pilot_read_wine_prices(uuid,uuid,uuid[],boolean)']) f;
select ok(coalesce(p.proconfig,'{}')@>array['search_path=""'] and not has_function_privilege('anon',p.oid,'EXECUTE') and not has_function_privilege('authenticated',p.oid,'EXECUTE')
  and not has_function_privilege('service_role',p.oid,'EXECUTE'),f||' has an empty search path and no caller from outside')
 from unnest(array['list_internal.target_valid(jsonb)','list_internal.same_name(text)','list_internal.bottle_key(text,text,text,integer,integer)','list_internal.targets(uuid,uuid,jsonb,date)','list_internal.lock_listed_on(uuid,uuid,uuid,date)']) f join pg_proc p on p.oid=f::regprocedure;

-- The row guard of supabase/migrations/down/0185_wine_list_guards.down.sql, word for word (compared in scripts/db/sql-suites.test.mjs).
select throws_ok($down$
do $$begin
 if exists(select 1 from public.pilot_list_requests where (kind='replace' and request ? 'target') or (kind='set_prices' and jsonb_path_exists(request,'$.lines[*].expectedCurrentPriceId'))) then
 raise exception using errcode='55000',message='WINE_LIST_GUARDS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
$down$,'55000','WINE_LIST_GUARDS_DOWN_REQUIRES_NO_ROWS','the way back is closed once an answer is stored that the older functions cannot give again');

-- Each kind of stored answer on its own. The changes and the guard run in one inner step that is always undone, so nothing
-- is deleted; NOT_REFUSED means the guard let the down file go on.
create function pg_temp.guard_after(p_setup text,p_guard text) returns text language plpgsql as $$
begin
 begin execute p_setup;execute p_guard;raise exception 'NOT_REFUSED';
 exception when others then return sqlerrm;end;
end $$;
select is(pg_temp.guard_after(c.setup,$guard$do $$begin
 if exists(select 1 from public.pilot_list_requests where (kind='replace' and request ? 'target') or (kind='set_prices' and jsonb_path_exists(request,'$.lines[*].expectedCurrentPriceId'))) then
 raise exception using errcode='55000',message='WINE_LIST_GUARDS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$guard$),c.answer,c.label) from (values
 ('delete from public.pilot_list_requests where kind<>''replace''','WINE_LIST_GUARDS_DOWN_REQUIRES_NO_ROWS','a stored replacement alone is enough to refuse'),
 ('delete from public.pilot_list_requests where kind<>''set_prices'' or request#>''{lines,0,expectedCurrentPriceId}''<>''null''::jsonb','WINE_LIST_GUARDS_DOWN_REQUIRES_NO_ROWS','and so is a price save, also one that saw no price'),
 ('update public.pilot_list_requests set request=request-''target'' where kind=''replace'';
   update public.pilot_list_requests set request=jsonb_set(request,''{lines}'',(select jsonb_agg(l.value-''expectedCurrentPriceId'') from jsonb_array_elements(request->''lines'') l)) where kind=''set_prices''','NOT_REFUSED','with only answers the older functions gave the way back is open')) c(setup,answer,label);

-- What 0185 checks before it changes anything, word for word (compared in scripts/db/sql-suites.test.mjs), on the prices of
-- this suite and with one more. Its own functions never made a second plan above.
select is(split_part(pg_temp.guard_after(c.setup,$up$do $$begin
 if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='auth.users'::regclass and t.tgname='on_auth_account_unusable' and t.tgenabled<>'D') then
 raise exception using errcode='55000',message='WINE_LIST_GUARDS_REQUIRES_0182: apply 0182 first. Without it a deleted account still reads the list and its prices.';end if;
end $$;$up$),':',1),c.answer,c.label) from (values
 ('select 1','NOT_REFUSED','with the rule of 0182 it goes on'),
 ('drop function setup_internal.disable_actor_with_account() cascade','WINE_LIST_GUARDS_REQUIRES_0182','without it nothing is applied')) c(setup,answer,label);
select is(split_part(pg_temp.guard_after(c.setup,$up$do $$declare venue uuid;package uuid;begin
 select p.venue_id,p.package_id into venue,package from public.pilot_wine_prices p where p.effective_from>statement_timestamp()
  and not exists(select 1 from public.pilot_wine_prices n where n.owner_tenant_id=p.owner_tenant_id and n.venue_id=p.venue_id and n.package_id=p.package_id
   and n.serving=p.serving and n.pour_ml is not distinct from p.pour_ml and n.ordinal>p.ordinal and n.effective_from<=p.effective_from)
  group by p.owner_tenant_id,p.venue_id,p.package_id,p.serving,p.pour_ml having count(*)>1 limit 1;
 if found then raise exception using errcode='55000',message='WINE_LIST_GUARDS_REQUIRES_ONE_PLAN: a price has more than one planned change, and only the next one would be shown. Save that price again to start now, which cancels all of them, plan the one change to keep, then apply this file again. If the wine was removed from the list, put it back first and remove it again after.',
  detail=format('One of them: venue %s, package %s.',venue,package);end if;
end $$;$up$),':',1),c.answer,c.label) from (values
 ('select 1','NOT_REFUSED','no save of this suite left two plans for one price'),
 ('select pg_temp.versions(131,array[[-3,-3],[-2,1]])','NOT_REFUSED','one planned change is fine'),
 ('select pg_temp.versions(131,array[[-3,-3],[-2,1],[-1,3]])','WINE_LIST_GUARDS_REQUIRES_ONE_PLAN','two that will both start are refused'),
 ('select pg_temp.versions(131,array[[-3,1],[-2,3]])','WINE_LIST_GUARDS_REQUIRES_ONE_PLAN','also without a price now'),
 ('select pg_temp.versions(131,array[[-3,-3],[-2,3],[-1,1]])','NOT_REFUSED','a plan that a later save cancelled does not count'),
 ('select pg_temp.versions(131,array[[-4,-4],[-3,1],[-2,3],[-1,-1]])','NOT_REFUSED','and a save from now cancels both, as the message says')) c(setup,answer,label);

select * from finish();
