-- 0230: one's own bottles that are gone. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps
-- this file in BEGIN ... ROLLBACK. 1 ana is a member with two collections beside the one from joining, 2 ben never joined and has one
-- without the right to serve, 3 has an actor and nothing else, 4 never had an actor.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f230a100-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f230a200-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.home(i integer) returns uuid language sql immutable as $$ select ('f230a300-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select a.id from public.actors a where a.auth_user_id=pg_temp.account(i) $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create temporary table s_bottle(name text primary key,id uuid);
create temporary table s_id(what text primary key,id uuid);
create function pg_temp.id(b text) returns uuid language sql as $$ select x.id from s_bottle x where x.name=b $$;
create function pg_temp.keep(who integer,home uuid,k integer,c jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.pilot_commit_collection(home,null,pg_temp.key(k),c||'{"version":1}');end $$;
-- A wine, a place, and a delivery of these bottles. Uses the keys k to k+2.
create function pg_temp.fill(who integer,home uuid,k integer,names text[],wine text,place text) returns void language plpgsql as $$
declare p jsonb;l jsonb;added jsonb;
begin
 p:=pg_temp.keep(who,home,k,jsonb_build_object('kind','identity','producerName','Synthetic estate','wineName',wine,'vintageKind','year','vintageYear',2019,'volumeMl',750,'sourceRef','Synthetic label','rights','owner-created','consent',true,'consentVersion','collection-v1'))->'packageId';
 l:=pg_temp.keep(who,home,k+1,jsonb_build_object('kind','location','name',place,'parentLocationId',null,'locationKind','personal_cellar'))->'locationId';
 added:=pg_temp.keep(who,home,k+2,jsonb_build_object('kind','add','packageId',p,'packageCount',cardinality(names),'locationId',l,'sourceRef','Synthetic delivery','consent',true,'consentVersion','collection-v1'));
 insert into s_bottle select n,(added->'bottleIds'->>(i::integer-1))::uuid from unnest(names) with ordinality u(n,i);
 insert into s_id values(wine||' at '||place,(p#>>'{}')::uuid),(place,(l#>>'{}')::uuid);
end $$;
create function pg_temp.out(who integer,k integer,b text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.take_out_personal_bottle(pg_temp.key(k),
 jsonb_build_object('kind','take_out','bottleId',pg_temp.id(b),'expectedVersion',(select x.state_version from public.physical_bottles x where x.id=pg_temp.id(b)),'reason','lost','note',null))->>'kind';end $$;
create function pg_temp.back(who integer,k integer,b text,undoes integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.take_out_personal_bottle(pg_temp.key(k),
 jsonb_build_object('kind','put_back','bottleId',pg_temp.id(b),'expectedVersion',(select x.state_version from public.physical_bottles x where x.id=pg_temp.id(b)),'undoesKey',pg_temp.key(undoes),'sameBottleHere',true));return 'back';end $$;
-- An answer, a refusal as text, the names of the bottles in an answer in order, and these names by their id.
create function pg_temp.read(who integer,after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_my_gone_bottles(after);end $$;
create function pg_temp.look(who integer,after text) returns text language sql as $$ select pg_temp.said(format('select pg_temp.read(%s,%L)',who,after)) $$;
create function pg_temp.names(j jsonb) returns text language sql as $$ select string_agg(coalesce((select s.name from s_bottle s where s.id=(x->>'bottleId')::uuid),'?'),' ' order by n) from jsonb_array_elements(j->'rows') with ordinality l(x,n) $$;
create function pg_temp.sorted(variadic w text[]) returns text language sql as $$ select string_agg(s.name,' ' order by s.id) from s_bottle s where s.name=any(w) $$;
create function pg_temp.nothing() returns jsonb language sql as $$ select '{"rows":[],"next":null}'::jsonb $$;

insert into member_internal.accounts(account_id) values(pg_temp.account(1));
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-230a-'||i||'@example.test',now(),now(),now() from generate_series(1,4) i;
insert into public.actors(auth_user_id) select pg_temp.account(i) from generate_series(2,3) i on conflict do nothing;
delete from public.actors where auth_user_id=pg_temp.account(4);
select pg_temp.as_user(1);
select isnt(public.join_terroir(pg_temp.key(1),'ana_0230','Ana',true,'age-1','US',true,'membership-test-1'),null,'ana joined');
insert into public.tenants(id,kind,name) select pg_temp.home(i),'personal','Synthetic collection '||i from generate_series(1,3) i;
insert into public.personal_contexts(id,owner_actor_id) select pg_temp.home(i),pg_temp.actor(case i when 3 then 2 else 1 end) from generate_series(1,3) i;
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,can_manage_collection,granted_by_actor_id)
 select p.owner_actor_id,p.id,'personal','personal','owner',p.id<>pg_temp.home(3),true,p.owner_actor_id from public.personal_contexts p where p.id::text like 'f230a300-%';
select pg_temp.fill(1,pg_temp.home(1),10,array['a1','a2','a3','a4'],'Hill','Cellar');
select pg_temp.fill(1,pg_temp.home(2),20,array['b1','b2'],'Valley','Attic');
select pg_temp.fill(2,pg_temp.home(3),30,array['c1','c2'],'Hill','Shed');

-- Rights.
select is((select string_agg(r,' ') from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.read_my_gone_bottles(text)','execute')),'authenticated','only signed-in people');
select is((select provolatile::text||' '||prosecdef||' '||array_to_string(proconfig,',') from pg_proc where oid='public.read_my_gone_bottles(text)'::regprocedure),'s true search_path=""','it reads only, as its owner');

-- What is taken out is listed, and what is put back is not.
select is(pg_temp.read(1),pg_temp.nothing(),'nothing is gone yet');
select lives_ok($$select pg_temp.out(1,40,'a2'),pg_temp.out(1,41,'a1'),pg_temp.out(1,42,'b1'),pg_temp.out(2,43,'c1')$$,'four bottles are taken out');
select is(pg_temp.names(pg_temp.read(1)),pg_temp.sorted('a1','a2','b1'),'those of all collections, by id');
select is(pg_temp.names(pg_temp.read(2)),'c1','the other person has theirs, without a profile');
select is((select string_agg(k,' ' order by k) from jsonb_object_keys(pg_temp.read(1)) k)||' '||(pg_temp.read(1)->'next')::text,'next rows null','what an answer has, on one page');
select is((select count(*)::integer from jsonb_array_elements(pg_temp.read(1)->'rows') x where x=public.read_personal_bottle_history((x->>'bottleId')::uuid)->'bottle'),3,'each row is the bottle as its own page has it');
select is((select x-'bottleId' from jsonb_array_elements(pg_temp.read(1)->'rows') x where x->>'bottleId'=pg_temp.id('a1')::text),jsonb_build_object('capacityMl',750,'gone',true,'canService',true,'slot',null,'page',null,
 'wine','{"producerName":"Synthetic estate","wineName":"Hill","vintageKind":"year","vintageYear":2019}'::jsonb,'state','{"status":"sealed","remainingMl":750,"version":1}'::jsonb,
 'place',jsonb_build_object('locationId',(select id from s_id where what='Cellar'),'path',array['Cellar'])),'sealed and full, with the place where it was');
select is(pg_temp.read(2)#>'{rows,0,canService}','false','without the right to serve it says so');
select is(pg_temp.back(1,44,'a2',40),'back','one turns up');
select is(pg_temp.names(pg_temp.read(1)),pg_temp.sorted('a1','b1'),'and is not listed any more');
select lives_ok($$select pg_temp.out(1,45,'a2')$$,'it goes again');
select is(pg_temp.names(pg_temp.read(1)),pg_temp.sorted('a1','a2','b1'),'and is listed once');

-- The version and the key of its history are enough to put back a bottle that was found in the list.
create function pg_temp.found() returns text language plpgsql as $$ declare x jsonb;h jsonb;begin
 select r into x from jsonb_array_elements(pg_temp.read(2)->'rows') r;
 select r into h from jsonb_array_elements(public.read_personal_bottle_history((x->>'bottleId')::uuid)->'rows') r where r->>'kind'='take_out';
 perform public.take_out_personal_bottle(pg_temp.key(46),jsonb_build_object('kind','put_back','bottleId',x->'bottleId','expectedVersion',x#>'{state,version}','undoesKey',h->'operationKey','sameBottleHere',true));
 return (public.read_personal_bottle_history((x->>'bottleId')::uuid)#>>'{bottle,gone}')||' '||(pg_temp.read(2)=pg_temp.nothing());end $$;
select is(pg_temp.found(),'false true','a bottle from the list is put back');

-- The wine page that its owner linked, and a year that was corrected meanwhile.
insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.key(900),p.member_id,'Zz Suite Estate','Hill' from public.member_profiles p where p.actor_id=pg_temp.actor(1);
insert into public.wine_page_editions(edition_id,wine_id,year) values(pg_temp.key(901),pg_temp.key(900),2019),(pg_temp.key(902),pg_temp.key(900),2018);
select pg_temp.as_user(1);
select is(public.link_own_wine(pg_temp.key(50),jsonb_build_object('kind','link','owner',jsonb_build_object('tenantId',pg_temp.home(1),'venueId',null),'packageId',(select id from s_id where what='Hill at Cellar'),'wineId',pg_temp.key(900)))->>'outcome','linked','the wine is linked');
create function pg_temp.page(b text) returns text language sql as $$ select (x#>>'{wine,vintageYear}')||' '||coalesce(x->>'page','none') from jsonb_array_elements(pg_temp.read(1)->'rows') x where x->>'bottleId'=pg_temp.id(b)::text $$;
select is(pg_temp.page('a1'),'2019 '||jsonb_build_object('wineId',pg_temp.key(900),'editionId',pg_temp.key(901))::text,'a bottle that is gone still has its wine page');
select is(pg_temp.page('b1'),'2019 none','one of another wine has none');
select lives_ok(format('select public.correct_personal_wine_year(%L,%L)',pg_temp.key(51),jsonb_build_object('kind','correct_year','bottleId',pg_temp.id('a3'),'vintageKind','year','vintageYear',2018,'seen','{"vintageKind":"year","vintageYear":2019}'::jsonb)),'the year is corrected from another bottle');
select is(pg_temp.page('a1'),'2018 '||jsonb_build_object('wineId',pg_temp.key(900),'editionId',pg_temp.key(902))::text,'which counts for the one that is gone');

-- One that a count did not find is gone too. Its history has no line of that.
set local session_replication_role=replica;update public.physical_bottles set retired=true where id=pg_temp.id('b2');set local session_replication_role=origin;
select is(pg_temp.names(pg_temp.read(1)),pg_temp.sorted('a1','a2','b1','b2'),'one that is gone in another way is listed');
-- Open and finished ones too.
create function pg_temp.opened() returns text language plpgsql as $$ declare j jsonb;begin
 set local session_replication_role=replica;update public.physical_bottles set status='open',remaining_ml=300 where id=pg_temp.id('b2');set local session_replication_role=origin;
 select x->'state' into j from jsonb_array_elements(pg_temp.read(1)->'rows') x where x->>'bottleId'=pg_temp.id('b2')::text;raise exception using errcode='ZZ230',message=j;exception when sqlstate 'ZZ230' then return sqlerrm;end $$;
select is(pg_temp.opened()::jsonb,'{"status":"open","remainingMl":300,"version":0}','as it stands');

-- Pages of a hundred.
select is(pg_temp.keep(1,pg_temp.home(1),60,jsonb_build_object('kind','add','packageId',(select id from s_id where what='Hill at Cellar'),'packageCount',100,'locationId',(select id from s_id where what='Cellar'),'sourceRef','Synthetic delivery','consent',true,'consentVersion','collection-v1'))->>'action','add','a hundred more');
insert into s_bottle select 'm'||row_number() over(order by b.lot_ordinal),b.id from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id where l.owner_tenant_id=pg_temp.home(1) and not exists(select 1 from s_bottle s where s.id=b.id);
set local session_replication_role=replica;update public.physical_bottles b set retired=true from s_bottle s where s.id=b.id and s.name ~ '^m' and s.name not in ('m1','m2','m3','m4');set local session_replication_role=origin;
select is(jsonb_array_length(pg_temp.read(1)->'rows')||' '||(pg_temp.read(1)->'next')::text,'100 null','a hundred are one page');
set local session_replication_role=replica;update public.physical_bottles set retired=true where id=(select max(s.id::text)::uuid from s_bottle s where s.name in ('m1','m2'));set local session_replication_role=origin;
create temporary table s_first as select pg_temp.read(1) j;
select is((select j->>'next' from s_first),(select 'gone/'||(j#>>'{rows,99,bottleId}') from s_first),'with one more the place is the last bottle of the first page');
create temporary table s_second as select pg_temp.read(1,(select j->>'next' from s_first)) j;
select is((select jsonb_array_length(j->'rows')||' '||(j->'next')::text from s_second),'1 null','and the second page has that one');
select is((select pg_temp.names(f.j)||' '||pg_temp.names(s.j) from s_first f,s_second s),(select string_agg(s.name,' ' order by s.id) from s_bottle s join public.physical_bottles b on b.id=s.id and b.retired where s.name !~ '^c'),'in one order, each once');
set local session_replication_role=replica;update public.physical_bottles set retired=false where id=(select (j#>>'{rows,99,bottleId}')::uuid from s_first);set local session_replication_role=origin;
select is(pg_temp.read(1,(select j->>'next' from s_first)),(select j from s_second),'the next page goes on from there, also when that one was put back');

-- Requests.
select is(pg_temp.look(1,a),'22023 BOTTLES_REQUEST_INVALID','no place: '||a) from s_first f,lateral unnest(array['','made up','gone','gone/','gone/x',substr(f.j->>'next',6),'sealed/'||substr(f.j->>'next',6),'open/'||substr(f.j->>'next',6),(f.j->>'next')||'/',upper(f.j->>'next'),
 (f.j->>'next')||chr(10),'gone/'||pg_temp.id('c1'),'gone/'||pg_temp.key(99)]) a;
select is(pg_temp.look(2,(select j->>'next' from s_first)),'22023 BOTTLES_REQUEST_INVALID','nor one of another person');

-- Every collection of a person, as long as they may manage it. A restaurant's bottle is in none.
create function pg_temp.homes() returns text language sql as $$ select string_agg(distinct x#>>'{place,path,0}',' ' order by x#>>'{place,path,0}') from jsonb_array_elements(pg_temp.read(1)->'rows') x $$;
select is(pg_temp.homes(),'Attic Cellar','two collections');
update public.scope_grants set can_manage_collection=false where tenant_id=pg_temp.home(2);
select is(pg_temp.homes(),'Cellar','without the right to manage it, none of that one');
update public.scope_grants set can_manage_collection=true where tenant_id=pg_temp.home(2);
update public.tenants set archived_at=now() where id=pg_temp.home(2);
select is(pg_temp.homes(),'Cellar','nor of a collection that is archived');
update public.tenants set archived_at=null where id=pg_temp.home(2);
select is(pg_temp.homes(),'Attic Cellar','then both again');
update public.scope_grants set revoked_at=now(),revoked_by_actor_id=pg_temp.actor(1) where tenant_id=pg_temp.home(2);
select is(pg_temp.homes(),'Cellar','and one after the right was taken back');
-- A grant that somebody else has on a collection neither shows it to them nor lists a bottle twice.
set local session_replication_role=replica;
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,can_manage_collection,granted_by_actor_id) values(pg_temp.actor(3),pg_temp.home(1),'personal','personal','owner',true,true,pg_temp.actor(1));
set local session_replication_role=origin;
select is(pg_temp.read(3),pg_temp.nothing(),'a grant on the collection of another person shows nothing');
select is(pg_temp.names(pg_temp.read(1)),(select string_agg(s.name,' ' order by s.id) from s_bottle s join public.physical_bottles b on b.id=s.id and b.retired where s.name !~ '^[bc]'),'and lists no bottle twice');
set local session_replication_role=replica;
insert into public.tenants(id,kind,name) values(pg_temp.home(8),'business','Synthetic restaurant');
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,can_count,can_manage_collection,granted_by_actor_id) values(pg_temp.actor(3),pg_temp.home(8),'business','business_all','owner',true,true,true,pg_temp.actor(3));
update public.stock_lots set owner_tenant_id=pg_temp.home(8) where id=(select b.lot_id from public.physical_bottles b where b.id=pg_temp.id('c1'));
update public.physical_bottles set owner_tenant_id=pg_temp.home(8),retired=true where id=pg_temp.id('c1');
set local session_replication_role=origin;
select is(pg_temp.read(3),pg_temp.nothing(),'whoever runs a restaurant gets none of its bottles');

-- Who asks.
select is(pg_temp.read(4),pg_temp.nothing(),'an account that never had an actor has none');
select is(pg_temp.look(4,(select j->>'next' from s_first)),'22023 BOTTLES_REQUEST_INVALID','and no place either');
update public.actors set disabled_at=now() where id=pg_temp.actor(2);
select is(pg_temp.look(2,'made up'),'42501 SETUP_ACTOR_DISABLED','an account that is turned off is told so first');
select set_config('request.jwt.claims','',true);
select is(pg_temp.said('select public.read_my_gone_bottles()'),'42501 SETUP_AUTH_REQUIRED','signed out');
select * from finish();
