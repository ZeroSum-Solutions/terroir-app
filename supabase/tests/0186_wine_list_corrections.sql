-- 0186 corrections to the wine list and its prices. Run as postgres against the bootstrapped candidate; rollback-only.
-- Synthetic data only. Rows of an earlier moment are written directly, as 0181 would have left them.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.user_id(i integer) returns uuid language sql immutable as $$ select ('f1861000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1862000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.user_id(i),'role','authenticated')::text,true) $$;
-- 1 owner, 2 server.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,email_confirmed_at)
select pg_temp.user_id(i),'authenticated','authenticated','fix-'||i||'@example.test','{}','{}',now(),now(),now() from generate_series(1,2) i;
create temporary table s_ids(name text primary key,id uuid not null);
create temporary table s_results(name text primary key,r jsonb not null);
grant all on s_ids,s_results to authenticated;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select id from s_ids where name=p $$;
create function pg_temp.r(p text) returns jsonb language sql stable as $$ select r from s_results where name=p $$;
create function pg_temp.wine(p_wine text,p_year integer,p_ml integer) returns jsonb language sql immutable as $$
 select jsonb_build_object('producer','Synthetic','wine',p_wine,'vintageKind','year','vintageYear',p_year,'volumeMl',p_ml) $$;
create function pg_temp.page(p_view text,p_search text) returns jsonb language sql as $$ select public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('venue'),p_view,p_search,null,50) $$;
create function pg_temp.names(p jsonb) returns text[] language sql immutable as $$ select array(select w.value->>'wine' from jsonb_array_elements(p->'wines') with ordinality w order by w.ordinality) $$;
create function pg_temp.local_time(p interval) returns text language sql as $$ select to_char((clock_timestamp()+p) at time zone 'Europe/Paris','YYYY-MM-DD"T"HH24:MI') $$;
-- One glass price of Alpha per case, told apart by its size.
create function pg_temp.price(p_pour integer) returns jsonb language sql as $$
 select x.value from jsonb_array_elements(public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),array[pg_temp.id('alpha-package')])->'prices') x where (x.value->>'pourMl')::integer=p_pour $$;
