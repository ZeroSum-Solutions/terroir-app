-- 0226: one's own bottles of a wine. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this
-- file in BEGIN ... ROLLBACK. The people, bottles and helpers are those of the suite of 0212: 1 has a cellar and joined, 2 has a cellar too and
-- never joined, 3 has neither.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql

create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f2262000',i) $$;
create function pg_temp.actor(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1532000',i) $$;
create function pg_temp.cellar(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1544000',i) $$;
create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid('f1531000',i),'role','authenticated')::text,true) $$;
-- "ok" or the refusal, with its detail.
create function pg_temp.said(q text) returns text language plpgsql as $$ declare d text;begin execute q;return 'ok';exception when others then get stacked diagnostics d=pg_exception_detail;return sqlstate||' '||sqlerrm||coalesce(' '||nullif(d,''),'');end $$;
create temporary table s_id(what text primary key,id uuid);
create function pg_temp.id(p_what text) returns uuid language sql as $$ select s.id from s_id s where s.what=p_what $$;

insert into public.tenants(id,kind,name) values(pg_temp.cellar(2),'personal','Synthetic second cellar');
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.cellar(2),pg_temp.actor(2));
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_manage_collection,granted_by_actor_id)
 values(pg_temp.uid('f1546000',2),pg_temp.actor(2),pg_temp.cellar(2),'personal','personal','owner',true,pg_temp.actor(2));
insert into member_internal.accounts(account_id) values(pg_temp.uid('f1531000',1));
select pg_temp.as_actor(1);
select isnt(public.join_terroir(pg_temp.key(1),'rae_0226','Rae',true,'age-1','US',true,'membership-test-1'),null,'1 joined');

