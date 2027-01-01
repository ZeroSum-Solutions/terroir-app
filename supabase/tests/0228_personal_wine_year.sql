-- 0228: the year of a wine in a personal collection. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Two people at once need two sessions: here it only shows which
-- locks are held while the correction is written.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 ana has joined and has two collections. 2 ben has joined. 3 cleo has joined and has a restaurant. 4 dov is signed in and never had
-- an actor. 5 eve has a collection and an actor that is turned off. 6 fay kept bottles before there were members and never joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2281000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2282000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.cellar(i integer) returns uuid language sql immutable as $$ select ('f2283000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_wine(n integer primary key,who integer,tenant uuid,package uuid,place uuid,typed jsonb);
create temporary table s_bottle(n integer primary key,id uuid,lot uuid,wine integer);
create temporary table s_kept(name text primary key,value jsonb);
grant all on s_wine,s_bottle,s_kept to authenticated;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select a.id from public.actors a where a.auth_user_id=pg_temp.account(i) $$;
create function pg_temp.kept(p text) returns jsonb language sql as $$ select k.value from s_kept k where k.name=p $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->>'outcome';end $$;
-- A year in short: '2019', 'nv' for a wine without a vintage, '?' for not known.
create function pg_temp.v(p text) returns jsonb language sql immutable as $$ select jsonb_build_object('vintageKind',case p when 'nv' then 'non_vintage' when '?' then 'unknown' else 'year' end,
 'vintageYear',case when p in ('nv','?') then null else p::integer end) $$;
create function pg_temp.y(p jsonb) returns text language sql immutable as $$ select case p->>'vintage_kind' when 'year' then p->>'vintage_year' when 'non_vintage' then 'nv' when 'unknown' then '?' end $$;
-- Adds wine n with this year to a collection, or bottles f to t of it to their place, with the collection's own command.
create function pg_temp.add_wine(who integer,n integer,p_tenant uuid,p_year text) returns void language plpgsql as $$
declare w jsonb;p jsonb;c jsonb:='{"version":1,"rights":"owner-created","consent":true,"consentVersion":"collection-v1","sourceRef":"Synthetic label"}';
begin
 perform pg_temp.as_user(who);
 w:=public.pilot_commit_collection(p_tenant,null,pg_temp.key(1000+10*n),c||pg_temp.v(p_year)||jsonb_build_object('kind','identity','producerName','Producer '||n,'wineName','Wine '||n,'volumeMl',750));
 p:=public.pilot_commit_collection(p_tenant,null,pg_temp.key(1001+10*n),jsonb_build_object('version',1,'kind','location','name','Cellar '||n,'parentLocationId',null,'locationKind','personal_cellar'));
 insert into s_wine values(n,who,p_tenant,(w->>'packageId')::uuid,(p->>'locationId')::uuid,w->'identitySnapshot');
end $$;
create function pg_temp.add_bottles(p_wine integer,k integer,f integer,t integer) returns void language plpgsql as $$
declare r jsonb;w s_wine%rowtype;
begin
 select * into w from s_wine where n=p_wine;perform pg_temp.as_user(w.who);
 r:=public.pilot_commit_collection(w.tenant,null,pg_temp.key(k),jsonb_build_object('version',1,'kind','add','packageId',w.package,'packageCount',t-f+1,'locationId',w.place,'sourceRef','Synthetic shop','consent',true,'consentVersion','collection-v1'));
 insert into s_bottle select f+o-1,x::uuid,(r->>'lotId')::uuid,p_wine from jsonb_array_elements_text(r->'bottleIds') with ordinality u(x,o);
end $$;
create function pg_temp.bottle(p integer) returns uuid language sql as $$ select coalesce((select b.id from s_bottle b where b.n=p),pg_temp.key(9000+p)) $$;
create function pg_temp.command(b integer,p_new text,p_seen text) returns jsonb language sql as $$
 select jsonb_build_object('kind','correct_year','bottleId',pg_temp.bottle(b),'seen',pg_temp.v(p_seen))||pg_temp.v(p_new) $$;
create function pg_temp.send(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.correct_personal_wine_year(pg_temp.key(k),c);exception when others then return to_jsonb(sqlstate||' '||sqlerrm);end $$;
create function pg_temp.fix(who integer,k integer,b integer,p_new text,p_seen text) returns text language plpgsql as $$
declare r jsonb:=pg_temp.send(who,k,pg_temp.command(b,p_new,p_seen));
begin return case jsonb_typeof(r) when 'string' then r#>>'{}' else (r->>'bottles')||case when (r->>'replayed')::boolean then ' again' else ' corrected' end end;end $$;
-- What a correction answers after p_sql. All of it is undone.
create function pg_temp.after(p_sql text,who integer,k integer,b integer,p_new text,p_seen text) returns text language plpgsql as $$
declare r text;
begin
 execute p_sql;r:=pg_temp.fix(who,k,b,p_new,p_seen);raise exception using errcode='ZZ228',message=r;
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
-- What the ledger says at commit about p_sql. All of it is undone.
create function pg_temp.commits(p_sql text) returns text language plpgsql as $$
begin
 execute p_sql;set constraints stock_operations_integrity,collection_year_corrections_integrity immediate;raise exception using errcode='ZZ228',message='fine';
exception when others then return sqlerrm;end $$;
-- The year that each view shows to its owner for this bottle's wine: the bottle, the cellar, the lot, the receipt, the wine.
create function pg_temp.shows(who integer,p integer) returns text language plpgsql as $$
declare b record;
begin
 perform pg_temp.as_user(who);select s.id,s.lot,w.package into b from s_bottle s join s_wine w on w.n=s.wine where s.n=p;
 return concat_ws(' ',(select pg_temp.y(v.identity_snapshot) from public.pilot_stock_bottles v where v.bottle_id=b.id),
  (select pg_temp.y(v.identity_snapshot) from public.stock_cellar v where v.lot_id=b.lot),(select pg_temp.y(v.identity_snapshot) from public.pilot_stock_lots v where v.lot_id=b.lot),
  (select string_agg(distinct pg_temp.y(v.identity_snapshot),'+') from public.pilot_receipt_history v where v.package_id=b.package),
  (select pg_temp.y(v.identity_snapshot) from public.collection_wines v where v.package_id=b.package));
end $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from unnest(array[1,2,4,6]) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-228-'||i||'@example.test',now(),now(),now() from generate_series(1,6) i;
set local role authenticated;
select is(pg_temp.join_as(1,1,'ana')||' '||pg_temp.join_as(2,2,'ben')||' '||pg_temp.join_as(3,3,'cleo'),'joined joined joined','three members');
reset role;
-- Collections by hand: 11 is ana's second, 5 eve's and 6 fay's.
insert into public.actors(auth_user_id) values(pg_temp.account(5)),(pg_temp.account(6));
insert into public.tenants(id,kind,name) select pg_temp.cellar(i),'personal','Synthetic cellar' from unnest(array[5,6,11]) i;
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.cellar(5),pg_temp.actor(5)),(pg_temp.cellar(6),pg_temp.actor(6)),(pg_temp.cellar(11),pg_temp.actor(1));
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_manage_collection,granted_by_actor_id)
 select pc.owner_actor_id,pc.id,'personal','personal','owner',true,pc.owner_actor_id from public.personal_contexts pc where pc.id::text like 'f2283000-%';