create function pg_temp.standing(p_pour integer) returns text language sql as $$
 select coalesce(pg_temp.price(p_pour)#>>'{current,amountMinor}','none')||'/'||coalesce(pg_temp.price(p_pour)#>>'{next,amountMinor}','none') $$;
create function pg_temp.line(p_pour integer,p_amount text,p_starts text) returns jsonb language sql as $$
 select jsonb_build_object('approvalId',pg_temp.id('alpha'),'serving','glass','pourMl',p_pour,'expectedPriceId',pg_temp.price(p_pour)->'newestPriceId',
  'expectedCurrentPriceId',pg_temp.price(p_pour)#>'{current,priceId}','amountMinor',p_amount,'taxBasis','before_tax','startsAt',p_starts,'timeZone',case when p_starts is not null then 'Europe/Paris' end) $$;
create function pg_temp.save(k integer,p_line jsonb) returns text language sql as $$
 select public.pilot_set_wine_prices(pg_temp.key(k),pg_temp.id('business'),pg_temp.id('venue'),'EUR',jsonb_build_array(p_line))#>>'{lines,0,outcome}' $$;
create function pg_temp.replace_with(k integer,p_name text,w jsonb,t jsonb) returns jsonb language sql as $$
 select public.pilot_list_replace(pg_temp.key(k),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id(p_name),w||jsonb_build_object('target',t)) $$;
-- Rows of earlier saves: days from now when each was saved and when it starts; then 1 for a row that replaced a later-starting plan.
create function pg_temp.versions(p_package text,p_pour integer,p_versions numeric[]) returns void language plpgsql as $$
declare n integer;prior uuid;latest uuid;
begin
 for n in 1..array_length(p_versions,1) loop
  insert into public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_ml,ordinal,previous_price_id,amount_minor,currency,tax_basis,effective_from,created_at,actor_id,request_key,replaces_planned)
   select pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id(p_package||'-package'),case when p_pour is null then 'bottle' else 'glass' end,p_pour,n,prior,n*100,'EUR','before_tax',
    now()+p_versions[n][2]*interval '1 day',now()+p_versions[n][1]*interval '1 day',a.id,gen_random_uuid(),p_versions[n][3]=1 from public.actors a where a.auth_user_id=pg_temp.user_id(1) returning id into latest;
  prior:=latest;
 end loop;
end $$;

set local role authenticated;
select pg_temp.as_user(1);
insert into s_results select 'create',public.pilot_setup_create_restaurant(pg_temp.key(1),'Correction Bistro','Dining room',null);
insert into s_ids select 'business',(pg_temp.r('create')->>'businessId')::uuid;
insert into s_ids select 'venue',(pg_temp.r('create')->>'venueId')::uuid;
insert into s_results select 'wines',public.pilot_setup_add_wines(pg_temp.key(2),pg_temp.id('business'),pg_temp.id('venue'),
 (select jsonb_agg(pg_temp.wine(w,2019,case when w='Magnum' then 1500 else 750 end)) from unnest(array['Alpha','Beta','Gamma','Magnum','Ended','Old','Older','Oldest']) w));
insert into s_ids select lower(w.value->>'wine'),(w.value->>'approvalId')::uuid from jsonb_array_elements(pg_temp.r('wines')->'wines') w;
insert into s_ids select lower(w.value->>'wine')||'-package',(w.value->>'packageId')::uuid from jsonb_array_elements(pg_temp.r('wines')->'wines') w;
select public.pilot_team_set_access(pg_temp.id('business'),pg_temp.id('venue'),'fix-2@example.test','server');
select public.pilot_setup_save_venue_settings(pg_temp.key(3),pg_temp.id('business'),pg_temp.id('venue'),0,'{"timeZone":"Europe/Paris","dayStartHour":null,"currency":"EUR"}');
reset role;
-- A can of Alpha, and a bottle whose catalogue row came from an import and not from this owner's typing.
insert into public.pilot_packages(id,release_id,canonical_key,source_system,source_id,package_kind,volume_ml)
 select pg_temp.key(900),k.release_id,'fix-can','synthetic','fix-can','can',250 from public.pilot_packages k where k.id=pg_temp.id('alpha-package');
insert into public.pilot_producers(id,canonical_key,source_system,source_id,name) values(pg_temp.key(901),'fix-import','synthetic','fix-import','Synthetic');
insert into public.pilot_wines(id,producer_id,canonical_key,source_system,source_id,name) values(pg_temp.key(902),pg_temp.key(901),'fix-import','synthetic','fix-import','Imported');
insert into public.pilot_releases(id,wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year) values(pg_temp.key(903),pg_temp.key(902),'fix-import','synthetic','fix-import','year',2019);
insert into public.pilot_packages(id,release_id,canonical_key,source_system,source_id,package_kind,volume_ml) values(pg_temp.key(904),pg_temp.key(903),'fix-import','synthetic','fix-import','bottle',750);
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by)
 select case p when pg_temp.key(900) then pg_temp.key(910) else pg_temp.key(911) end,p,pg_temp.id('business'),pg_temp.id('venue'),'synthetic','fix',pg_temp.user_id(1) from unnest(array[pg_temp.key(900),pg_temp.key(904)]) p;
insert into s_ids values('can',pg_temp.key(910)),('can-package',pg_temp.key(900)),('imported',pg_temp.key(911)),('imported-package',pg_temp.key(904));