-- The collection's own commands: a wine, two places for 1, and a wine and a place for 2.
create function pg_temp.stock(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_actor(who);return public.pilot_commit_collection(pg_temp.cellar(who),null,pg_temp.key(k),'{"version":1}'::jsonb||c);end $$;
create function pg_temp.wine(who integer,k integer,kind text default 'year',year integer default 2020,name text default 'Hill') returns uuid language sql as $$ select (pg_temp.stock(who,k,jsonb_build_object('kind','identity','producerName','Made up','wineName',name,'vintageKind',kind,'vintageYear',year,
 'volumeMl',750,'sourceRef','Made up','rights','owner-created','consent',true,'consentVersion','collection-v1'))->>'packageId')::uuid $$;
create function pg_temp.place(who integer,k integer,n text) returns uuid language sql as $$ select (pg_temp.stock(who,k,jsonb_build_object('kind','location','name',n,'parentLocationId',null,'locationKind','personal_cellar'))->>'locationId')::uuid $$;
create function pg_temp.add(who integer,k integer,package uuid,place uuid,n integer) returns jsonb language sql as $$ select pg_temp.stock(who,k,jsonb_build_object('kind','add','packageId',package,'packageCount',n,'locationId',place,
 'sourceRef','Made up','consent',true,'consentVersion','collection-v1'))->'bottleIds' $$;
insert into s_id values('wine',pg_temp.wine(1,2)),('their wine',pg_temp.wine(2,3));
insert into s_id values('cellar',pg_temp.place(1,4,'Cellar')),('kitchen',pg_temp.place(1,5,'Kitchen')),('their place',pg_temp.place(2,6,'Cellar'));
-- Requests. A row as text: columns, holds, and whether it is a pile.
create function pg_temp.row(columns integer,holds integer default 1,pile boolean default false,missing jsonb default '[]') returns jsonb language sql as $$
 select jsonb_build_object('columns',columns,'holds',holds,'pile',pile,'missing',missing,'height',10) $$;
create function pg_temp.run(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_actor(who);return public.run_storage_command(pg_temp.cellar(who),pg_temp.key(k),c);end $$;
create function pg_temp.unit(rows jsonb,place uuid default pg_temp.id('cellar'),photo jsonb default null,name text default 'Rack') returns jsonb language sql as $$
 select jsonb_build_object('kind','create_unit','name',name,'look','rack','placeId',place,'photo',photo,'rows',rows) $$;
-- A slot is [row, column, place].
create function pg_temp.slot(s jsonb) returns jsonb language sql as $$ select case when s<>'null' then jsonb_build_object('row',s->0,'column',s->1,'place',s->2) end $$;
create function pg_temp.move(bottle text,was jsonb,goes jsonb,unit text default 'rack') returns jsonb language sql as $$
 select jsonb_build_object('bottleId',pg_temp.id(bottle),'from',pg_temp.slot(was)||jsonb_build_object('unitId',pg_temp.id(unit)),'to',pg_temp.slot(goes)) $$;
create function pg_temp.arrange(v integer,variadic moves jsonb[]) returns jsonb language sql as $$ select jsonb_build_object('kind','arrange','unitId',pg_temp.id('rack'),'expectedVersion',v,'moves',to_jsonb(moves)) $$;
create function pg_temp.keys(j jsonb) returns text language sql as $$ select string_agg(k,' ' order by k) from jsonb_object_keys(j) k $$;
create function pg_temp.serve(k integer,bottle text,extra jsonb) returns text language plpgsql as $$ declare b public.physical_bottles%rowtype;j jsonb;begin
 perform pg_temp.as_actor(1);select * into b from public.physical_bottles where id=pg_temp.id(bottle);
 j:=public.pilot_commit_physical_service(pg_temp.cellar(1),null,pg_temp.key(k),jsonb_build_object('version',1,'operationKey',pg_temp.key(k),'actorId',pg_temp.actor(1),'tenantId',pg_temp.cellar(1),'venueId',null,'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,
  'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status)||extra);
 set constraints all immediate;set constraints all deferred;
 return j#>>'{postState,status}'||' '||(j#>>'{postState,remainingMl}');end $$;
update public.scope_grants set can_service=true where tenant_id=pg_temp.cellar(1);

-- Hill of 2020, of 2019, of no vintage and of an unknown one, and another wine. 2 has Hill of 2020 too.
insert into s_id values('2019',pg_temp.wine(1,10,'year',2019)),('none',pg_temp.wine(1,11,'non_vintage',null)),('unknown',pg_temp.wine(1,12,'unknown',null)),('other',pg_temp.wine(1,13,'year',2020,'Valley'));
insert into s_id select w||n,(b#>>'{}')::uuid from (values('wine',6,20),('2019',2,21),('none',1,22),('unknown',1,23),('other',1,24)) v(w,count,k),lateral jsonb_array_elements(pg_temp.add(1,k,pg_temp.id(w),pg_temp.id('cellar'),count)) with ordinality l(b,n);
insert into s_id select 'theirs',(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(2,25,pg_temp.id('their wine'),pg_temp.id('their place'),1)) l(b);

-- Pages as a member added them: Hill with 2020, 2019 and a non-vintage, an older Hill that is merged later, and Valley.
insert into s_id select 'member',p.member_id from public.member_profiles p where p.actor_id=pg_temp.actor(1);
insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.uid('f2263000',i),pg_temp.id('member'),'Zz Suite Estate',n from (values(1,'Hill'),(2,'Old Hill'),(3,'Valley')) v(i,n);
insert into s_id values('hill',pg_temp.uid('f2263000',1)),('old',pg_temp.uid('f2263000',2)),('valley',pg_temp.uid('f2263000',3));
insert into public.wine_page_editions(edition_id,wine_id,year) select pg_temp.uid('f2264000',i),pg_temp.id(w),y from (values(1,'hill',2020),(2,'hill',2019),(3,'hill',null),(4,'old',2020),(5,'valley',2020)) v(i,w,y);
insert into s_id select 'e'||i,pg_temp.uid('f2264000',i) from generate_series(1,5) i;
create function pg_temp.link(who integer,k integer,package text,wine text) returns text language plpgsql as $$ begin perform pg_temp.as_actor(who);return public.link_own_wine(pg_temp.key(k),
 jsonb_build_object('kind','link','owner',jsonb_build_object('tenantId',pg_temp.cellar(who),'venueId',null),'packageId',pg_temp.id(package),'wineId',pg_temp.id(wine)))->>'outcome';end $$;

-- An answer, a refusal as text, and the names of the bottles in an answer, in order.
create function pg_temp.read(who integer,wine text default 'hill',edition text default null,after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_actor(who);return public.read_my_bottles_of_wine(pg_temp.id(wine),pg_temp.id(edition),after);end $$;
create function pg_temp.look(who integer,after text,wine text default 'hill',edition text default null) returns text language sql as $$ select pg_temp.said(format('select pg_temp.read(%s,%L,%L,%L)',who,wine,edition,after)) $$;
create function pg_temp.names(j jsonb) returns text language sql as $$ select string_agg(coalesce((select s.what from s_id s where s.id=(x->>'bottleId')::uuid),'?'),' ' order by n) from jsonb_array_elements(j->'rows') with ordinality l(x,n) $$;
-- What an answer has to be: these bottles of these states, each by id.
create function pg_temp.sorted(variadic w text[]) returns text language sql as $$ select string_agg(s.what,' ' order by array_position(array['open','sealed','closed'],b.status),b.id) from s_id s join public.physical_bottles b on b.id=s.id where s.what=any(w) $$;
create function pg_temp.counts(j jsonb) returns text language sql as $$ select concat_ws(' ',j#>>'{counts,open}',j#>>'{counts,sealed}',j#>>'{counts,closed}') $$;
create function pg_temp.nothing() returns jsonb language sql as $$ select '{"counts":{"sealed":0,"open":0,"closed":0},"rows":[],"next":null}'::jsonb $$;

-- Rights.
select is((select string_agg(r,' ') from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.read_my_bottles_of_wine(uuid,uuid,text)','execute')),'authenticated','only signed-in people');
select is((select provolatile::text||' '||prosecdef||' '||array_to_string(proconfig,',') from pg_proc where oid='public.read_my_bottles_of_wine(uuid,uuid,text)'::regprocedure),'s true search_path=""','it reads only, as its owner');

-- Only a link makes a bottle one of a page.
select is(pg_temp.read(1),pg_temp.nothing(),'before a link there is none');
select is(pg_temp.link(1,30,'wine','hill')||pg_temp.link(1,31,'2019','hill')||pg_temp.link(1,32,'none','hill')||pg_temp.link(1,33,'unknown','hill')||pg_temp.link(1,34,'other','valley')||pg_temp.link(2,35,'their wine','hill'),repeat('linked',6),'six wines are linked');
select is(pg_temp.names(pg_temp.read(1)),pg_temp.sorted('wine1','wine2','wine3','wine4','wine5','wine6','20191','20192','none1','unknown1'),'all vintages, by id');
select is(pg_temp.keys(pg_temp.read(1)),'counts next rows','what an answer has');
select is(pg_temp.read(1)->'next','null','on one page');
select is(pg_temp.names(pg_temp.read(1,'valley')),'other1','the other wine has its own');
select is(pg_temp.names(pg_temp.read(2)),'theirs','and the other person theirs, without a profile');
select is(pg_temp.read(2)#>'{rows,0,canService}','false','which they can not open');

-- One vintage.
select is(pg_temp.names(pg_temp.read(1,'hill','e2')),pg_temp.sorted('20191','20192'),'those of 2019');
select is(pg_temp.counts(pg_temp.read(1,'hill','e2')),'0 2 0','counted alone');
select is(pg_temp.names(pg_temp.read(1,'hill','e3')),'none1','the one without a vintage');
select is(pg_temp.names(pg_temp.read(1,'hill','e1')),pg_temp.sorted('wine1','wine2','wine3','wine4','wine5','wine6'),'an unknown vintage is in none of them');
select is((select string_agg(distinct coalesce(x#>>'{page,editionId}','none'),' ') from jsonb_array_elements(pg_temp.read(1)->'rows') x where x->>'bottleId'=pg_temp.id('unknown1')::text),'none','and says so');
select is(pg_temp.read(1,'hill','e5'),pg_temp.nothing(),'a vintage of another wine has none');
select is(pg_temp.read(1,'valley','e1'),pg_temp.nothing(),'both ways');

-- States, slots and places. Each row is what read_personal_bottle_history says of that bottle.
insert into s_id select 'rack',(pg_temp.run(1,40,pg_temp.unit(jsonb_build_array(pg_temp.row(3))))->>'unitId')::uuid;
select is(pg_temp.run(1,41,pg_temp.arrange(1,pg_temp.move('wine3',null,'[1,2,1]')))->>'kind','arrange','one is in a slot');
select is(pg_temp.stock(1,42,jsonb_build_object('kind','move','bottleId',pg_temp.id('wine4'),'locationId',pg_temp.id('kitchen'),'expectedVersion',0))->>'action','move','one is in the kitchen');
select is(pg_temp.serve(43,'wine5','{"kind":"open","preservationMethod":"none"}')||pg_temp.serve(44,'wine5','{"kind":"pour","amountMl":150}'),'open 750open 600','one is open');
select is(pg_temp.serve(45,'20191','{"kind":"open","preservationMethod":"none"}'),'open 750','so is another');
select is(pg_temp.serve(46,'wine6','{"kind":"open","preservationMethod":"none"}')||pg_temp.serve(47,'wine6','{"kind":"pour","amountMl":750}')||pg_temp.serve(48,'wine6','{"kind":"close"}'),'open 750open 0closed 0','and one is finished');
create temporary table s_all as select pg_temp.read(1) j;
select is((select pg_temp.names(j) from s_all),pg_temp.sorted('wine1','wine2','wine3','wine4','wine5','wine6','20191','20192','none1','unknown1'),'open, sealed, finished');
select is((select split_part(pg_temp.names(j),' ',10) from s_all),'wine6','the finished one is last');
select is((select pg_temp.counts(j) from s_all),'2 7 1','two, seven and one');
select is((select count(*)::integer from s_all,jsonb_array_elements(j->'rows') x where x=public.read_personal_bottle_history((x->>'bottleId')::uuid)->'bottle'),10,'each row is the bottle as its own page has it');
select is((select x-array['wine','state','bottleId'] from s_all,jsonb_array_elements(j->'rows') x where x->>'bottleId'=pg_temp.id('wine3')::text),jsonb_build_object('capacityMl',750,'gone',false,'canService',true,
 'place',jsonb_build_object('locationId',pg_temp.id('cellar'),'path',array['Cellar']),'slot',jsonb_build_object('unitId',pg_temp.id('rack'),'unitName','Rack','slotName','Row 1, column 2'),'page',jsonb_build_object('wineId',pg_temp.id('hill'),'editionId',pg_temp.id('e1'))),'with its place, its slot and its page');

-- One that is gone is left out.
set local session_replication_role=replica;update public.physical_bottles set retired=true where id=pg_temp.id('wine2');set local session_replication_role=origin;
select is(pg_temp.names(pg_temp.read(1)),pg_temp.sorted('wine1','wine3','wine4','wine5','wine6','20191','20192','none1','unknown1'),'one that is gone is left out');
select is(pg_temp.counts(pg_temp.read(1)),'2 6 1','and not counted');

-- A merge, and a hidden page.
select is(pg_temp.read(1,'old'),pg_temp.nothing(),'the older page has none of its own');
update public.wine_pages set merged_into=pg_temp.id('hill') where wine_id=pg_temp.id('old');
select is(pg_temp.read(1,'old'),pg_temp.read(1),'after a merge its id answers for the other');
select is(pg_temp.read(1,'old','e4'),pg_temp.read(1,'hill','e1'),'and so does its vintage');
update public.wine_page_links set wine_id=pg_temp.id('old') where owner_tenant_id=pg_temp.cellar(1) and release_id=(select p.release_id from public.pilot_packages p where p.id=pg_temp.id('wine'));
select is(pg_temp.names(pg_temp.read(1,'hill','e1')),pg_temp.sorted('wine1','wine3','wine4','wine5','wine6'),'a link to the older page counts for the other');
create function pg_temp.hidden() returns jsonb language plpgsql as $$ declare j jsonb;begin
 insert into public.moderator_grants(actor_id) values(pg_temp.actor(3));insert into member_internal.accounts(account_id) values(pg_temp.uid('f1531000',3)),(pg_temp.uid('f1531000',4));
 update public.surface_switches set is_on=true where kind in ('wine_page','report');
 perform pg_temp.as_actor(3);perform public.join_terroir(pg_temp.key(50),'mia_0226','Mia',true,'age-1','US',true,'membership-test-1');
 perform pg_temp.as_actor(4);perform public.join_terroir(pg_temp.key(51),'ben_0226','Ben',true,'age-1','US',true,'membership-test-1');perform public.report_content(pg_temp.key(52),'wine_page',pg_temp.id('hill'),'false_wine',null);
 perform pg_temp.as_actor(3);perform public.decide_case(pg_temp.key(53),'wine_page',pg_temp.id('hill'),'hide','false_wine',null,'Made up',1,0,0);
 j:=pg_temp.read(1);raise exception using errcode='ZZ226',message=j;exception when sqlstate 'ZZ226' then return sqlerrm::jsonb;end $$;
select is(pg_temp.hidden(),pg_temp.nothing(),'a hidden page has none');
select is(pg_temp.read(1,'rack'),pg_temp.nothing(),'nor has a page that is not there');

-- Pages of a hundred.
insert into s_id select 'more'||n,(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(1,60,pg_temp.id('wine'),pg_temp.id('cellar'),91)) with ordinality l(b,n);
select is(pg_temp.counts(pg_temp.read(1))||' '||jsonb_array_length(pg_temp.read(1)->'rows')||' '||(pg_temp.read(1)->'next')::text,'2 97 1 100 null','a hundred are one page');
insert into s_id select 'more'||91+n,(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(1,61,pg_temp.id('wine'),pg_temp.id('cellar'),50)) with ordinality l(b,n);
create temporary table s_first as select pg_temp.read(1) j;
create temporary table s_second as select pg_temp.read(1,'hill',null,(select j->>'next' from s_first)) j;
select is((select jsonb_array_length(f.j->'rows')||' '||jsonb_array_length(s.j->'rows')||' '||(s.j->'next')::text from s_first f,s_second s),'100 50 null','a hundred and fifty are two');
select is((select pg_temp.names(f.j)||' '||pg_temp.names(s.j) from s_first f,s_second s),(select pg_temp.sorted(variadic array_agg(s.what)) from s_id s where s.what ~ '^(wine[13456]|2019[12]|none1|unknown1|more\d+)$'),'in one order, each once');
select is((select f.j->'counts'=s.j->'counts' from s_first f,s_second s),true,'and both count all of them');
insert into s_id select 'mark',(j#>>'{rows,99,bottleId}')::uuid from s_first;
select is((select j->>'next' from s_first),'sealed/'||pg_temp.id('mark')||'/'||pg_temp.id('hill'),'the place is the last bottle');
select is(pg_temp.serve(62,'mark','{"kind":"open","preservationMethod":"none"}'),'open 750','which is opened now');
select is(pg_temp.read(1,'hill',null,(select j->>'next' from s_first))->'rows',(select j->'rows' from s_second),'the next page goes on from where it stood');
set local session_replication_role=replica;update public.physical_bottles set retired=true where id=pg_temp.id('mark');set local session_replication_role=origin;
select is(pg_temp.read(1,'hill',null,(select j->>'next' from s_first))->'rows',(select j->'rows' from s_second),'also when it is gone');
select is(pg_temp.read(1,'hill','e1')->>'next' like 'sealed/%/'||pg_temp.id('hill')||'/'||pg_temp.id('e1'),true,'the place in one vintage names that too');

-- Requests.
select is(pg_temp.look(1,a),'22023 BOTTLES_REQUEST_INVALID','no place: '||a) from (select j->>'next' n from s_first) f,lateral unnest(array['','made up','sealed','sealed/'||pg_temp.id('mark'),'gone/'||pg_temp.id('mark')||'/'||pg_temp.id('hill'),
 'sealed/x/'||pg_temp.id('hill'),'sealed//'||pg_temp.id('hill'),n||'/',n||'/'||pg_temp.id('e1'),upper(n),'sealed/'||pg_temp.id('theirs')||'/'||pg_temp.id('hill'),'sealed/'||pg_temp.key(99)||'/'||pg_temp.id('hill')]) a;
select is(pg_temp.look(1,(select j->>'next' from s_first),'valley')||pg_temp.look(1,(select j->>'next' from s_first),'hill','e1')||pg_temp.look(2,(select j->>'next' from s_first)),repeat('22023 BOTTLES_REQUEST_INVALID',3),'nor one of another wine, of all vintages, or of another person');
select is(pg_temp.look(1,null,'nothing'),'22023 BOTTLES_REQUEST_INVALID','a wine is asked for');

-- Every collection of a person, as long as they may manage it.
insert into public.tenants(id,kind,name) values(pg_temp.cellar(8),'personal','Synthetic third cellar');
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.cellar(8),pg_temp.actor(2));
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_manage_collection,can_service,granted_by_actor_id) values(pg_temp.uid('f1546000',8),pg_temp.actor(2),pg_temp.cellar(8),'personal','personal','owner',true,true,pg_temp.actor(2));
create function pg_temp.third(k integer,c jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_actor(2);return public.pilot_commit_collection(pg_temp.cellar(8),null,pg_temp.key(k),'{"version":1}'::jsonb||c);end $$;
insert into s_id select 'third wine',(pg_temp.third(70,'{"kind":"identity","producerName":"Made up","wineName":"Hill","vintageKind":"year","vintageYear":2020,"volumeMl":1500,"sourceRef":"Made up","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}')->>'packageId')::uuid;
insert into s_id select 'third place',(pg_temp.third(71,'{"kind":"location","name":"Attic","parentLocationId":null,"locationKind":"personal_cellar"}')->>'locationId')::uuid;
insert into s_id select 'third',(pg_temp.third(72,jsonb_build_object('kind','add','packageId',pg_temp.id('third wine'),'packageCount',1,'locationId',pg_temp.id('third place'),'sourceRef','Made up','consent',true,'consentVersion','collection-v1'))#>>'{bottleIds,0}')::uuid;
select is((public.link_own_wine(pg_temp.key(73),jsonb_build_object('kind','link','owner',jsonb_build_object('tenantId',pg_temp.cellar(8),'venueId',null),'packageId',pg_temp.id('third wine'),'wineId',pg_temp.id('hill')))->>'outcome'),'linked','2 has one more elsewhere');
select is(pg_temp.names(pg_temp.read(2)),pg_temp.sorted('theirs','third'),'both are listed');
select is((select string_agg((select s.what from s_id s where s.id=(x->>'bottleId')::uuid)||' '||(x->>'capacityMl')||' '||(x->>'canService')||' '||(x#>>'{place,path,0}'),', ' order by x->>'capacityMl' desc) from jsonb_array_elements(pg_temp.read(2)->'rows') x),'theirs 750 false Cellar, third 1500 true Attic','each on the terms of its own collection');
update public.scope_grants set can_manage_collection=false where id=pg_temp.uid('f1546000',8);
select is(pg_temp.names(pg_temp.read(2)),'theirs','without the right to manage it, none of that one');
update public.scope_grants set can_manage_collection=true where id=pg_temp.uid('f1546000',8);
update public.tenants set archived_at=now() where id=pg_temp.cellar(8);
select is(pg_temp.names(pg_temp.read(2))||' '||pg_temp.counts(pg_temp.read(2)),'theirs 0 1 0','nor of a collection that is archived, and it is not counted');
update public.tenants set archived_at=null where id=pg_temp.cellar(8);
select is(pg_temp.names(pg_temp.read(2)),pg_temp.sorted('theirs','third'),'then both again');
update public.scope_grants set revoked_at=now(),revoked_by_actor_id=pg_temp.actor(2) where id=pg_temp.uid('f1546000',8);
select is(pg_temp.names(pg_temp.read(2)),'theirs','and one after the right was taken back');

-- Who asks.
select is(pg_temp.read(5),pg_temp.nothing(),'a person without a collection has none');
insert into auth.users(id,aud,role,email,created_at,updated_at) values(pg_temp.uid('f1531000',99),'authenticated','authenticated','nobody-0226@example.test',now(),now());
delete from public.actors where auth_user_id=pg_temp.uid('f1531000',99);
select is(pg_temp.read(99),pg_temp.nothing(),'nor has an account that never had an actor');
select is(pg_temp.look(99,(select j->>'next' from s_first)),'22023 BOTTLES_REQUEST_INVALID','which has no place either');
update public.actors set disabled_at=now() where id=pg_temp.actor(2);
select is(pg_temp.look(2,'made up'),'42501 SETUP_ACTOR_DISABLED','an account that is turned off is told so first');
select set_config('request.jwt.claims','',true);
select is(pg_temp.said(format('select public.read_my_bottles_of_wine(%L)',pg_temp.id('hill'))),'42501 SETUP_AUTH_REQUIRED','signed out');
select * from finish();
