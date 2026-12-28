-- 0211: reading the maps of one's own racks. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. The people, bottles and helpers are those of the suite of 0210:
-- 1 has a cellar and joined, 2 has a cellar too and never joined, 3 has neither.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql

create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f2112000',i) $$;
create function pg_temp.photo(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f2115000',i) $$;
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
select public.join_terroir(pg_temp.key(1),'rae_0211','Rae',true,'age-1','US',true,'membership-test-1') is not null;

-- The collection's own commands: a wine, two places and twelve bottles for 1, and a bottle for 2.
create function pg_temp.stock(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_actor(who);return public.pilot_commit_collection(pg_temp.cellar(who),null,pg_temp.key(k),'{"version":1}'::jsonb||c);end $$;
create function pg_temp.wine(who integer,k integer) returns uuid language sql as $$ select (pg_temp.stock(who,k,jsonb_build_object('kind','identity','producerName','Made up','wineName','Hill','vintageKind','year','vintageYear',2020,
 'volumeMl',750,'sourceRef','Made up','rights','owner-created','consent',true,'consentVersion','collection-v1'))->>'packageId')::uuid $$;
create function pg_temp.place(who integer,k integer,n text) returns uuid language sql as $$ select (pg_temp.stock(who,k,jsonb_build_object('kind','location','name',n,'parentLocationId',null,'locationKind','personal_cellar'))->>'locationId')::uuid $$;
create function pg_temp.add(who integer,k integer,package uuid,place uuid,n integer) returns jsonb language sql as $$ select pg_temp.stock(who,k,jsonb_build_object('kind','add','packageId',package,'packageCount',n,'locationId',place,
 'sourceRef','Made up','consent',true,'consentVersion','collection-v1'))->'bottleIds' $$;
insert into s_id values('wine',pg_temp.wine(1,2)),('their wine',pg_temp.wine(2,3));
insert into s_id values('cellar',pg_temp.place(1,4,'Cellar')),('kitchen',pg_temp.place(1,5,'Kitchen')),('their place',pg_temp.place(2,6,'Cellar'));
insert into s_id select 'b'||n,(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(1,7,pg_temp.id('wine'),pg_temp.id('cellar'),12)) with ordinality l(b,n);
insert into s_id select 'theirs',(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(2,8,pg_temp.id('their wine'),pg_temp.id('their place'),1)) l(b);

-- Requests. A row as text: columns, holds, and p for a pile; then "<" and the row it was, and "+" its shift.
create function pg_temp.row(columns integer,holds integer default 1,pile boolean default false,missing jsonb default '[]') returns jsonb language sql as $$
 select jsonb_build_object('columns',columns,'holds',holds,'pile',pile,'missing',missing,'height',10) $$;
create function pg_temp.was(r jsonb,n integer default null,shift integer default 0) returns jsonb language sql as $$
 select r||jsonb_build_object('from',case when n is not null then jsonb_build_object('row',n,'shift',shift) end) $$;
create function pg_temp.shot(n integer,corners jsonb default null) returns jsonb language sql as $$ select jsonb_build_object('mediaId',pg_temp.photo(n),'description',null,'corners',corners) $$;
create function pg_temp.run(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_actor(who);return public.run_storage_command(pg_temp.cellar(who),pg_temp.key(k),c);end $$;
create function pg_temp.try(who integer,k integer,c jsonb) returns text language sql as $$ select pg_temp.said(format('select pg_temp.run(%s,%s,%L)',who,k,c)) $$;
create function pg_temp.unit(rows jsonb,place uuid default pg_temp.id('cellar'),photo jsonb default null,name text default 'Rack') returns jsonb language sql as $$
 select jsonb_build_object('kind','create_unit','name',name,'look','rack','placeId',place,'photo',photo,'rows',rows) $$;
create function pg_temp.change(what text,v integer,takes integer,rows jsonb,place uuid default pg_temp.id('cellar'),photo jsonb default null,name text default 'Rack') returns jsonb language sql as $$
 select pg_temp.unit(rows,place,photo,name)||jsonb_build_object('kind','change_unit','unitId',pg_temp.id(what),'expectedVersion',v,'takesOut',takes) $$;
-- A slot is [row, column, place].
create function pg_temp.slot(s jsonb) returns jsonb language sql as $$ select case when s<>'null' then jsonb_build_object('row',s->0,'column',s->1,'place',s->2) end $$;
create function pg_temp.move(bottle text,was jsonb,goes jsonb,unit text default 'rack') returns jsonb language sql as $$
 select jsonb_build_object('bottleId',pg_temp.id(bottle),'from',pg_temp.slot(was)||jsonb_build_object('unitId',pg_temp.id(unit)),'to',pg_temp.slot(goes)) $$;
create function pg_temp.arrange(v integer,variadic moves jsonb[]) returns jsonb language sql as $$ select jsonb_build_object('kind','arrange','unitId',pg_temp.id('rack'),'expectedVersion',v,'moves',to_jsonb(moves)) $$;
create function pg_temp.at(bottle text) returns text language sql as $$ select member_internal.bottle_spot(pg_temp.id(bottle))->>'slotName' $$;
create function pg_temp.past(bottle text) returns text language sql as $$ select string_agg(e.kind||' '||e.slot_name||coalesce(' '||e.reason,''),'; ' order by e.at,e.kind) from public.slot_events e where e.bottle_id=pg_temp.id(bottle) $$;
create function pg_temp.read(who integer,q jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_actor(who);return public.read_storage(pg_temp.cellar(who),q);end $$;
create function pg_temp.look(who integer,q jsonb) returns text language sql as $$ select pg_temp.said(format('select pg_temp.read(%s,%L)',who,q)) $$;
create function pg_temp.keys(j jsonb) returns text language sql as $$ select string_agg(k,' ' order by k) from jsonb_object_keys(j) k $$;
-- The rows of an answer by the names that s_id gives their bottles.
create function pg_temp.rows(j jsonb) returns text language sql as $$ select string_agg(coalesce((select s.what from s_id s where s.id=(x#>>'{bottle,bottleId}')::uuid),x#>>'{bottle,bottleId}','no bottle'),' ' order by n) from jsonb_array_elements(j->'rows') with ordinality l(x,n) $$;
create function pg_temp.find(t text) returns text language sql as $$ select pg_temp.rows(pg_temp.read(1,jsonb_build_object('view','find','text',t))) $$;
-- One page of a list that has more: it has both keys and a row, and `next` is its last row.
create function pg_temp.page(q jsonb,after text) returns jsonb language plpgsql as $$ declare j jsonb;begin
 j:=pg_temp.read(1,q||case when after is null then '{}' else jsonb_build_object('after',after) end);
 if pg_temp.keys(j) is distinct from 'next rows' or jsonb_array_length(j->'rows')=0 or (j->'next'<>'null' and j->>'next' is distinct from coalesce(j#>>'{rows,-1,placeId}',j#>>'{rows,-1,bottle,bottleId}')) then raise exception 'not a page: %',j;end if;
 return j;end $$;
-- A wine with its own words, and one bottle of it.
create function pg_temp.own(k integer,producer text,wine text,vintage text,year integer,place text default 'kitchen') returns uuid language sql as $$ select (pg_temp.add(1,k+500,(pg_temp.stock(1,k,jsonb_build_object('kind','identity',
 'producerName',producer,'wineName',wine,'vintageKind',vintage,'vintageYear',year,'volumeMl',750,'sourceRef','Made up','rights','owner-created','consent',true,'consentVersion','collection-v1'))->>'packageId')::uuid,pg_temp.id(place),1)->>0)::uuid $$;

-- Rights.
select is((select string_agg(r,' ') from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.read_storage(uuid,jsonb)','execute')),'authenticated','only signed-in people');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and nobody the inner ones');
select is((select provolatile::text from pg_proc where oid='public.read_storage(uuid,jsonb)'::regprocedure),'s','one moment for the whole answer');

-- folded of rules.ts, with the cases of its tests.
select is(member_internal.folded(t),want,'folds to "'||want||'"') from (values('Château','chateau'),(U&'Cha\0302teau','chateau'),(U&'d\2018a\2019b\02BCc','d''a''b''c'),(U&'Cuv\00E9e \2116 5','cuvee no 5'),(U&'\039F\0399\039D\039F\03A3',U&'\03BF\03B9\03BD\03BF\03C3'),
 (U&'\039D\03AC\03BF\03C5\03C3\03B1',U&'\03BD\03B1\03BF\03C5\03C3\03B1'),(U&'\0130zmir I','izmir i'),(U&'a\00A0b\3000c','a b c'),(U&'\0301',''),(U&'\05D9\05B7\05D9\05B4\05DF',U&'\05D9\05D9\05DF'),(U&'\0646\064E\0628\0650\064A\0630',U&'\0646\0628\064A\0630'),(U&'Stra\00DFe',U&'stra\00DFe')) v(t,want);

-- The units.
select is(pg_temp.read(1,'{"view":"units"}'),'{"units":[]}','no unit yet');
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 values(pg_temp.photo(1),pg_temp.actor(1),pg_temp.key(1001),repeat('a',64),9,'took_it','media-rights-test-1',now(),repeat('b',64),1001,640,480);
insert into s_id select 'rack',(pg_temp.run(1,20,pg_temp.unit(jsonb_build_array(pg_temp.row(3),pg_temp.row(3,2),pg_temp.row(2,4,true)),photo=>pg_temp.shot(1,'[{"x":0,"y":0},{"x":9000,"y":0},{"x":9000,"y":9000},{"x":0,"y":9000}]')))->>'unitId')::uuid;
insert into s_id select 'fridge',(pg_temp.run(1,21,pg_temp.unit(jsonb_build_array(pg_temp.row(2)),pg_temp.id('kitchen'),name=>'Fridge'))->>'unitId')::uuid;
select is((select string_agg(x->>'name',' ' order by n) from jsonb_array_elements(pg_temp.read(1,'{"view":"units"}')->'units') with ordinality l(x,n)),'Rack Fridge','in the order they were made');
select is(pg_temp.read(1,'{"view":"units"}')->'units'->0,jsonb_build_object('unitId',pg_temp.id('rack'),'unitVersion',1,'name','Rack','look','rack','place',jsonb_build_object('placeId',pg_temp.id('cellar'),'path',array['Cellar']),
 'rows',jsonb_build_array(pg_temp.row(3),pg_temp.row(3,2),pg_temp.row(2,4,true)),'photo',jsonb_build_object('mediaId',pg_temp.photo(1),'description',null,'width',640,'height',480,'corners','[{"x":0,"y":0},{"x":9000,"y":0},{"x":9000,"y":9000},{"x":0,"y":9000}]'::jsonb),'filled',0),'all there is to know of one');
select is(pg_temp.read(1,'{"view":"units"}')->'units'->1->'photo','null','no photo');
select is(pg_temp.read(2,'{"view":"units"}'),'{"units":[]}','another cellar has its own');

-- One unit, with bottles in a row, behind each other and in a pile.
select is(pg_temp.run(1,22,pg_temp.arrange(1,pg_temp.move('b1',null,'[2,1,2]'),pg_temp.move('b2',null,'[2,1,1]'),pg_temp.move('b3',null,'[1,3,1]'),pg_temp.move('b4',null,'[3,2,null]'),pg_temp.move('b5',null,'[3,2,null]')))->>'kind','arrange','five bottles go in');
create temporary table s_unit as select pg_temp.read(1,jsonb_build_object('view','unit','id',pg_temp.id('rack'))) j;
select is(pg_temp.keys((select j from s_unit)),'bottles loose unit','what the page of a unit has');
select is((select (j#>>'{unit,filled}')||' '||(j->>'loose') from s_unit),'5 7','five have a slot and seven are loose');
select is((select string_agg(concat_ws(',',x->>'row',x->>'column',coalesce(x->>'place','-')),' ' order by n) from s_unit,jsonb_array_elements(j->'bottles') with ordinality l(x,n)),'1,3,1 2,1,1 2,1,2 3,2,- 3,2,-','by row, column and place, and a pile says no place');
select is((select array_agg((x#>>'{bottle,bottleId}')::uuid order by n) from s_unit,jsonb_array_elements(j->'bottles') with ordinality l(x,n)),array[pg_temp.id('b3'),pg_temp.id('b2'),pg_temp.id('b1'),least(pg_temp.id('b4'),pg_temp.id('b5')),greatest(pg_temp.id('b4'),pg_temp.id('b5'))],'and in a pile by id');
select is((select j->'bottles'->0->'bottle' from s_unit),jsonb_build_object('bottleId',pg_temp.id('b3'),'packageId',pg_temp.id('wine'),'producerName','Made up','wineName','Hill','vintageKind','year','vintageYear',2020,'volumeMl',750),'which bottle it is');

-- Finding: more wines, in the kitchen.
insert into s_id values('chateau',pg_temp.own(100,'Château Exemple','Cuvée d’Été','year',2019)),('nv',pg_temp.own(101,'Zebra','Brut','non_vintage',null)),('unknown',pg_temp.own(102,'alpha','100% _ Red','unknown',null)),('greek',pg_temp.own(103,'Demo',U&'\039D\03AC\03BF\03C5\03C3\03B1','year',1999));
select is(pg_temp.find(t),want,'finds: '||translate(t,U&'\2028\3000','  ')) from (values('chateau','chateau'),('EXEMPLE d''ete','chateau'),('2019 cuvee','chateau'),('nv','nv'),('brut zebra','nv'),('100%','unknown'),('_','unknown'),('%','unknown'),(U&'\039D\0391\039F\03A5\03A3','greek'),
 (U&'zebra\3000brut','nv'),(U&'zebra\2028brut','nv'),('nothing like it',null),('zebra 2019',null),(U&'\0301 2019','chateau')) v(t,want);
select is(jsonb_array_length(pg_temp.read(1,jsonb_build_object('view','find','text',U&'\0301'))->'rows'),16,'accents alone match every bottle');
select is((select string_agg(distinct x#>>'{bottle,producerName}' collate "C",'|') from jsonb_array_elements(pg_temp.read(1,'{"view":"find","text":"a"}')->'rows') x),'Château Exemple|Made up|Zebra|alpha','every wine with an a in its words');
select is((select array_agg(x#>>'{bottle,producerName}' order by n) from jsonb_array_elements(pg_temp.read(1,jsonb_build_object('view','find','text',U&'\0301'))->'rows') with ordinality l(x,n) where n in (1,2,3,4,16)),array['alpha','Château Exemple','Demo','Made up','Zebra'],'by the folded words, not by capitals');
select is((select x-'bottle' from jsonb_array_elements(pg_temp.read(1,'{"view":"find","text":"hill"}')->'rows') x where x#>>'{bottle,bottleId}'=pg_temp.id('b1')::text),jsonb_build_object('bottleVersion',0,'place',jsonb_build_object('placeId',pg_temp.id('cellar'),'path',array['Cellar']),
 'spot',jsonb_build_object('unitId',pg_temp.id('rack'),'unitName','Rack','slotName','Row 2, column 1, back','row',2,'column',1,'place',2)),'where it is');
select is(pg_temp.read(1,'{"view":"find","text":"zebra"}')->'rows'->0->'spot','null','a loose one');
select is(pg_temp.read(2,'{"view":"find","text":"chateau"}'),'{"rows":[],"next":null}','nobody else finds it');

-- The loose bottles of a unit's place.
select is(pg_temp.rows(pg_temp.read(1,jsonb_build_object('view','loose','id',pg_temp.id('fridge')))),'unknown chateau greek nv','those in the kitchen');
select is(pg_temp.rows(pg_temp.read(1,jsonb_build_object('view','loose','id',pg_temp.id('fridge'),'text','zebra'))),'nv','and one of them');
select is(jsonb_array_length(pg_temp.read(1,jsonb_build_object('view','loose','id',pg_temp.id('rack')))->'rows'),7,'without those that have a slot');
select is((select count(*)::integer from jsonb_array_elements(pg_temp.read(1,jsonb_build_object('view','loose','id',pg_temp.id('rack')))->'rows') x where x->'spot' is distinct from 'null'),0,'so none has one');

-- Only sealed bottles that are still here.
set local session_replication_role=replica;
update public.physical_bottles set retired=true where id=pg_temp.id('nv');
update public.physical_bottles set status='open' where id=pg_temp.id('greek');
set local session_replication_role=origin;
select is(pg_temp.rows(pg_temp.read(1,jsonb_build_object('view','loose','id',pg_temp.id('fridge')))),'unknown chateau','an open or a retired bottle is in no list');
select is(pg_temp.find('zebra'),null,'nor found');
select is(pg_temp.read(1,jsonb_build_object('view','unit','id',pg_temp.id('fridge')))->'loose','2','nor counted');
select is((select x->'sealed' from jsonb_array_elements(pg_temp.read(1,'{"view":"places"}')->'rows') x where x->>'placeId'=pg_temp.id('kitchen')::text),'2','in its place either');
select is((select jsonb_array_length(j->'rows')||' '||(pg_temp.rows(j) like '%b1%')||' '||(pg_temp.rows(j) like '%chateau%') from pg_temp.read(1,jsonb_build_object('view','find','text',U&'\0301','after',pg_temp.id('greek'))) j),'12 true false','but a page can start after one');
set local session_replication_role=replica;
update public.physical_bottles set retired=false where id=pg_temp.id('nv');
update public.physical_bottles set status='sealed' where id=pg_temp.id('greek');
set local session_replication_role=origin;

-- Places, with their names from the cellar down.
insert into s_id select 'shelf',(pg_temp.stock(1,120,jsonb_build_object('kind','location','name','Étagère','parentLocationId',pg_temp.id('cellar'),'locationKind','bin'))->>'locationId')::uuid;
insert into s_id select 'attic',(pg_temp.stock(1,121,jsonb_build_object('kind','location','name','attic','parentLocationId',null,'locationKind','personal_cellar'))->>'locationId')::uuid;
select is(pg_temp.read(1,'{"view":"places"}'),jsonb_build_object('rows',jsonb_build_array(jsonb_build_object('placeId',pg_temp.id('attic'),'path',array['attic'],'sealed',0),jsonb_build_object('placeId',pg_temp.id('cellar'),'path',array['Cellar'],'sealed',12),
 jsonb_build_object('placeId',pg_temp.id('shelf'),'path',array['Cellar','Étagère'],'sealed',0),jsonb_build_object('placeId',pg_temp.id('kitchen'),'path',array['Kitchen'],'sealed',4)),'next',null),'by name, each after the one that holds it');
set local session_replication_role=replica;
update public.custody_locations set active=false where id=pg_temp.id('kitchen');
set local session_replication_role=origin;
select is((select count(*)::integer from jsonb_array_elements(pg_temp.read(1,'{"view":"places"}')->'rows')),3,'a closed place is left out');
select is(pg_temp.read(1,jsonb_build_object('view','places','after',pg_temp.id('cellar')))->'rows'->0->>'placeId',pg_temp.id('shelf')::text,'a page starts after a row');
select is(pg_temp.read(1,jsonb_build_object('view','places','after',pg_temp.id('kitchen'))),'{"rows":[],"next":null}','also after one that closed since');
select is(pg_temp.find('zebra'),'nv','and its bottles are still found');
select is(pg_temp.read(1,'{"view":"units"}')->'units'->1->'place'->'path','["Kitchen"]','and its unit');
set local session_replication_role=replica;
update public.custody_locations set active=true where id=pg_temp.id('kitchen');
set local session_replication_role=origin;
set local session_replication_role=replica;
insert into public.custody_locations(id,tenant_id,parent_location_id,kind,name) select pg_temp.uid('f2116000',n),pg_temp.cellar(1),case when n>1 then pg_temp.uid('f2116000',n-1) end,case when n>1 then 'bin' else 'personal_cellar' end,'Deep '||n from generate_series(1,105) n;
set local session_replication_role=origin;
select is((select jsonb_array_length(j->'path')||' '||(j#>>'{path,0}')||' '||(j#>>'{path,-1}') from member_internal.storage_place(pg_temp.cellar(1),pg_temp.uid('f2116000',105)) j),'100 Deep 6 Deep 105','a very deep place leaves out the outermost names');
create temporary table s_places(k integer generated always as identity,n integer,id text);
do $$declare j jsonb;last text;turn integer:=0;begin
 loop turn:=turn+1;j:=pg_temp.page('{"view":"places"}',last);
  insert into s_places(n,id) select turn,x->>'placeId' from jsonb_array_elements(j->'rows') with ordinality l(x,i) order by i;last:=j->>'next';exit when last is null or turn>9;end loop;
 if last is not null then raise exception 'the pages never end';end if;end $$;
select is((select string_agg(c::text,' ' order by n) from (select n,count(*) c from s_places group by n) x),'50 50 9','a hundred and nine places on three pages');
select is((select count(distinct id)::integer from s_places),109,'every place once');
select is((select jsonb_array_length(j->'rows')||' '||(j->>'next' is null) from pg_temp.page('{"view":"places"}',(select id from s_places where k=59)) j),'50 true','a last page can be full');
set local session_replication_role=replica;
delete from public.custody_locations where id in(select pg_temp.uid('f2116000',n) from generate_series(1,105) n);
set local session_replication_role=origin;

-- Pages of bottles.
select is(jsonb_array_length(pg_temp.add(1,130,pg_temp.id('wine'),pg_temp.id('kitchen'),90)),90,'ninety more');
create temporary table s_found(n integer generated always as identity,turn integer,id uuid,words text);
do $$declare j jsonb;last text;turn integer:=0;begin
 loop turn:=turn+1;j:=pg_temp.page('{"view":"find","text":"e"}',last);
  insert into s_found(turn,id,words) select turn,(x#>>'{bottle,bottleId}')::uuid,member_internal.folded(x#>>'{bottle,producerName}') from jsonb_array_elements(j->'rows') with ordinality l(x,i) order by i;last:=j->>'next';exit when last is null or turn>9;end loop;
 if last is not null then raise exception 'the pages never end';end if;end $$;
select is((select string_agg(c::text,' ' order by turn) from (select turn,count(*) c from s_found group by turn) x),'50 50 6','a hundred and six bottles on three pages');
select is((select count(distinct id)::integer from s_found),106,'each once');
select is((select jsonb_array_length(j->'rows')||' '||(j->>'next' is null) from pg_temp.page('{"view":"find","text":"e"}',(select id::text from s_found where n=56)) j),'50 true','a last page can be full here too');
select is((select bool_and(n=want) from (select n,row_number() over(order by words collate "C",id) want from s_found) x),true,'in one order');
-- Four wines of one producer, whose bottles have their ids the other way round.
create temporary table s_sorted as select n,pg_temp.own(140+n,'Sorted',w,'year',y) id,w||' '||y name from (values(1,'Blanc',1999),(2,'Blanc',2005),(3,'Rouge',1990),(4,'Zinfandel',1980)) v(n,w,y);
set local session_replication_role=replica;
update public.physical_bottles b set lot_id=x.lot_id,lot_ordinal=x.n+1 from (select a.id,a.n,l.lot_id from (select id,row_number() over(order by id desc) n from s_sorted) a join (select s.n,p.lot_id from s_sorted s join public.physical_bottles p on p.id=s.id) l on l.n=a.n) x where b.id=x.id;
set local session_replication_role=origin;
select is((select array_agg((x#>>'{bottle,wineName}')||' '||(x#>>'{bottle,vintageYear}') order by i) from jsonb_array_elements(pg_temp.read(1,'{"view":"find","text":"sorted"}')->'rows') with ordinality l(x,i)),(select array_agg(name order by n) from s_sorted),'by wine and vintage before the id');

-- Whose.
select is(pg_temp.look(who,q),want,format('%s %s',who,q)) from (values(1,jsonb_build_object('view','unit','id',pg_temp.key(999)),'42501 STORAGE_NOT_FOUND'),(2,jsonb_build_object('view','unit','id',pg_temp.id('rack')),'42501 STORAGE_NOT_FOUND'),
 (2,jsonb_build_object('view','loose','id',pg_temp.id('rack')),'42501 STORAGE_NOT_FOUND'),(3,'{"view":"units"}','42501 STORAGE_CELLAR_CLOSED'),(2,jsonb_build_object('view','find','text','a','after',pg_temp.id('b1')),'22023 STORAGE_REQUEST_INVALID'),
 (2,jsonb_build_object('view','places','after',pg_temp.id('cellar')),'22023 STORAGE_REQUEST_INVALID'),(1,jsonb_build_object('view','loose','id',pg_temp.id('rack'),'after',pg_temp.key(999)),'22023 STORAGE_REQUEST_INVALID'),(2,'{"view":"units"}','ok')) v(who,q,want);
select pg_temp.as_actor(2);
select is(pg_temp.said(format('select public.read_storage(%L,%L)',t,'{"view":"units"}')),'42501 STORAGE_CELLAR_CLOSED','not somebody else''s cellar, a restaurant or none') from unnest(array[pg_temp.cellar(1),pg_temp.key(999),'f1534000-0000-4000-8000-000000000001']) t;
select is(pg_temp.said(q||';select pg_temp.read(1,''{"view":"units"}'')'),'42501 '||want,want||' after '||left(q,30)) from (values(format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=%L',pg_temp.cellar(1)),'STORAGE_CELLAR_CLOSED'),
 (format('update public.scope_grants set can_manage_collection=false where tenant_id=%L',pg_temp.cellar(1)),'STORAGE_CELLAR_CLOSED'),(format('update public.tenants set archived_at=now() where id=%L',pg_temp.cellar(1)),'STORAGE_CELLAR_CLOSED'),
 (format('update public.actors set disabled_at=now() where id=%L',pg_temp.actor(1)),'SETUP_ACTOR_DISABLED')) v(q,want);

-- What is not a query.
select is(pg_temp.look(1,q),'22023 STORAGE_REQUEST_INVALID',left(coalesce(q::text,'nothing'),80)) from (select jsonb_build_object('view','unit','id',pg_temp.id('rack')) u,'{"view":"find","text":"a"}'::jsonb f) x,
 unnest(array[null,'[]','1','"units"','{}','{"view":1}','{"view":null}','{"view":"all"}','{"view":"units","after":null}','{"view":"units","more":1}',u-'id',u||'{"id":null}',u||'{"id":"x"}',u||'{"after":"x"}',f-'text',f||'{"text":""}',f||'{"text":" "}',f||'{"text":" a"}',
  f||'{"text":1}',f||'{"text":null}',f||'{"text":"a\tb"}',f||jsonb_build_object('text',repeat('x',101)),f||'{"after":null}',f||'{"after":"x"}',f||'{"id":"x"}',u||'{"view":"loose","text":""}','{"view":"places","text":"a"}','{"view":"places","after":1}']::jsonb[]) q;
select is(pg_temp.look(1,q),'ok','a good one: '||left(q::text,60)) from unnest(array[jsonb_build_object('view','find','text',repeat('x',100)),jsonb_build_object('view','loose','id',pg_temp.id('rack'),'text','a','after',pg_temp.id('b1'))]) q;
select is(pg_temp.said('select public.read_storage(null,''{"view":"units"}'')'),'22023 STORAGE_REQUEST_INVALID','nor one without a cellar');

-- The photo goes, and the person leaves.
select pg_temp.as_actor(1);
select is(public.delete_media(pg_temp.key(140),jsonb_build_object('kind','delete','mediaId',pg_temp.photo(1))) is not null,true,'the photo is deleted');
select is(pg_temp.read(1,'{"view":"units"}')->'units'->0->'photo','null','the unit has none, nor its corners');
select pg_temp.as_actor(1);
select is(public.close_membership(pg_temp.key(141))->>'deleteAccount','false','1 leaves and keeps the account');
select is(pg_temp.look(1,q),'ok','and still reads '||(q->>'view')) from unnest(array['{"view":"units"}','{"view":"find","text":"a"}','{"view":"places"}',jsonb_build_object('view','unit','id',pg_temp.id('rack')),jsonb_build_object('view','loose','id',pg_temp.id('rack'))]) q;
select set_config('request.jwt.claims','{}',true);
select is(pg_temp.said(format('select public.read_storage(%L,%L)',pg_temp.cellar(1),'{"view":"units"}')),'42501 SETUP_AUTH_REQUIRED','signed out');
select * from finish();