-- What each row means: a row of 0181 as before, a row that replaced plans as 0186 says.
select pg_temp.versions('alpha',201,array[[-3,-3,0],[-2,1,0],[-1,3,0]]);
select pg_temp.versions('alpha',202,array[[-3,-3,0],[-2,1,0],[-1,3,1]]);
select pg_temp.versions('alpha',203,array[[-5,-5,0],[-4,-1,0],[-3,2,1]]);
select pg_temp.versions('alpha',204,array[[-5,-5,0],[-4,-2,0],[-1,2,1]]);
select pg_temp.versions('alpha',205,array[[-5,-5,0],[-4,2,0],[-3,3,1],[-2,1,0]]);
select pg_temp.versions('alpha',206,array[[-5,-5,0],[-4,2,0],[-3,3,1],[-2,-2,0]]);
select pg_temp.versions('alpha',207,array[[-3,-3,0],[-2,-0.04,0]]);
select pg_temp.versions('alpha',208,array[[-3,-3,0],[0.04,0.04,0]]);
set local role authenticated;
select pg_temp.as_user(1);
select is(pg_temp.standing(c.pour),c.answer,c.label) from (values (201,'100/200','two plans of 0181 both stand'),(202,'100/300','a later plan that replaced the earlier one stands alone'),
 (203,'100/300','a plan replaced before it started never takes effect'),(204,'200/300','one that had already started stays in effect'),
 (205,'100/400','an earlier plan takes the place of both'),(206,'400/none','a save from now ends every plan')) c(pour,answer,label);

-- One planned change per price.
select is(pg_temp.save(10,pg_temp.line(150,'1000',null)),'saved','a first price');
select is(pg_temp.save(11,pg_temp.line(150,'1100',pg_temp.local_time('5 days'))),'saved','a plan');
select is(pg_temp.save(12,pg_temp.line(150,'1200',pg_temp.local_time('10 days'))),'saved','a later plan over it');
select is(pg_temp.standing(150),'1000/1200','leaves only the later plan');
select is(pg_temp.save(13,pg_temp.line(150,'1300',pg_temp.local_time('2 days'))),'saved','an earlier plan over that');
select is(pg_temp.standing(150),'1000/1300','leaves only the earlier one');
select is(pg_temp.save(14,pg_temp.line(150,'1000',null)),'saved','today''s price from now is a save while something is planned');
select is(pg_temp.standing(150),'1000/none','and ends the plan');
select is(pg_temp.save(15,pg_temp.line(150,'1000',null)),'unchanged','with nothing planned it is no change');
select is(pg_temp.save(16,pg_temp.line(201,'900',pg_temp.local_time('9 days'))),'saved','a plan over two plans of 0181');
select is(pg_temp.standing(201),'100/900','takes the place of both');
reset role;
select is((select array_agg(replaces_planned order by ordinal) from public.pilot_wine_prices where package_id=pg_temp.id('alpha-package') and pour_ml=150),array[false,false,true,false,false],
 'only the row that needs it says that it replaced a plan');
set local role authenticated;

-- A planned price that started while the page was open: the newest row is the same, the price in effect is not.
select throws_ok($$select pg_temp.save(20,pg_temp.line(207,'500',null)||jsonb_build_object('expectedCurrentPriceId',pg_temp.id('beta')))$$,'PT409','LIST_PRICE_STALE','another price in effect than the one seen is refused');
select throws_ok($$select pg_temp.save(20,pg_temp.line(207,'500',null)||'{"expectedCurrentPriceId":null}')$$,'PT409','LIST_PRICE_STALE','so is none seen where there is one');
select is(pg_temp.save(20,pg_temp.line(207,'500',null)),'saved','with both ids right it is saved');

-- The clock stepped back behind the last save.
select is(pg_temp.standing(208),'200/none','a price saved an hour ahead of the clock is in effect, not planned');
select is(pg_temp.save(21,pg_temp.line(208,'300',null)),'saved','the next save works');
select is(pg_temp.standing(208),'300/none','and is the one in effect');
reset role;
select ok((select min(effective_from) filter(where ordinal=3)>=max(effective_from) filter(where ordinal=2) from public.pilot_wine_prices where package_id=pg_temp.id('alpha-package') and pour_ml=208),
 'it does not start before the save it follows');