create function pg_temp.joined_cellar(i integer) returns uuid language sql security definer as $$ select p.personal_tenant_id from public.member_profiles p where p.actor_id=pg_temp.actor(i) $$;
-- A bottle's history, by its read: a correction as its years, anything else as its kind and version.
create function pg_temp.told_of(who integer,p integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return (select string_agg(case x->>'kind' when 'year' then coalesce(x#>>'{before,vintageYear}',x#>>'{before,vintageKind}')||'-'||coalesce(x#>>'{after,vintageYear}',x#>>'{after,vintageKind}') else concat_ws(' ',x->>'kind',x->>'version') end,', ' order by n)
 from jsonb_array_elements(public.read_personal_bottle_history(pg_temp.bottle(p),null)->'rows') with ordinality l(x,n));end $$;
set local role authenticated;
-- Wines 1 and 2 and 3 are ana's, 3 in her second collection. 4 ben's, 5 eve's, 6 fay's, 7 cleo's own.
select pg_temp.add_wine(1,1,pg_temp.joined_cellar(1),'2019'),pg_temp.add_wine(1,2,pg_temp.joined_cellar(1),'2019'),pg_temp.add_wine(1,3,pg_temp.cellar(11),'?'),
 pg_temp.add_wine(2,4,pg_temp.joined_cellar(2),'2150'),pg_temp.add_wine(5,5,pg_temp.cellar(5),'nv'),pg_temp.add_wine(6,6,pg_temp.cellar(6),'2001'),pg_temp.add_wine(3,7,pg_temp.joined_cellar(3),'nv');
select pg_temp.add_bottles(1,2001,11,13),pg_temp.add_bottles(1,2002,14,14),pg_temp.add_bottles(2,2003,21,22),pg_temp.add_bottles(3,2004,31,31),
 pg_temp.add_bottles(4,2005,41,41),pg_temp.add_bottles(5,2006,51,51),pg_temp.add_bottles(6,2007,61,62),pg_temp.add_bottles(7,2008,71,71);
-- Cleo's restaurant: two bottles of a wine with a year. The first is bottle 81.
select pg_temp.as_user(3);
insert into s_kept values('house',public.pilot_setup_create_restaurant(pg_temp.key(20),'Synthetic Bistro','Bar',null));
insert into s_kept select 'wines',public.pilot_setup_add_wines(pg_temp.key(21),b,v.id,'[{"producer":"House producer","wine":"House wine","vintageKind":"year","vintageYear":2020,"volumeMl":750}]')
 from (select (pg_temp.kept('house')->>'businessId')::uuid b) h join public.venues v on v.business_id=h.b;
create function pg_temp.approval() returns record language sql as $$ select a.id,a.package_id,a.business_id,a.venue_id from public.pilot_catalog_approvals a where a.business_id=(pg_temp.kept('house')->>'businessId')::uuid $$;
insert into s_kept select 'receipt',public.pilot_commit_receipt(b,v,pg_temp.key(22),jsonb_build_object('version',1,'kind','receive','source_ref','Synthetic delivery','approval_id',a,'package_id',p,'package_count','2','cost',null))
 from pg_temp.approval() x(a uuid,p uuid,b uuid,v uuid);
insert into s_kept select 'bottles',public.pilot_materialize_bottles(b,v,pg_temp.key(23),jsonb_build_object('version',1,'lotId',c.lot_id)) from pg_temp.approval() x(a uuid,p uuid,b uuid,v uuid) join public.stock_cellar c on c.venue_id=x.v;
insert into s_bottle select 81,(pg_temp.kept('bottles')->'bottleIds'->>0)::uuid,null,null;
-- An opened, emptied and finished bottle: 12. And an open one: 13.
create function pg_temp.serve(k integer,p integer,p_kind text,p_more jsonb default '{}') returns text language plpgsql as $$
begin
 perform pg_temp.as_user(1);return public.pilot_commit_physical_service(b.owner_tenant_id,null,pg_temp.key(k),jsonb_build_object('version',1,'operationKey',pg_temp.key(k),'actorId',scope_internal_actor.id,'tenantId',b.owner_tenant_id,'venueId',null,
  'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,'kind',p_kind)||p_more)->'postState'->>'status'
  from public.physical_bottles b join public.actors scope_internal_actor on scope_internal_actor.auth_user_id=pg_temp.account(1) where b.id=pg_temp.bottle(p);
end $$;
select is(concat_ws(' ',pg_temp.serve(30,12,'open','{"preservationMethod":"none"}'),pg_temp.serve(31,12,'pour','{"amountMl":750}'),pg_temp.serve(32,12,'close'),pg_temp.serve(33,13,'open','{"preservationMethod":"none"}')),
 'open open closed open','one bottle is finished and one is open');
reset role;
update public.actors set disabled_at=now() where auth_user_id=pg_temp.account(5);
set constraints all immediate;set constraints all deferred;
-- Somebody listens as a market would: one row for each statement, with what it can read by then. A row that somebody locks gets another
-- xmax, so those of before the command are kept.
create temporary table s_told(id bigint generated always as identity,rows bigint,year text,shown text,account boolean,locked bigint);
create temporary table s_xmax(id uuid primary key,was text);
create function pg_temp.locked() returns bigint language sql volatile as $$ select count(*) from (select b.id,b.xmax::text now from public.physical_bottles b union all select l.id,l.xmax::text from public.stock_lots l) x join s_xmax s on s.id=x.id and s.was<>x.now $$;
create function pg_temp.holds(who uuid) returns boolean language sql volatile as $$ select exists(select 1 from pg_locks l cross join (select pg_catalog.hashtextextended('pilot_setup:'||who::text,175) h) k
 where l.locktype='advisory' and l.granted and l.pid=pg_backend_pid() and l.classid::bigint=((k.h>>32)&4294967295) and l.objid::bigint=(k.h&4294967295)) $$;
create function pg_temp.told() returns trigger language plpgsql security definer as $$
begin
 insert into s_told(rows,year,shown,account,locked) select count(*),string_agg(coalesce(r.vintage_year::text,r.vintage_kind),'+'),string_agg(pg_temp.y(w.identity_snapshot),'+'),
  pg_temp.holds(auth.uid()),pg_temp.locked()
 from added a join public.pilot_packages p on p.id=a.package_id join public.pilot_releases r on r.id=p.release_id join public.collection_wines w on w.package_id=a.package_id;
 return null;
end $$;
create trigger s_told_trigger after insert on public.collection_year_corrections referencing new table as added for each statement execute function pg_temp.told();

-- Who may call what, and what can be reached.
select is((select string_agg(r||' '||f,', ' order by f) from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['public.correct_personal_wine_year(uuid,jsonb)','public.corrected_years()']) f where has_function_privilege(r,f,'execute')),
 'authenticated public.correct_personal_wine_year(uuid,jsonb), authenticated public.corrected_years()','only a signed-in person corrects a year, and reads the corrected ones');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r join pg_proc p on p.pronamespace='stock_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'no API role reaches a private helper');
select is((select string_agg(r||' '||c.relname||' '||x,', ' order by r,c.relname,x) from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['select','insert','update','delete','truncate']) x
 cross join pg_class c where c.relname in ('collection_year_corrections','collection_wines') and has_table_privilege(r,c.oid,x)),'authenticated collection_wines select','a signed-in person reads the wines, nobody reads the corrections, and nobody writes');
select is((select string_agg(c.relname||' '||array_to_string(c.reloptions,' ')||' '||(select string_agg(r,'+') from unnest(array['anon','authenticated','service_role']) r where has_table_privilege(r,c.oid,'select')),', ' order by c.relname) from pg_class c
 where c.relname in ('collection_wines','pilot_stock_bottles','pilot_stock_lots','stock_cellar','pilot_receipt_history')),
 (select string_agg(n||' security_invoker=true security_barrier=true authenticated',', ' order by n) from unnest(array['collection_wines','pilot_receipt_history','pilot_stock_bottles','pilot_stock_lots','stock_cellar']) n),'each view runs as its reader, who is signed in');
select is((select relrowsecurity from pg_class where oid='public.collection_year_corrections'::regclass),true,'row security is on');
select is((select count(*)::integer from pg_policies p where p.tablename='collection_year_corrections'),0,'and no policy opens it');
select is((select string_agg(f.proname||' '||f.prosecdef||' '||array_to_string(f.proconfig,','),', ' order by f.proname) from pg_proc f where f.proname in ('correct_personal_wine_year','check_wine_year','check_operation','wine_year_changed','corrected_years')),
 (select string_agg(n||' true search_path=""',', ' order by n) from unnest(array['check_operation','check_wine_year','correct_personal_wine_year','corrected_years','wine_year_changed']) n),'each function runs as its owner, with an empty path');
select is((select string_agg(concat(confrelid::regclass,' ',confdeltype,' ',exists(select 1 from pg_index i where i.indrelid=c.conrelid and i.indkey::text||' ' like array_to_string(c.conkey,' ')||' %')),', ' order by confrelid::regclass::text) from pg_constraint c
 where c.conrelid='public.collection_year_corrections'::regclass and c.contype='f'),'actors r t, collection_identity_assertions r t, stock_operations r t','what a correction points at stays, and has an index');
select is((select string_agg(pg_get_constraintdef(c.oid),', ' order by c.conname) from pg_constraint c where c.conrelid='public.collection_year_corrections'::regclass and c.contype='u'),
 'UNIQUE (owner_tenant_id, package_id, corrected_at), UNIQUE (operation_id)','one newest correction of a wine, and one for each operation');
select is((select string_agg(x.k,' ' order by x.k) from (select (regexp_matches(pg_get_constraintdef(c.oid),'''([a-z_0-9]+)''','g'))[1] k from pg_constraint c where c.conname='stock_operations_kind_check') x),
 'bottle_disposal collection_identity collection_location collection_move collection_photo collection_take_out collection_year count_carry count_session count_set_aside personal_receive physical_count physical_materialize physical_materialize_batch physical_service pos_import pos_import_v2 pos_link pos_mapping pos_observe pour_comp receive replace reverse venue_place_create venue_sealed_batch_move venue_sealed_move',
 'the ledger keeps every kind it had');
select ok((select x.s like '%own_actor()%lock_physical_scope(%from public.stock_operations o%pilot_packages p join%for update;%clock_timestamp()%insert into%' and x.s not like '%lock_account%' from (select prosrc s from pg_proc where oid='public.correct_personal_wine_year(uuid,jsonb)'::regprocedure) x),
 'the collection first, then the key, the wine, and then the time, and never the account. Only two sessions show what each of them stops');

set local role authenticated;
-- The order of the refusals: signed in, turned off, the request, whose bottle, the key, the state, the date.
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.correct_personal_wine_year(null,'{}')$$,'42501','SETUP_AUTH_REQUIRED','signed out, before the request is looked at');
select is(pg_temp.send(5,90,'{}'),'"42501 SETUP_ACTOR_DISABLED"','an account that is turned off, before the request is looked at');
select is(pg_temp.fix(5,90,51,'2019','nv'),'42501 SETUP_ACTOR_DISABLED','nor may it correct its own bottle');
create temporary table s_odd(c jsonb,why text);
insert into s_odd select x.c,x.why from (select pg_temp.command(11,'2018','2019') g) y cross join lateral (values(null::jsonb,'nothing'),('null','null'),('[]','a list'),('"x"','a string'),('{}','an empty object'),
 (g-'kind','no kind'),(g||'{"kind":"add_claim"}','another kind'),(g-'bottleId','no bottle'),(g||'{"bottleId":null}','a bottle that is null'),(g||'{"bottleId":"x"}','a bottle that is no id'),
 (g||jsonb_build_object('bottleId',upper(g->>'bottleId')),'an id in capitals'),(g||jsonb_build_object('bottleId',jsonb_build_array(g->'bottleId')),'an id in a list'),
 (g-'vintageKind','no kind of year'),(g||'{"vintageKind":"nv"}','an unknown kind of year'),(g||'{"vintageKind":null}','a kind that is null'),(g-'vintageYear','no year'),(g||'{"vintageYear":null}','a year that is null'),(g||'{"vintageYear":"2018"}','a year as text'),
 (g||'{"vintageYear":2018.5}','half a year'),(g||'{"vintageYear":2018.0}','a year with decimals'),(g||'{"vintageYear":1799}','1799'),(g||'{"vintageYear":2201}','2201'),(g||'{"vintageYear":12018}','five digits'),(g||'{"vintageYear":-2018}','a negative year'),
 (g||'{"vintageKind":"non_vintage"}','a year without a vintage'),(g||'{"vintageKind":"unknown"}','a year that is not known'),(g-'seen','nothing seen'),(g||'{"seen":null}','null seen'),(g||'{"seen":"2019"}','a text seen'),(g||'{"seen":[]}','a list seen'),
 (g||'{"seen":{"vintageKind":"year"}}','half of what was seen'),(g||'{"seen":{"vintageKind":"year","vintageYear":1799}}','an odd year seen'),(g||'{"seen":{"vintageKind":"year","vintageYear":2019,"at":1}}','more than what was seen'),
 (g||'{"seen":{"vintageKind":"non_vintage","vintageYear":2019}}','a mix seen'),(g||'{"actorId":"x"}','an extra key'),(g||'{"seen":{"vintageKind":"year","vintageYear":2018}}','the year that was seen'),
 (g||'{"vintageKind":"nv","vintageYear":null}','an unknown kind without a year'),(g||'{"vintageKind":null,"vintageYear":null}','no kind and no year'),(g||'{"seen":{"vintageKind":"nv","vintageYear":null}}','an unknown kind seen')) x(c,why);
select is((select string_agg(o.why,', ') from s_odd o where pg_temp.send(1,90,o.c) is distinct from '"22023 BOTTLES_REQUEST_INVALID"'),null,'every odd request is refused');
select is((select count(*)::integer from s_odd),39,'and there were 39 of them');
select pg_temp.as_user(1);
select throws_ok($$select public.correct_personal_wine_year(null,pg_temp.command(11,'2018','2019'))$$,'22023','BOTTLES_REQUEST_INVALID','no key');
select is(pg_temp.fix(1,2001,999,'2018','2019')||', '||pg_temp.fix(1,2001,41,'2018','2019'),'42501 BOTTLES_NOT_FOUND, 42501 BOTTLES_NOT_FOUND','whose bottle it is comes before the key');
select is(pg_temp.fix(1,2001,11,'2018','2017'),'23505 BOTTLES_KEY_CONFLICT','a key that added bottles, before the state is looked at');
select is(pg_temp.send(1,2001,'{}'),'"22023 BOTTLES_REQUEST_INVALID"','an odd request, before the key is looked for');
select is((select string_agg(b||': '||pg_temp.fix(w,90,b,'2018','2017'),', ' order by b) from (values(1,999),(1,41),(1,51),(1,71),(2,11),(3,81),(4,11),(6,11)) x(w,b)),
 (select string_agg(b||': 42501 BOTTLES_NOT_FOUND',', ' order by b) from unnest(array[999,41,51,71,11,81,11,11]) b),'one answer for missing, somebody else''s, one''s own restaurant''s and for somebody without an actor');
select is(pg_temp.fix(1,90,11,'2200','2017'),'PT409 BOTTLES_CHANGED','another year seen than stands, before the date is looked at');
select is(pg_temp.fix(1,90,11,'2018','nv')||', '||pg_temp.fix(1,90,31,'2018','nv'),'PT409 BOTTLES_CHANGED, PT409 BOTTLES_CHANGED','no vintage is not a year, and not the same as not known');
create function pg_temp.this_year() returns integer language sql as $$ select extract(year from (clock_timestamp() at time zone 'UTC')+interval '14 hours')::integer $$;
select is(pg_temp.fix(1,90,11,(pg_temp.this_year()+1)::text,'2019')||', '||pg_temp.fix(1,90,11,'2200','2019'),'22023 BOTTLES_DATE_AHEAD, 22023 BOTTLES_DATE_AHEAD','a year that has begun nowhere');
reset role;
select is(pg_temp.after(format('update public.tenants set archived_at=now() where id=%L',pg_temp.joined_cellar(1)),1,90,11,'2018','2019'),'42501 BOTTLES_NOT_FOUND','an archived collection');
select is(pg_temp.after(format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=%L',pg_temp.joined_cellar(1)),1,90,11,'2018','2019'),'42501 BOTTLES_NOT_FOUND','a revoked grant');
select is(pg_temp.after(format('update public.scope_grants set can_manage_collection=false where tenant_id=%L',pg_temp.joined_cellar(1)),1,90,11,'2018','2019'),'42501 BOTTLES_NOT_FOUND','a grant that doesn''t manage the collection');
select is(pg_temp.after('select 1',1,90,11,'2018','2019'),'4 corrected','and without any of these it goes through');
select is(pg_temp.after('select 1',1,2004,11,'2018','2019'),'4 corrected','also with a key of the other collection, which keeps its own');
select is((select count(*)::integer from public.collection_year_corrections)+(select count(*)::integer from s_told)+(select count(*)::integer from public.stock_operations where kind='collection_year'),0,'a refused command keeps nothing and tells nobody');

-- A correction, for every bottle under the wine. Bottle 14 was added apart, 12 is finished, and one more of them is retired by hand.
alter table public.physical_bottles disable trigger physical_bottles_projection;
update public.physical_bottles set retired=true where id=pg_temp.bottle(14);
alter table public.physical_bottles enable trigger physical_bottles_projection;
insert into s_kept select 'before',jsonb_build_object('bottles',(select jsonb_agg(to_jsonb(b) order by b.id) from public.physical_bottles b),'typed',(select jsonb_agg(to_jsonb(a) order by a.package_id) from public.collection_identity_assertions a),
 'lines',(select jsonb_agg(to_jsonb(l) order by l.id) from public.receipt_lines l),'moves',(select count(*) from public.stock_movements),'events',(select count(*) from public.physical_stock_events),'releases',(select jsonb_agg(to_jsonb(r) order by r.id) from public.pilot_releases r));
set local role authenticated;
select is(pg_temp.shows(1,11)||', '||pg_temp.shows(1,21),'2019 2019 2019 2019 2019, 2019 2019 2019 2019 2019','before: what was typed');
insert into s_kept values('first',pg_temp.send(1,100,pg_temp.command(12,'2018','2019')));
reset role;
create function pg_temp.chain(w integer) returns text language sql security definer as $$ select string_agg(coalesce(c.before_year::text,c.before_kind)||'-'||coalesce(c.after_year::text,c.after_kind),' ' order by c.corrected_at) from public.collection_year_corrections c join s_wine s on s.package=c.package_id where s.n=w $$;
create function pg_temp.newest(w integer) returns public.collection_year_corrections language sql security definer as $$ select c.* from public.collection_year_corrections c join s_wine s on s.package=c.package_id where s.n=w order by c.corrected_at desc limit 1 $$;
select is(pg_temp.kept('first'),jsonb_build_object('version',1,'operationKey',pg_temp.key(100),'replayed',false,'command',pg_temp.command(12,'2018','2019'),'entryId',(pg_temp.newest(1)).id,'state',null,'bottles',4),
 'the answer: four bottles stand under this wine, also the finished, the open and the retired one');
select is((select concat_ws(' ',c.before_kind,c.before_year,c.after_kind,c.after_year,c.owner_tenant_id=w.tenant,c.actor_ref=pg_temp.actor(1),c.corrected_at=o.committed_at,o.kind,o.venue_id is null,c.corrected_at>now() and c.corrected_at<=clock_timestamp())
 from pg_temp.newest(1) c join s_wine w on w.package=c.package_id join public.stock_operations o on o.id=c.operation_id),'year 2019 year 2018 t t t collection_year t t','the row that says so, with the server''s time once it had its locks');
select is((select string_agg(concat_ws(' ',b.was->>'vintage_year',now.vintage_year,to_jsonb(now)=b.was||'{"vintage_year":2018}'),', ') from (select jsonb_array_elements(pg_temp.kept('before')->'releases') was) b join public.pilot_releases now on now.id=(b.was->>'id')::uuid and to_jsonb(now)<>b.was),
 '2019 2018 t','one release has another year and nothing else changed');
select is(jsonb_build_object('bottles',(select jsonb_agg(to_jsonb(b) order by b.id) from public.physical_bottles b),'typed',(select jsonb_agg(to_jsonb(a) order by a.package_id) from public.collection_identity_assertions a),
 'lines',(select jsonb_agg(to_jsonb(l) order by l.id) from public.receipt_lines l),'moves',(select count(*) from public.stock_movements),'events',(select count(*) from public.physical_stock_events)),pg_temp.kept('before')-'releases','bottles and their versions, movements, events, receipts and what was typed stay as they were');
select is((select concat_ws(' ',count(*),min(rows),min(year),min(shown)) from s_told),'1 1 2018 2018','a listener hears it once and reads the new year');
select is(pg_temp.commits('select 1'),'fine','the ledger takes it');
set local role authenticated;
select is(pg_temp.shows(1,11)||', '||pg_temp.shows(1,21)||', '||pg_temp.shows(1,31),'2018 2018 2018 2018 2018, 2019 2019 2019 2019 2019, ? ? ? ? ?','every view has the new year for this wine, and the old one for the others');
select pg_temp.as_user(1);
select is((select count(*)::integer from (select identity_snapshot s,package_id p from public.pilot_stock_bottles union all select identity_snapshot,(identity_snapshot->>'package_id')::uuid from public.pilot_stock_lots union all select identity_snapshot,package_id from public.stock_cellar
 union all select identity_snapshot,package_id from public.pilot_receipt_history union all select identity_snapshot,package_id from public.collection_wines) x join s_wine w on w.package=x.p where w.n=1 and x.s is distinct from w.typed||'{"vintage_kind":"year","vintage_year":2018}'),0,'the year alone differs from what was typed');
select is((select count(*)::integer from public.pilot_releases),0,'the owner can''t read releases, so the views can''t either');
select is((select jsonb_agg(a.identity_snapshot-'package_id'-'release_id'-'wine_id'-'producer_id'-'package_source_id') from public.collection_identity_assertions a join s_wine w on w.package=a.package_id where w.n=1)->0->>'vintage_year','2019','what was typed is still there to read');
select throws_ok($$insert into public.collection_year_corrections select * from public.collection_year_corrections$$,'42501',null,'the owner can''t write a correction');
select is(public.corrected_years(),(select jsonb_build_object(w.package,jsonb_build_object('vintage_kind','year','vintage_year',2018)) from s_wine w where w.n=1),'they read the year of their own wine, and nothing more of the correction');
select is((select concat_ws(' ',coalesce(public.corrected_years()::text,'none'),(select count(*) from public.collection_wines)) from pg_temp.as_user(2)),'none 1','ben reads none of it, and his own wine');
select is(pg_temp.shows(3,11),'','cleo sees nothing of it');

-- The history of its bottles.
select is((select jsonb_build_array(h->'rows'->4,h#>'{bottle,wine}') from (select public.read_personal_bottle_history(pg_temp.bottle(12),null) h from pg_temp.as_user(1)) x),
 jsonb_build_array(jsonb_build_object('kind','year','entryId',pg_temp.kept('first')->'entryId','at',(select h#>'{rows,4,at}' from (select public.read_personal_bottle_history(pg_temp.bottle(12),null) h) x),'before',pg_temp.v('2019'),'after',pg_temp.v('2018')),
  pg_temp.v('2018')||'{"producerName":"Producer 1","wineName":"Wine 1"}'),'the finished bottle has the correction as its last line, and its wine has the new year');
select is(concat_ws('; ',pg_temp.told_of(1,11),pg_temp.told_of(1,12),pg_temp.told_of(1,13),pg_temp.told_of(1,14),pg_temp.told_of(1,21)),
 'added, 2019-2018; added, open 1, pour 2, close 3, 2019-2018; added, open 1, 2019-2018; added, 2019-2018; added','each bottle of this wine has it, and no other');

-- The same key again, and what the first answer survives.
select is(pg_temp.send(1,100,pg_temp.command(12,'2018','2019')),pg_temp.kept('first')||'{"replayed":true}','the same command again: the first answer, though another year stands now than the one seen');
select is(pg_temp.fix(1,100,12,'2017','2019')||', '||pg_temp.fix(1,100,11,'2018','2019')||', '||pg_temp.fix(1,100,12,'2018','2017'),'23505 BOTTLES_KEY_CONFLICT, 23505 BOTTLES_KEY_CONFLICT, 23505 BOTTLES_KEY_CONFLICT','the same key for another year, another bottle or another year seen');
select is(pg_temp.fix(2,100,41,'1999','2150'),'1 corrected','somebody else may have the same key, and a year ahead that was typed can be put right');
select pg_temp.as_user(1);
select throws_ok(format($$select public.pilot_commit_collection(%L,null,pg_temp.key(100),%L)$$,w.tenant,jsonb_build_object('version',1,'kind','move','bottleId',pg_temp.bottle(11),'locationId',w.place,'expectedVersion',0)),'23505','PHYSICAL_OPERATION_CONFLICT','the collection''s own commands see that the key is used') from s_wine w where w.n=1;
reset role;
select is(pg_temp.after(format('update public.tenants set archived_at=now() where id=%L',pg_temp.joined_cellar(1)),1,100,12,'2018','2019'),'42501 BOTTLES_NOT_FOUND','a repeated command finds no bottle either when the collection is archived');
select is(pg_temp.after(format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=%L',pg_temp.joined_cellar(1)),1,100,12,'2018','2019'),'42501 BOTTLES_NOT_FOUND','or the grant is revoked');
create function pg_temp.years_after(p_sql text) returns integer language plpgsql as $$ begin
 execute p_sql;perform pg_temp.as_user(1);raise exception using errcode='ZZ228',message=(select count(*) from jsonb_object_keys(public.corrected_years()));
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
select is(concat_ws(' ',pg_temp.years_after('select 1'),pg_temp.years_after(format('update public.tenants set archived_at=now() where id=%L',pg_temp.joined_cellar(1))),
 pg_temp.years_after(format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=%L',pg_temp.joined_cellar(1))),
 pg_temp.years_after(format('update public.actors set disabled_at=now() where id=%L',pg_temp.actor(1)))),'1 0 0 0','the corrected years go when the collection, the grant or the account does');
select is(pg_temp.after(format('update public.physical_bottles set retired=true where id=%L',pg_temp.bottle(12)),1,100,12,'2018','2019'),'4 again','but the first answer comes back when the bottle is retired');
select is((select count(*)::integer from public.collection_year_corrections c join s_wine w on w.package=c.package_id where w.n=1),1,'none of it wrote a second row');

-- A wine that its owner linked to a page: the page's vintage and the owner's bottles there follow the year. All of it is undone.
create function pg_temp.on_page() returns text language sql as $$ select concat_ws(' ',h#>>'{counts,sealed}',h#>>'{counts,open}',h#>>'{counts,closed}',
 (select string_agg(distinct concat_ws('/',x#>>'{wine,vintageYear}',coalesce((select e.year::text from public.wine_page_editions e where e.edition_id=(x#>>'{page,editionId}')::uuid),'none')),'+') from jsonb_array_elements(h->'rows') x))
 from (select public.read_my_bottles_of_wine(pg_temp.key(9501)) h from pg_temp.as_user(1)) r $$;
create function pg_temp.linked() returns text language plpgsql as $$
declare r text;
begin
 insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.key(9501),p.member_id,'Zz Suite Estate','Hill' from public.member_profiles p where p.actor_id=pg_temp.actor(1);
 insert into public.wine_page_editions(edition_id,wine_id,year) values(pg_temp.key(9502),pg_temp.key(9501),2018),(pg_temp.key(9503),pg_temp.key(9501),2017);
 perform pg_temp.as_user(1);
 r:=public.link_own_wine(pg_temp.key(9504),jsonb_build_object('kind','link','owner',jsonb_build_object('tenantId',pg_temp.joined_cellar(1),'venueId',null),'packageId',(select w.package from s_wine w where w.n=1),'wineId',pg_temp.key(9501)))->>'outcome';
 r:=concat_ws(', ',r,pg_temp.on_page(),pg_temp.fix(1,9505,11,'2017','2018'),pg_temp.on_page(),pg_temp.fix(1,9506,11,'2016','2017'),pg_temp.on_page());
 raise exception using errcode='ZZ228',message=r;
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
select is(pg_temp.linked(),'linked, 1 1 1 2018/2018, 4 corrected, 1 1 1 2017/2017, 4 corrected, 1 1 1 2016/none','the bottles on a wine page move to the vintage of the year that stands, or to none when the page lacks it');

-- Bottles added later copy what was typed, as the ledger demands. The views still say the year that stands.
set local role authenticated;
select pg_temp.add_bottles(1,2010,15,16);
reset role;
select is(pg_temp.commits('select 1'),'fine','bottles can be added after a correction');
select is((select string_agg(pg_temp.y(rl.identity_snapshot),' ') from public.receipt_lines rl join s_wine w on w.package=rl.received_package_id where w.n=1),'2019 2019 2019','their receipt has the first record');
set local role authenticated;
select is(pg_temp.shows(1,15),'2018 2018 2018 2018 2018','and every view the new year');
select is(pg_temp.serve(40,15,'open','{"preservationMethod":"none"}'),'open','stock commands go on as before');
create function pg_temp.emptied() returns text language plpgsql as $$
begin
 perform pg_temp.serve(41,16,'open','{"preservationMethod":"none"}');raise exception using errcode='ZZ228',message=(select count(*) from public.stock_cellar c join s_bottle b on b.lot=c.lot_id where b.n=16);
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
select is(pg_temp.emptied(),'0','a lot without a sealed bottle is still not in the cellar');
select pg_temp.as_user(1);
select is((select count(*)::integer from public.pilot_stock_bottles v where v.bottle_id=pg_temp.bottle(14)),0,'nor a retired bottle in the collection');
select is((select concat_ws(' ',count(*),count(distinct receipt_id),count(*) filter(where reversed)) from public.pilot_receipt_history),'5 5 0','and each receipt is there once, not taken back');
select is(pg_temp.fix(1,101,14,'nv','2018'),'6 corrected','a retired bottle still says which wine it was');
select is(pg_temp.shows(1,11),'nv nv nv nv nv','no vintage');
select pg_temp.as_user(1);
select is((select v.identity_snapshot->'vintage_year' from public.pilot_stock_bottles v where v.bottle_id=pg_temp.bottle(11)),'null'::jsonb,'its year is there and null');
select is(pg_temp.fix(1,102,11,'2018','2019'),'PT409 BOTTLES_CHANGED','what was seen has to be what stands now');
select is(pg_temp.fix(1,102,11,'?','nv')||', '||pg_temp.fix(1,103,11,'2019','?'),'6 corrected, 6 corrected','not known, and back to the first year, with the key of the refused try');
select is(pg_temp.shows(1,11)||', '||pg_temp.shows(1,15),'2019 2019 2019 2019 2019, 2019 2019 2019 2019 2019','the first year stands again');
select is(pg_temp.send(1,100,pg_temp.command(12,'2018','2019'))->>'replayed','true','an old key stays an old key: nothing is corrected again');
select is(concat_ws('; ',pg_temp.told_of(1,11),pg_temp.told_of(1,15)),'added, 2019-2018, 2018-non_vintage, non_vintage-unknown, unknown-2019; added, open 1, 2018-non_vintage, non_vintage-unknown, unknown-2019','every correction is in the history, and a bottle that was added later begins with the next one');
select is(pg_temp.chain(1),
 '2019-2018 2018-non_vintage non_vintage-unknown unknown-2019','the whole chain is kept, oldest first');
-- Each collection has keys of its own.
select pg_temp.add_bottles(3,100,32,32);
select is(pg_temp.fix(1,100,12,'2018','2019'),'4 again','a key that the other collection used since still gives the first answer');
-- Anyone who has a collection, joined or not, in each of their collections.
select is(pg_temp.fix(1,104,31,'1800','?')||', '||pg_temp.fix(3,106,71,'2011','nv'),'2 corrected, 1 corrected','the first year there can be in a second collection, and cleo''s own bottle');
-- What the listener holds. This is one transaction, and a lock that it already has doesn't show again, so it takes somebody whose account
-- and bottles nobody locked before: fay.
reset role;
select is(pg_temp.holds(pg_temp.account(6))||' '||pg_temp.holds(pg_temp.account(1)),'false true','nobody holds fay''s account yet. Ana''s is held since she joined');
insert into s_xmax select b.id,b.xmax::text from public.physical_bottles b union all select l.id,l.xmax::text from public.stock_lots l;
set local role authenticated;
select is(pg_temp.fix(6,105,61,pg_temp.this_year()::text,'2001'),'2 corrected','this year, for fay who never joined');
reset role;
select is((select concat_ws(' ',year=pg_temp.this_year()::text,account,locked) from s_told order by id desc limit 1),'t f 0','the listener holds no account, no bottle and no lot');
select lives_ok($$select 1 from public.physical_bottles where id=pg_temp.bottle(61) for update$$,'her bottle is locked');
select is(pg_temp.locked(),1::bigint,'which the listener would have seen');
select lives_ok($$select 1 from public.stock_lots where id=(select lot from s_bottle where n=61) for update$$,'and her lot');
select is(pg_temp.locked(),2::bigint,'which it would have seen too');
set local role authenticated;
select is(pg_temp.shows(1,31)||', '||pg_temp.shows(6,62),concat_ws(', ','1800 1800 1800 1800 1800',repeat(pg_temp.this_year()||' ',4)||pg_temp.this_year()),'and the views follow');
-- A restaurant's rows are what its receipt says, in the view and in the functions beside it.
select pg_temp.as_user(3);
select is((select concat_ws(' ',v.identity_snapshot=rl.identity_snapshot,pg_temp.y(v.identity_snapshot),c.identity_snapshot=rl.identity_snapshot,h.identity_snapshot=rl.identity_snapshot) from public.pilot_stock_bottles v join public.stock_cellar c on c.lot_id=v.lot_id
 join public.pilot_receipt_history h on h.receipt_id=c.receipt_id join public.receipt_lines rl on rl.receipt_id=c.receipt_id where v.bottle_id=pg_temp.bottle(81)),'t 2020 t t','a restaurant''s bottle');
select is((select public.pilot_stock_live_bottles(b,v,10)->'rows' from pg_temp.approval() x(a uuid,p uuid,b uuid,v uuid)),(select jsonb_agg(to_jsonb(s) order by s.bottle_id) from public.pilot_stock_bottles s where s.venue_id is not null),'the live read of a venue gives the same as the view');
select is((select count(*)::integer from jsonb_object_keys(public.corrected_years())),1,'cleo reads the corrected year of her own wine alone');
-- For a restaurant the views don't even look for a correction.
create function pg_temp.looked(p text) returns integer language plpgsql as $$
declare j json;
begin
 execute 'explain (analyze,verbose,timing off,format json) '||p into j;
 return (select sum((x#>>'{}')::numeric)::integer from jsonb_path_query(j::jsonb,'strict $.** ? (@.Output[*]=="corrected_years()")."Actual Loops"') x);end $$;
select is((select string_agg(v||' '||pg_temp.looked(format('select * from public.%I where venue_id is not null',v))||' '||pg_temp.looked(format('select * from public.%I where venue_id is null',v)),', ' order by v) from unnest(array['pilot_receipt_history','pilot_stock_bottles','pilot_stock_lots','stock_cellar']) v),
 'pilot_receipt_history 0 1, pilot_stock_bottles 0 1, pilot_stock_lots 0 1, stock_cellar 0 1','for a restaurant no corrected year is looked up, for one''s own wine one is');
select is((select concat(p.pronargs,' ',p.provolatile) from pg_proc p where p.proname='corrected_years'),'0 s','the years are asked for once in a query and not for each bottle: the question is the same for all');
reset role;
select is((select count(*) from s_told),(select count(*) from public.collection_year_corrections),'one statement for each correction, and none for a refused or a repeated command');

-- The clock went back: the newest correction is an hour ahead, and the next one still comes after it.
set constraints all immediate;set constraints all deferred;
alter table public.collection_year_corrections disable trigger collection_year_corrections_immutable;
alter table public.stock_operations disable trigger stock_operations_immutable;
update public.stock_operations set committed_at=committed_at+interval '1 hour' where id=(pg_temp.newest(1)).operation_id;
update public.collection_year_corrections set corrected_at=corrected_at+interval '1 hour' where id=(pg_temp.newest(1)).id;
alter table public.collection_year_corrections enable trigger collection_year_corrections_immutable;
alter table public.stock_operations enable trigger stock_operations_immutable;
insert into s_kept select 'ahead',to_jsonb(pg_temp.newest(1));
select is(pg_temp.fix(1,110,11,'2016','2019'),'6 corrected','the clock went back');
select is((select concat_ws(' ',c.after_year,c.corrected_at-(pg_temp.kept('ahead')->>'corrected_at')::timestamptz) from pg_temp.newest(1) c),'2016 00:00:00.000001','the next correction is still the newest, by a microsecond');
select is(pg_temp.shows(1,11),'2016 2016 2016 2016 2016','and the views agree');
select is(pg_temp.serve(112,11,'open','{"preservationMethod":"none"}'),'open','a bottle is opened by the clock that went back');
select is(pg_temp.told_of(1,11),'added, 2019-2018, 2018-non_vintage, non_vintage-unknown, open 1, unknown-2019, 2019-2016','its history goes by the time of a correction, as the contract says');
-- And an opening that is an hour ahead, with a pour after it by the right clock: the pour counts as no earlier, so a correction between the two times comes before both.
create function pg_temp.ahead(opened interval) returns text language plpgsql as $$
begin
 perform pg_temp.serve(113,22,'open','{"preservationMethod":"none"}');perform pg_temp.serve(120+i,22,'pour','{"amountMl":100}') from generate_series(1,6) i;perform pg_temp.fix(1,115,22,'2015','2019');
 set local session_replication_role=replica;
 update public.physical_stock_events e set recorded_at=(pg_temp.newest(2)).corrected_at+opened where e.bottle_id=pg_temp.bottle(22) and e.event_kind='open';
 set local session_replication_role=origin;
 raise exception using errcode='ZZ228',message=pg_temp.told_of(1,22);
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
select is(pg_temp.ahead('1 hour'),'added, 2019-2015, open 1, pour 2, pour 3, pour 4, pour 5, pour 6, pour 7','what the clock put out of order keeps its own order');
select is(pg_temp.ahead('0'),'added, open 1, pour 2, pour 3, pour 4, pour 5, pour 6, pour 7, 2019-2015','and at the same moment a correction comes last');

create function pg_temp.undone(p_first text,k integer,p_new text) returns text language plpgsql as $$
begin
 execute p_first;raise exception using errcode='ZZ228',message=pg_temp.fix(1,k,21,p_new,'2019')||(select concat_ws(' ','',c.corrected_at<=clock_timestamp(),c.corrected_at>(select max(h.received_at) from public.pilot_receipt_history h where h.package_id=c.package_id)) from pg_temp.newest(2) c);
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
alter table public.receipts disable trigger receipts_immutable;
select is(pg_temp.undone('update public.receipts r set received_at=received_at+interval ''1 hour'' from public.receipt_lines l,s_wine w where l.receipt_id=r.id and w.package=l.received_package_id and w.n<>2',111,'2016'),'2 corrected t t','the time of another wine doesn''t follow it, or its receipts');
select is(pg_temp.undone('update public.receipts set received_at=received_at+interval ''1 hour''',111,'2016'),'2 corrected f t','a correction is later than the receipts of its bottles, also when the clock went back');
-- A year begins at 10:00 on the last day of the year before, in UTC. The command asks that of the clock, also when its own time has to lie ahead.
select is((select string_agg(stock_internal.vintage_begun(2027::smallint,x.t::timestamptz)::text,' ') from unnest(array['2026-12-31 09:59:59.999999Z','2026-12-31 10:00Z']) x(t)),'false true','a year has begun once it has in the first place on earth, and not a microsecond before');
select is((select string_agg(pg_temp.undone('update public.receipts set received_at=received_at+interval ''1 year''',111,x.y::text),', ' order by x.y desc) from (values(pg_temp.this_year()),(pg_temp.this_year()+1)) x(y)),'22023 BOTTLES_DATE_AHEAD, 2 corrected f t','next year has not begun when a receipt is dated in it');
alter table public.receipts enable trigger receipts_immutable;

-- What the ledger takes at commit. Rows written by hand for wine 2, from 2019 to 2018, as the command writes them, then each with one thing wrong.
create function pg_temp.forge(p_row jsonb default '{}',p_command jsonb default '{}',p_result jsonb default '{}',p_release integer default 2018,p_more text default 'select 1',p_payload jsonb default '[]',at_time timestamptz default clock_timestamp(),p_tenant uuid default null) returns text language plpgsql as $$
declare w s_wine%rowtype;g public.scope_grants%rowtype;c jsonb;r public.collection_year_corrections%rowtype;op uuid:=pg_temp.key(500);
begin
 select * into w from s_wine where n=2;select * into g from public.scope_grants x where x.tenant_id=coalesce(p_tenant,w.tenant);
 c:=pg_temp.command(21,'2018','2019')||p_command;
 perform stock_internal.save_physical_operation(op,g.tenant_id,null,pg_temp.key(501),g,'collection_year',stock_internal.command_payload(g.tenant_id,null,g.actor_id,c)||p_payload,
  jsonb_build_object('version',1,'operationKey',pg_temp.key(501),'replayed',false,'command',c,'entryId',pg_temp.key(502),'state',null,'bottles',2)||p_result,at_time);
 update public.pilot_releases set vintage_year=p_release where id=(select release_id from public.pilot_packages where id=w.package);
 r:=jsonb_populate_record(null::public.collection_year_corrections,jsonb_build_object('id',pg_temp.key(502),'owner_tenant_id',w.tenant,'package_id',w.package,'actor_ref',g.actor_id,'operation_id',op,
  'before_kind','year','before_year',2019,'after_kind','year','after_year',2018,'corrected_at',at_time)||p_row);
 insert into public.collection_year_corrections select r.*;
 execute replace(p_more,'{op}',op::text);
 set constraints stock_operations_integrity,collection_year_corrections_integrity immediate;raise exception using errcode='ZZ228',message='fine';
exception when check_violation then return case when sqlerrm like '%violates check constraint%' then 'table check' else sqlerrm end;when sqlstate 'ZZ228' then return sqlerrm;end $$;
select is(pg_temp.forge()||', '||pg_temp.forge(p_result=>'{"bottles":1}'),'fine, fine','rows as the command writes them, also when a bottle was added since');
select is((select string_agg(x.why,', ') from (values
 (pg_temp.forge(p_release=>2017),'the release has another year'),(pg_temp.forge(p_row=>'{"before_year":2017}',p_command=>'{"seen":{"vintageKind":"year","vintageYear":2017}}'),'it does not start from what was typed'),
 (pg_temp.forge(p_row=>'{"after_year":2016}',p_release=>2016),'the row says another year than the command'),(pg_temp.forge(p_command=>'{"seen":{"vintageKind":"year","vintageYear":2017}}'),'another year was seen'),
 (pg_temp.forge(p_command=>jsonb_build_object('bottleId',pg_temp.bottle(11))),'a bottle of another wine'),(pg_temp.forge(p_command=>'{"more":1}'),'an odd command'),(pg_temp.forge(p_command=>'{"kind":"move"}'),'another command'),(pg_temp.forge(p_payload=>'[1]'),'more in the payload'),(pg_temp.forge(p_tenant=>pg_temp.cellar(11)),'an operation of the other collection'),
 (pg_temp.forge(p_row=>jsonb_build_object('actor_ref',pg_temp.actor(2))),'another actor'),(pg_temp.forge(p_row=>jsonb_build_object('corrected_at',clock_timestamp()-interval '1 day')),'another time'),
 (pg_temp.forge(p_result=>'{"bottles":3}'),'more bottles than there are'),(pg_temp.forge(p_result=>'{"bottles":0}'),'no bottle'),(pg_temp.forge(p_result=>'{"bottles":"2"}'),'bottles as text'),(pg_temp.forge(p_result=>'{"bottles":1.5}'),'half a bottle'),(pg_temp.forge(p_result=>'{"bottles":null}'),'bottles null'),
 (pg_temp.forge(p_result=>'{"replayed":true}'),'replayed at once'),(pg_temp.forge(p_result=>'{"more":1}'),'more in the answer'),(pg_temp.forge(p_result=>jsonb_build_object('entryId',pg_temp.key(9))),'another entry'),
 (pg_temp.forge(p_more=>format('insert into public.stock_movements select gen_random_uuid(),m.owner_tenant_id,null,%L,m.receipt_id,''close'',m.actor_id,m.grant_id,m.grant_scope_kind,m.occurred_at,''Synthetic'',null,null from public.stock_movements m join s_bottle b on b.n=21 join public.stock_postings p on p.movement_id=m.id and p.lot_id=b.lot limit 1','{op}')),'a movement'),
 (pg_temp.forge(p_more=>'insert into public.receipts select (jsonb_populate_record(r,''{"id":"{op}","operation_id":"{op}"}'')).* from public.receipts r join s_wine w on w.tenant=r.owner_tenant_id where w.n=2 limit 1'),'a receipt'))
 x(answer,why) where x.answer is distinct from 'COLLECTION_YEAR_BINDING'),null,'anything else is refused at commit');
select is(pg_temp.forge(p_more=>'insert into public.physical_stock_events select (jsonb_populate_record(e,''{"id":"{op}","operation_id":"{op}"}'')).* from public.physical_stock_events e limit 1'),'PHYSICAL_MOVEMENT_BINDING','and an event by an older check');
-- After two true corrections, 2019 to 2018 to 2017, a third is written with a time between them, and one before them.
create function pg_temp.squeezed() returns text language plpgsql as $$
declare t timestamptz;
begin
 perform pg_temp.fix(1,120,21,'2018','2019'),pg_temp.fix(1,121,21,'2017','2018');select min(c.corrected_at) into t from public.collection_year_corrections c join s_wine w on w.package=c.package_id where w.n=2;
 raise exception using errcode='ZZ228',message=concat_ws(', ',pg_temp.forge('{"before_year":2018,"after_year":2010}','{"vintageYear":2010,"seen":{"vintageKind":"year","vintageYear":2018}}','{}',2017,at_time=>t+interval '1 microsecond'),
  pg_temp.forge('{"after_year":2010}','{"vintageYear":2010}','{}',2017,at_time=>t-interval '1 microsecond'));
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
select is(pg_temp.squeezed(),'COLLECTION_YEAR_BINDING, COLLECTION_YEAR_BINDING','no correction can be put between two others, or before them');
select lives_ok('select stock_internal.check_operation(c.operation_id) from public.collection_year_corrections c','and each one still holds beside those that came after it');
select is(pg_temp.commits(format('insert into public.collection_year_corrections(owner_tenant_id,package_id,actor_ref,operation_id,before_kind,before_year,after_kind,after_year,corrected_at)
 select w.tenant,w.package,pg_temp.actor(1),(select o.id from public.stock_operations o where o.owner_tenant_id=w.tenant and o.kind=''collection_location'' limit 1),''year'',2019,''year'',2018,clock_timestamp() from s_wine w where w.n=2')),'COLLECTION_YEAR_BINDING','a correction belongs to its own kind of operation');
select is(pg_temp.commits(format('insert into public.stock_operations select gen_random_uuid(),o.owner_tenant_id,null,gen_random_uuid(),o.actor_id,o.grant_id,o.grant_scope_kind,o.kind,1,o.canonical_payload,o.payload_sha256,o.result,o.committed_at from public.stock_operations o where o.operation_key=%L',pg_temp.key(101))),
 'COLLECTION_YEAR_BINDING','and an operation of that kind has its correction');
select is((select string_agg(x.why,', ') from (values (pg_temp.forge(p_row=>jsonb_build_object('after_year',pg_temp.this_year()+1)),'a year ahead'),(pg_temp.forge(p_row=>'{"after_year":null}'),'a year without a number'),(pg_temp.forge(p_row=>'{"after_kind":"unknown"}'),'a number without a year'),
 (pg_temp.forge(p_row=>'{"after_year":2019}'),'the same year'),(pg_temp.forge(p_row=>'{"after_year":1799}'),'before 1800'),(pg_temp.forge(p_row=>'{"before_kind":"nv","before_year":null}'),'an unknown kind'),(pg_temp.forge(p_row=>'{"before_year":2201}'),'an odd year before'),
 (pg_temp.forge(p_row=>'{"before_kind":"unknown"}'),'a number before without a year'),(pg_temp.forge(p_row=>'{"before_year":null}'),'a year before without a number'),(pg_temp.forge(p_row=>'{"after_kind":"nv","after_year":null}'),'an unknown kind after')) x(answer,why)
 where x.answer is distinct from 'table check'),null,'the table refuses what is no correction');
select is(pg_temp.forge(p_more=>'insert into public.stock_operations select gen_random_uuid(),o.owner_tenant_id,null,gen_random_uuid(),o.actor_id,o.grant_id,o.grant_scope_kind,o.kind,1,o.canonical_payload,sha256(''x''),o.result,o.committed_at from public.stock_operations o where o.kind=''collection_photo'' or o.id=''{op}'''),
 'PHYSICAL_OPERATION_INTEGRITY','the older checks still run');
select throws_ok('update public.collection_year_corrections set after_year=2000','23514','STOCK_HISTORY_IMMUTABLE','a correction never changes');
select throws_ok('delete from public.collection_year_corrections','23514','STOCK_HISTORY_IMMUTABLE','and never goes');
select is(pg_temp.commits('select 1'),'fine','the whole ledger holds');
create function pg_temp.broken() returns text language plpgsql as $$
begin
 create or replace function stock_internal.lock_physical_scope(p_tenant uuid,p_venue uuid,p_capability text) returns public.scope_grants language plpgsql security definer set search_path='' as $f$ begin raise exception using errcode='42501',message='permission denied for table tenants';end $f$;
 raise exception using errcode='ZZ228',message=pg_temp.fix(1,130,21,'2018','2019');
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
select is(pg_temp.broken(),'42501 permission denied for table tenants','a fault isn''t told as a missing bottle');
create temporary sequence s_asked;
create function pg_temp.turned_off() returns text language plpgsql as $$
begin
 create or replace function member_internal.own_actor() returns uuid language plpgsql volatile security definer set search_path='' as $f$ begin
  if nextval('pg_temp.s_asked')>1 then raise exception using errcode='42501',message='SETUP_ACTOR_DISABLED';end if;return null;end $f$;
 create or replace function stock_internal.lock_physical_scope(p_tenant uuid,p_venue uuid,p_capability text) returns public.scope_grants language plpgsql security definer set search_path='' as $f$ begin raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end $f$;
 raise exception using errcode='ZZ228',message=pg_temp.fix(1,130,21,'2018','2019');
exception when sqlstate 'ZZ228' then return sqlerrm;end $$;
select is(pg_temp.turned_off(),'42501 SETUP_ACTOR_DISABLED','an account that was turned off while the command waited is told so');
-- Going down stops while a correction is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.collection_year_corrections) or exists(select 1 from public.stock_operations where kind='collection_year') then
  raise exception using errcode='55000',message='PERSONAL_WINE_YEAR_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PERSONAL_WINE_YEAR_DOWN_REQUIRES_NO_ROWS','the down file refuses');
select * from finish();