-- The hour that happens twice, and times around it.
select throws_ok(format('select list_internal.venue_instant(%L,%L)',c.wall,c.zone),'22023',c.code,c.wall||' in '||c.zone) from (values
 ('2027-10-31T02:00','Europe/Paris','LIST_START_REPEATED'),('2027-10-31T02:59','Europe/Paris','LIST_START_REPEATED'),('2027-04-04T01:45','Australia/Lord_Howe','LIST_START_REPEATED'),
 ('2027-11-07T01:30','America/New_York','LIST_START_REPEATED'),('2027-03-28T02:30','Europe/Paris','LIST_START_INVALID'),('2027-02-30T12:00','Europe/Paris','LIST_START_INVALID')) c(wall,zone,code);
select is(list_internal.venue_instant(c.wall,c.zone),c.moment::timestamptz,c.wall||' in '||c.zone||' is one moment') from (values
 ('2027-10-31T01:59','Europe/Paris','2027-10-30T23:59:00Z'),('2027-10-31T03:00','Europe/Paris','2027-10-31T02:00:00Z'),('2027-03-28T01:59','Europe/Paris','2027-03-28T00:59:00Z'),
 ('2027-03-28T03:00','Europe/Paris','2027-03-28T01:00:00Z'),('2027-07-01T17:00','Asia/Kolkata','2027-07-01T11:30:00Z'),('2027-04-04T02:00','Australia/Lord_Howe','2027-04-03T15:30:00Z')) c(wall,zone,moment);
set local role authenticated;

-- What a line may say, and a page from before.
select throws_ok($$select pg_temp.save(22,pg_temp.line(150,'1100',pg_temp.local_time('5 days'))||'{"timeZone":"Europe/London"}')$$,'PT409','LIST_TIME_ZONE_CHANGED','a start read in another time zone is refused');
select throws_ok($$select pg_temp.save(22,pg_temp.line(150,'1100',pg_temp.local_time('5 days'))||'{"timeZone":null}')$$,'22023','SETUP_REQUEST_INVALID','a later start without its time zone is refused');
select throws_ok($$select pg_temp.save(22,pg_temp.line(150,'1100',null)||'{"timeZone":"Europe/Paris"}')$$,'22023','SETUP_REQUEST_INVALID','a time zone without a later start is refused');
select throws_ok($$select pg_temp.save(22,pg_temp.line(150,'1100',null)-'timeZone')$$,'22023','SETUP_REQUEST_INVALID','a line with one field missing is refused');
select throws_ok($$select pg_temp.save(22,pg_temp.line(150,'1100',null)-'timeZone'-'expectedCurrentPriceId')$$,'PT409','LIST_PAGE_OUTDATED','the line of 0181 is told to reload');
select throws_ok($$select public.pilot_list_replace(pg_temp.key(22),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('beta'),pg_temp.wine('Bettered',2019,750))$$,'PT409','LIST_PAGE_OUTDATED','and so is a replacement of 0180');

-- Bottles only, the last number, and a price of its own series.
select throws_ok($$select pg_temp.save(23,pg_temp.line(150,'800',null)||jsonb_build_object('approvalId',pg_temp.id('can'),'serving','bottle','pourMl',null,'expectedPriceId',null,'expectedCurrentPriceId',null))$$,'55000','LIST_BOTTLE_ONLY','a can has no bottle price');
select is(pg_temp.save(23,pg_temp.line(150,'800',null)||jsonb_build_object('approvalId',pg_temp.id('can'),'expectedPriceId',null,'expectedCurrentPriceId',null)),'saved','a glass from it has one');
reset role;
select pg_temp.versions('can',null,array[[-3,-3,0]]);
insert into s_ids select 'can-price',id from public.pilot_wine_prices where package_id=pg_temp.key(900) and serving='bottle';
select pg_temp.versions('alpha',209,array[[-3,-3,0]]);
insert into public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_ml,ordinal,previous_price_id,amount_minor,currency,tax_basis,effective_from,created_at,actor_id,request_key)
 select owner_tenant_id,venue_id,package_id,serving,pour_ml,10000,id,200,currency,tax_basis,now()-interval '1 day',now()-interval '1 day',actor_id,request_key from public.pilot_wine_prices where package_id=pg_temp.id('alpha-package') and pour_ml=209;
select throws_ok($$insert into public.pilot_wine_prices(owner_tenant_id,venue_id,package_id,serving,pour_ml,ordinal,previous_price_id,amount_minor,currency,tax_basis,effective_from,created_at,actor_id,request_key)
 select owner_tenant_id,venue_id,package_id,serving,210,2,id,200,currency,tax_basis,now(),now(),actor_id,request_key from public.pilot_wine_prices where package_id=pg_temp.id('alpha-package') and pour_ml=209 and ordinal=10000$$,
 '23503',null,'a price cannot follow a price of another size');
set local role authenticated;
select is(pg_temp.save(24,pg_temp.line(150,null,null)||jsonb_build_object('approvalId',pg_temp.id('can'),'serving','bottle','pourMl',null,'expectedPriceId',pg_temp.id('can-price'),'expectedCurrentPriceId',pg_temp.id('can-price'),'taxBasis',null)),'saved','an earlier bottle price of a can can be ended');
select throws_ok($$select pg_temp.save(25,pg_temp.line(209,'300',null))$$,'55000','LIST_PRICE_LIMIT','after ten thousand changes the next one is refused in words');
select is(pg_temp.save(25,pg_temp.line(209,'200',null)),'unchanged','the same price is still no change');
select ok(pg_temp.price(150)#>>'{current,from}' ~ '\.[0-9]{6}Z$','a start is given to the microsecond');

-- One key is one request, whatever the action.
select throws_ok($$select public.pilot_list_remove(pg_temp.key(10),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('beta'))$$,'23505','SETUP_KEY_CONFLICT','the key of a price is not a key for a removal');
insert into s_results select 'removed',public.pilot_list_remove(pg_temp.key(30),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('beta'));
select throws_ok($$select public.pilot_list_put_back(pg_temp.key(30),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('beta'))$$,'23505','SETUP_KEY_CONFLICT','nor is a removal''s key one for putting the wine back');
select is(public.pilot_list_remove(pg_temp.key(30),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('beta')),pg_temp.r('removed')||'{"replayed":true}'::jsonb,'the same request still gets its answer');

-- A save whose answer was lost before 0186 is sent again by the page of after it, with the fields that are new.
insert into s_results select 'old-line',pg_temp.line(150,'1000',null)-'expectedCurrentPriceId'-'timeZone';
reset role;
insert into public.pilot_list_requests(actor_id,kind,request_key,business_id,request,result) select a.id,x.kind,x.key,pg_temp.id('business'),
  jsonb_build_object('businessId',pg_temp.id('business'),'venueId',pg_temp.id('venue'))||x.request,x.result
 from public.actors a,(values ('set_prices',pg_temp.key(50),jsonb_build_object('currency','EUR','lines',jsonb_build_array(pg_temp.r('old-line'))),'{"lines":[{"outcome":"saved"}]}'::jsonb),
  ('replace',pg_temp.key(51),jsonb_build_object('approvalId',pg_temp.id('gamma'),'wine',pg_temp.wine('Gammar',2019,750)),'{"outcome":"added"}'::jsonb)) x(kind,key,request,result)
 where a.auth_user_id=pg_temp.user_id(1);
set local role authenticated;
select is(pg_temp.save(50,pg_temp.line(150,'1000',null)),'saved','a price save stored before 0186 gives its answer, not a key conflict and not a second save');
select throws_ok($$select pg_temp.save(50,pg_temp.line(150,'1001',null))$$,'23505','SETUP_KEY_CONFLICT','another amount under its key is still refused');
select is(pg_temp.replace_with(51,'gamma',pg_temp.wine('Gammar',2019,750),'{"state":"new"}'),'{"outcome":"added","replayed":true}'::jsonb,'so does a replacement');
select throws_ok($$select pg_temp.replace_with(51,'gamma',pg_temp.wine('Gammas',2019,750),'{"state":"new"}')$$,'23505','SETUP_KEY_CONFLICT','another wine under its key is refused');

-- Staff read prices of wines on the list only; the owner reads them all.
reset role;
select pg_temp.versions('beta',150,array[[-3,-3,0]]);
create function pg_temp.beta_prices() returns integer language sql as $$ select jsonb_array_length(public.pilot_read_wine_prices(pg_temp.id('business'),pg_temp.id('venue'),array[pg_temp.id('beta-package')])->'prices') $$;
set local role authenticated;
select is(pg_temp.beta_prices(),1,'the owner reads the price of a removed wine');
select pg_temp.as_user(2);
select is(pg_temp.beta_prices(),0,'staff do not');
select is(pg_temp.standing(150),'1000/none','and still read those of a listed one');
select pg_temp.as_user(1);

-- Replace checks what the corrected wine is now.
select throws_ok(format($$select pg_temp.replace_with(40,'gamma',pg_temp.wine('Beta',2019,750),%L)$$,t),'PT409','LIST_TARGET_CHANGED','a removed wine is not '||t) from unnest(array['{"state":"new"}',
 jsonb_build_object('state','listed','approvalId',pg_temp.id('beta'))::text,jsonb_build_object('state','removed','approvalId',pg_temp.id('alpha'))::text]) t;
select throws_ok($$select pg_temp.replace_with(40,'gamma',pg_temp.wine('Beta',2019,750),'{"state":"other"}')$$,'22023','SETUP_REQUEST_INVALID','an unknown state is refused');
select throws_ok($$select pg_temp.replace_with(40,'gamma',pg_temp.wine(' GAMMA ',2019,750),'{"state":"new"}')$$,'22023','LIST_SAME_WINE','capitals and spaces are not another wine');
select throws_ok($$select pg_temp.replace_with(40,'imported',pg_temp.wine('imported',2019,750),'{"state":"new"}')$$,'22023','LIST_SAME_WINE','nor when the catalogue row came from an import');
select throws_ok($$select pg_temp.replace_with(40,'can',pg_temp.wine('Alpha',2019,250),'{"state":"new"}')$$,'55000','LIST_BOTTLE_ONLY','a can is not corrected here');
select is(pg_temp.names(pg_temp.page('listed','gamma')),array['Gamma'],'a refused replacement leaves the wine on the list');
insert into s_results select 'back',pg_temp.replace_with(41,'gamma',pg_temp.wine('Beta',2019,750),jsonb_build_object('state','removed','approvalId',pg_temp.id('beta')));
select is(pg_temp.r('back')->>'outcome','listed_again','a removed wine the person saw as removed is listed again');
select is(pg_temp.page('listed','beta')#>>'{wines,0,approvalId}',pg_temp.r('back')->>'approvalId','and the answer names the approval in force');
insert into s_results select 'merge',pg_temp.replace_with(42,'old',pg_temp.wine('Imported',2019,750),jsonb_build_object('state','listed','approvalId',pg_temp.id('imported')));
select is(pg_temp.r('merge')->>'approvalId',pg_temp.id('imported')::text,'an imported wine already listed under that name is used');
select is(jsonb_array_length(pg_temp.page('listed','imported')->'wines'),1,'and not listed twice');
insert into s_results select 'new',pg_temp.replace_with(43,'older',pg_temp.wine('Newer',2019,750),'{"state":"new"}');
select is(pg_temp.r('new')->>'outcome','added','a new wine is added');
select is(pg_temp.replace_with(43,'older',pg_temp.wine('Newer',2019,750),'{"state":"new"}'),pg_temp.r('new')||'{"replayed":true}'::jsonb,'the same request gets the same answer, although the wine is no longer new');

-- An answer 0175 stored under the derived key, for a wine that has left the list since.
insert into s_results select 'planted',public.pilot_setup_add_wines(md5('list-replace/'||pg_temp.key(44)::text)::uuid,pg_temp.id('business'),pg_temp.id('venue'),jsonb_build_array(pg_temp.wine('Planted',2019,750)));
insert into s_ids select 'planted',(pg_temp.r('planted')#>>'{wines,0,approvalId}')::uuid;
select public.pilot_list_remove(pg_temp.key(45),pg_temp.id('business'),pg_temp.id('venue'),pg_temp.id('planted'));
select throws_ok($$select pg_temp.replace_with(44,'oldest',pg_temp.wine('Planted',2019,750),'{"state":"new"}')$$,'PT409','LIST_TARGET_CHANGED','it is not taken for a new one');
insert into s_results select 'unplanted',pg_temp.replace_with(44,'oldest',pg_temp.wine('Planted',2019,750),jsonb_build_object('state','removed','approvalId',pg_temp.id('planted')));
select is(pg_temp.page('listed','planted')#>>'{wines,0,approvalId}',pg_temp.r('unplanted')->>'approvalId','the resulting approval is in force, not the stored one');
select isnt(pg_temp.r('unplanted')->>'approvalId',pg_temp.id('planted')::text,'and is a new one');

-- The reader: litres, and the day an approval ended.
select is(pg_temp.names(pg_temp.page('listed','1.5l')),array['Magnum'],'a magnum is found by its litres');
select is(pg_temp.names(pg_temp.page('listed','magnum 1.5 L')),array['Magnum'],'with a space and a capital too');
select is(pg_temp.names(pg_temp.page('listed','1500 ml')),array['Magnum'],'and still by its millilitres');
reset role;
update public.pilot_catalog_approvals set effective_from=current_date-10,effective_to=current_date-1 where id=pg_temp.id('ended');
set local role authenticated;
select is(pg_temp.page('removed','ended')#>>'{wines,0,removedAt}',current_date::text||'T00:00:00.000Z','an approval that ended yesterday is removed from today');
reset role;

-- History and reach.
select throws_ok($$truncate public.pilot_list_replacements$$,'23514','STOCK_HISTORY_IMMUTABLE','the record of replacements cannot be truncated');
select is((select array_agg(a.attname::text order by k.n) from pg_constraint c,unnest(c.conkey) with ordinality k(num,n) join pg_attribute a on a.attnum=k.num and a.attrelid='public.pilot_list_requests'::regclass
 where c.conrelid='public.pilot_list_requests'::regclass and c.contype='p'),array['actor_id','request_key'],'a stored answer is found by person and key alone');
select ok(coalesce(p.proconfig,'{}')@>array['search_path=""'] and pg_get_userbyid(p.proowner)=current_user and not has_function_privilege('anon',p.oid,'EXECUTE')
  and not has_function_privilege('authenticated',p.oid,'EXECUTE') and not has_function_privilege('service_role',p.oid,'EXECUTE'),p.oid::regprocedure||' has an empty search path and no caller from outside')
 from pg_proc p where p.pronamespace='list_internal'::regnamespace;
select ok(p.prosecdef and coalesce(p.proconfig,'{}')@>array['search_path=""'] and pg_get_userbyid(p.proowner)=current_user
  and has_function_privilege('authenticated',p.oid,'EXECUTE') and not has_function_privilege('anon',p.oid,'EXECUTE') and not has_function_privilege('service_role',p.oid,'EXECUTE'),
 f||' kept its owner, its search path and its callers')
 from unnest(array['public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb)','public.pilot_read_wine_list(uuid,uuid,text,text,uuid,integer)',
  'public.pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb)','public.pilot_read_wine_prices(uuid,uuid,uuid[])']) f join pg_proc p on p.oid=f::regprocedure;
select is((select count(*)::integer from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('pilot_list_replace','pilot_set_wine_prices','pilot_read_wine_prices','pilot_read_wine_list')),4,'no older version of a function is left beside the new one');

-- The row guard of the down file, word for word.
select throws_ok($down$
do $$begin
 if exists(select 1 from public.pilot_wine_prices where replaces_planned) then
 raise exception using errcode='55000',message='WINE_LIST_CORRECTIONS_DOWN_REQUIRES_NO_REPLACED_PLANS';end if;
end $$;
$down$,'55000','WINE_LIST_CORRECTIONS_DOWN_REQUIRES_NO_REPLACED_PLANS','the down migration never brings a replaced plan back');

select * from finish();
