-- 0212: reading where one personal bottle has been. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. The people, bottles and helpers are those of the suites of 0210 and 0211:
-- 1 has a cellar and joined, 2 has a cellar too and never joined, 3 has neither.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql

create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f2122000',i) $$;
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
select isnt(public.join_terroir(pg_temp.key(1),'rae_0212','Rae',true,'age-1','US',true,'membership-test-1'),null,'1 joined');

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
-- The answer for one bottle, a refusal as text, and the lines of an answer as short words.
create function pg_temp.read(who integer,what text,after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_actor(who);return public.read_personal_bottle_history(pg_temp.id(what),after);end $$;
create function pg_temp.look(who integer,what text,after text default null) returns text language sql as $$ select pg_temp.said(format('select pg_temp.read(%s,%L,%L)',who,what,after)) $$;
create function pg_temp.line(j jsonb,n integer) returns jsonb language sql as $$ select j->'rows'->(n-1) $$;
create function pg_temp.kinds(j jsonb) returns text language sql as $$ select string_agg(concat_ws(' ',x->>'kind',x->>'version'),', ' order by n) from jsonb_array_elements(j->'rows') with ordinality l(x,n) $$;
update public.scope_grants set can_service=true where tenant_id=pg_temp.cellar(1);

-- Rights.
select is((select string_agg(r,' ') from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.read_personal_bottle_history(uuid,text)','execute')),'authenticated','only signed-in people');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and nobody the inner ones');
select is((select provolatile::text||' '||prosecdef||' '||array_to_string(proconfig,',') from pg_proc where oid='public.read_personal_bottle_history(uuid,text)'::regprocedure),'s true search_path=""','it reads only, as its owner');

-- A bottle that nothing has happened to.
create temporary table s_new as select pg_temp.read(1,'b1') j;
select is(pg_temp.keys((select j from s_new)),'bottle next rows sameWine','what an answer has');
select is((select j->'bottle' from s_new),jsonb_build_object('bottleId',pg_temp.id('b1'),'wine','{"producerName":"Made up","wineName":"Hill","vintageKind":"year","vintageYear":2020}'::jsonb,'capacityMl',750,
 'state','{"status":"sealed","remainingMl":750,"version":0}'::jsonb,'gone',false,'canService',true,'place',jsonb_build_object('locationId',pg_temp.id('cellar'),'path',array['Cellar']),'slot',null,'page',null),'all there is to know of the bottle');
select is((select j-'bottle'-'rows' from s_new),'{"sameWine":12,"next":null}','twelve of its wine, and one page');
select is((select j->'rows' from s_new),jsonb_build_array(jsonb_build_object('kind','added','entryId',(select r.id from public.receipts r join public.receipt_lines l on l.receipt_id=r.id join public.receipt_line_dispositions d on d.receipt_line_id=l.id
  join public.stock_lots k on k.origin_disposition_id=d.id join public.physical_bottles b on b.lot_id=k.id where b.id=pg_temp.id('b1')),
 'at',(select member_internal.moment(r.received_at) from public.receipts r where r.id=(select (j#>>'{rows,0,entryId}')::uuid from s_new)),'count',12,'place',jsonb_build_object('locationId',pg_temp.id('cellar'),'path',array['Cellar']),'note','Made up')),'it was added, with eleven others');
select is((select j#>>'{rows,0,entryId}' from s_new),pg_temp.read(1,'b2')#>>'{rows,0,entryId}','which share that line');
select is(pg_temp.read(2,'theirs')->'bottle'->'canService','false','2 can not open theirs, and reads it without a profile');
select is(pg_temp.read(2,'theirs')->'sameWine','1','and has one');

-- Slots, by the words of the day.
insert into s_id select 'rack',(pg_temp.run(1,20,pg_temp.unit(jsonb_build_array(pg_temp.row(3),pg_temp.row(3,2),pg_temp.row(2,4,true))))->>'unitId')::uuid;
select is(pg_temp.run(1,21,pg_temp.arrange(1,pg_temp.move('b1',null,'[1,1,1]'),pg_temp.move('b2',null,'[2,1,1]')))->>'kind','arrange','two go in');
select is(pg_temp.read(1,'b1')->'bottle'->'slot',jsonb_build_object('unitId',pg_temp.id('rack'),'unitName','Rack','slotName','Row 1, column 1'),'where it is now');
select is(pg_temp.run(1,22,pg_temp.arrange(1,pg_temp.move('b1','[1,1,1]','[1,3,1]')))->>'kind','arrange','one moves');
select is(pg_temp.kinds(pg_temp.read(1,'b1')),'added, placed 0, left 0, placed 0','out of the old slot, then into the new one');
select is((select string_agg(x->>'slotName',', ' order by n) from jsonb_array_elements(pg_temp.read(1,'b1')->'rows') with ordinality l(x,n)),'Row 1, column 1, Row 1, column 1, Row 1, column 3','each with its slot');
select is(pg_temp.line(pg_temp.read(1,'b1'),3)->>'at',pg_temp.line(pg_temp.read(1,'b1'),4)->>'at','and those two at one time');
select matches(pg_temp.line(pg_temp.read(1,'b1'),3)->>'at','^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$','a time with microseconds');
set local time zone 'Pacific/Honolulu';
select is((pg_temp.line(pg_temp.read(1,'b1'),2)->>'at')::timestamptz,(select min(e.at) from public.slot_events e where e.bottle_id=pg_temp.id('b1')),'in UTC, wherever the session is');
set local time zone 'UTC';
-- The ids are random. Here "placed" has the lower one, and "left" still comes first.
set local session_replication_role=replica;
update public.slot_events set event_id=pg_temp.uid('f2128000',1) where event_id=(select (pg_temp.line(pg_temp.read(1,'b1'),4)->>'entryId')::uuid);
update public.slot_events set event_id=pg_temp.uid('f2128000',2) where event_id=(select (pg_temp.line(pg_temp.read(1,'b1'),case pg_temp.line(pg_temp.read(1,'b1'),3)->>'kind' when 'left' then 3 else 4 end)->>'entryId')::uuid);
set local session_replication_role=origin;
select is(pg_temp.kinds(pg_temp.read(1,'b1')),'added, placed 0, left 0, placed 0','out first, whatever their ids are');
select is(pg_temp.keys(pg_temp.line(pg_temp.read(1,'b1'),2)),'at entryId kind slotName unitId unitName version','what "placed" says');
select is(pg_temp.keys(pg_temp.line(pg_temp.read(1,'b1'),3)),'at entryId kind reason slotName unitId unitName version','and "left" has a reason as well');

-- Opened, poured, put back, spilled, finished.
select is(pg_temp.serve(30,'b1','{"kind":"open","preservationMethod":"argon"}'),'open 750','it is opened');
select is(pg_temp.serve(31,'b1','{"kind":"pour","amountMl":150}'),'open 600','poured from');
select is(pg_temp.line(pg_temp.read(1,'b1'),7)->'undone','false','which can be put back');
select is(pg_temp.serve(32,'b1',jsonb_build_object('kind','undo','reversalOfOperationKey',pg_temp.key(31),'restoreMl',150,'confirmsSameBottlePresent',true)),'open 750','put back');
select is(pg_temp.serve(33,'b1','{"kind":"waste","amountMl":50,"reason":"spill"}'),'open 700','spilled');
select is(pg_temp.serve(34,'b1','{"kind":"pour","amountMl":700}'),'open 0','drunk');
select is(pg_temp.serve(35,'b1','{"kind":"close"}'),'closed 0','and finished');
create temporary table s_b1 as select pg_temp.read(1,'b1') j;
select is(pg_temp.kinds((select j from s_b1)),'added, placed 0, left 0, placed 0, open 1, left 1, pour 2, undo 3, waste 4, pour 5, close 6','the whole life of it');
select is((select pg_temp.line(j,5)-array['at','entryId'] from s_b1),'{"kind":"open","version":1,"preservation":"argon"}','opened');
select is((select pg_temp.line(j,6)->>'reason' from s_b1),'opened','which emptied its slot');
select is((select pg_temp.line(j,7)-array['at','entryId'] from s_b1),jsonb_build_object('kind','pour','version',2,'amountMl',150,'remainingMl',600,'operationKey',pg_temp.key(31),'undone',true),'the pour that was put back says so');
select is((select pg_temp.line(j,8)-array['at','entryId'] from s_b1),(select jsonb_build_object('kind','undo','version',3,'amountMl',150,'remainingMl',750,'undoes',pg_temp.line(j,7)->'entryId') from s_b1),'and what put it back names it');
select is((select pg_temp.line(j,9)-array['at','entryId'] from s_b1),jsonb_build_object('kind','waste','version',4,'amountMl',50,'remainingMl',700,'operationKey',pg_temp.key(33),'undone',false,'reason','spill'),'the spill');
select is((select pg_temp.line(j,11)-array['at','entryId'] from s_b1),'{"kind":"close","version":6}','finished');
select is((select j#>'{bottle,state}' from s_b1),'{"status":"closed","remainingMl":0,"version":6}','as it is now');
select is((select j->'bottle'->'slot' from s_b1),'null','in no slot');
select is((select count(distinct x->>'entryId')::integer from s_b1,jsonb_array_elements(j->'rows') x),11,'each line has its own id');

-- The ledger moves one, out of its slot.
select is(pg_temp.stock(1,40,jsonb_build_object('kind','move','bottleId',pg_temp.id('b2'),'locationId',pg_temp.id('kitchen'),'expectedVersion',0))->>'action','move','another goes to the kitchen');
select is(pg_temp.kinds(pg_temp.read(1,'b2')),'added, placed 0, move 1, left 1','first the move, then the slot');
select is(pg_temp.line(pg_temp.read(1,'b2'),3)-array['at','entryId'],jsonb_build_object('kind','move','version',1,'from',jsonb_build_object('locationId',pg_temp.id('cellar'),'path',array['Cellar']),'to',jsonb_build_object('locationId',pg_temp.id('kitchen'),'path',array['Kitchen'])),'from where to where');
select is(pg_temp.line(pg_temp.read(1,'b2'),1)#>>'{place,path,0}','Cellar','it was added in the cellar still');
select is(pg_temp.read(1,'b2')#>>'{bottle,place,path,0}','Kitchen','and is in the kitchen');

-- The clock goes back: the order stays.
set local session_replication_role=replica;
update public.physical_stock_events set recorded_at=recorded_at-interval '1 day'*(after_state->>'stateVersion')::integer where bottle_id=pg_temp.id('b1');
set local session_replication_role=origin;
select is(pg_temp.kinds(pg_temp.read(1,'b1')),pg_temp.kinds((select j from s_b1)),'by version, not by the clock');

-- Pages. 230 more slot events for one bottle, so with "added" 231 lines.
set local session_replication_role=replica;
insert into public.slot_events(bottle_id,owner_tenant_id,unit_id,kind,unit_name,slot_name,reason,bottle_version,at)
 select pg_temp.id('b3'),pg_temp.cellar(1),pg_temp.id('rack'),case when n%2=0 then 'left' else 'placed' end,'Rack','Slot '||n,case when n%2=0 then 'owner' end,0,now()+interval '1 second'*n from generate_series(1,230) n;
set local session_replication_role=origin;
create temporary table s_page(turn integer,n bigint,id text,slot text,next text);
do $$declare j jsonb;last text;turn integer:=0;begin
 loop turn:=turn+1;j:=pg_temp.read(1,'b3',last);
  insert into s_page select turn,n,x->>'entryId',x->>'slotName',j->>'next' from jsonb_array_elements(j->'rows') with ordinality l(x,n);last:=j->>'next';exit when last is null or turn>9;end loop;end $$;
select is((select string_agg(c::text,' ' order by turn) from (select turn,count(*) c from s_page group by turn) x),'100 100 31','three pages');
select is((select count(distinct id)::integer from s_page),231,'every line once');
select is((select string_agg(slot,',' order by turn,n) from s_page),(select string_agg('Slot '||n,',' order by n) from generate_series(1,230) n),'in order');
select is((select string_agg(distinct coalesce(next,'none'),' ') from s_page where turn=3),'none','the last page says that it is the last');
select is((select bool_and(p.next=p.id) from s_page p where p.turn<3 and p.n=100),true,'the others go on from their last line');
-- A page that is exactly full is the last one.
set local session_replication_role=replica;
delete from public.slot_events where bottle_id=pg_temp.id('b3') and slot_name in(select 'Slot '||n from generate_series(100,230) n);
set local session_replication_role=origin;
select is(jsonb_array_length(pg_temp.read(1,'b3')->'rows')||' '||coalesce(pg_temp.read(1,'b3')->>'next','none'),'100 none','a hundred lines are one page');
select is(pg_temp.read(1,'b3',pg_temp.line(pg_temp.read(1,'b3'),100)->>'entryId')-'bottle','{"rows":[],"next":null,"sameWine":12}','with nothing after it');

-- The wine page that its owner linked, as linked_wine has it.
insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.uid('f2126000',1),m.member_id,'Made up','Hill' from public.member_profiles m where m.handle='rae_0212';
insert into public.wine_page_editions(edition_id,wine_id,year) values(pg_temp.uid('f2127000',1),pg_temp.uid('f2126000',1),2020);
insert into public.wine_page_links(owner_tenant_id,release_id,wine_id,linked_by) select pg_temp.cellar(1),k.release_id,pg_temp.uid('f2126000',1),pg_temp.actor(1) from public.pilot_packages k where k.id=pg_temp.id('wine');
select is(pg_temp.read(1,'b1')->'bottle'->'page',jsonb_build_object('wineId',pg_temp.uid('f2126000',1),'editionId',pg_temp.uid('f2127000',1)),'the page of the wine, and its vintage');
select is(pg_temp.read(2,'theirs')->'bottle'->'page','null','for that owner alone');

-- One that is gone.
set local session_replication_role=replica;
update public.physical_bottles set retired=true,state_version=1 where id=pg_temp.id('b4');
set local session_replication_role=origin;
select is(pg_temp.read(1,'b4')->'bottle'->'gone','true','one that is gone can still be read, though its version is past its last event');
select is(pg_temp.read(1,'b4')->'sameWine','12','and still counts');

-- Whose.
select is(pg_temp.look(who,what,after),want,format('%s %s %s',who,what,after)) from (values(2,'b1',null,'42501 BOTTLES_NOT_FOUND'),(1,'theirs',null,'42501 BOTTLES_NOT_FOUND'),(3,'b1',null,'42501 BOTTLES_NOT_FOUND'),(1,'b1',null,'ok'),
 (2,'theirs',null,'ok'),(1,'b1','x','22023 BOTTLES_REQUEST_INVALID'),(1,'b1','','22023 BOTTLES_REQUEST_INVALID'),(1,'b1',pg_temp.key(999)::text,'22023 BOTTLES_REQUEST_INVALID'),
 (1,'b2',(select pg_temp.line(j,7)->>'entryId' from s_b1),'22023 BOTTLES_REQUEST_INVALID'),(1,'nothing',null,'22023 BOTTLES_REQUEST_INVALID'),(2,'b1',(select pg_temp.line(j,7)->>'entryId' from s_b1),'42501 BOTTLES_NOT_FOUND')) v(who,what,after,want);
select pg_temp.as_actor(1);
select is(pg_temp.said(format('select public.read_personal_bottle_history(%L)',pg_temp.key(999))),'42501 BOTTLES_NOT_FOUND','nor one that is not there');
select is(pg_temp.said(format('update public.actors set disabled_at=now() where id=%L;select pg_temp.read(1,''b1'',''x'')',pg_temp.actor(1))),'42501 SETUP_ACTOR_DISABLED','turned off comes before what is wrong with the request');
select is(pg_temp.said(q||';select pg_temp.read(1,''b1'')'),'42501 '||want,want||' after '||left(q,60)) from (values(format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=%L',pg_temp.cellar(1)),'BOTTLES_NOT_FOUND'),
 (format('update public.scope_grants set can_manage_collection=false where tenant_id=%L',pg_temp.cellar(1)),'BOTTLES_NOT_FOUND'),(format('update public.tenants set archived_at=now() where id=%L',pg_temp.cellar(1)),'BOTTLES_NOT_FOUND'),
 (format('update public.actors set disabled_at=now() where id=%L',pg_temp.actor(1)),'SETUP_ACTOR_DISABLED')) v(q,want);

-- A line that is missing or unknown is a fault, never left out.
create function pg_temp.broken(q text) returns text language plpgsql as $$ declare t text;begin
 begin set local session_replication_role=replica;execute q;set local session_replication_role=origin;t:=pg_temp.look(1,'b1');raise exception 'undone';exception when raise_exception then return t;end;end $$;
select is(pg_temp.broken(q),'XX000 BOTTLE_HISTORY_INCOMPLETE',q) from unnest(array[format('delete from public.physical_stock_events where bottle_id=%L and event_kind=''waste''',pg_temp.id('b1')),
 format('delete from public.physical_stock_events where bottle_id=%L and event_kind=''close''',pg_temp.id('b1')),format('update public.physical_bottles set state_version=9 where id=%L',pg_temp.id('b1')),
 format('update public.physical_bottles set state_version=5,retired=true where id=%L',pg_temp.id('b1')),
 format('update public.physical_stock_events set event_kind=''sealed_count'' where bottle_id=%L and event_kind=''waste''',pg_temp.id('b1')),
 format('delete from public.receipts r using public.receipt_lines l,public.receipt_line_dispositions d,public.stock_lots k,public.physical_bottles b where l.receipt_id=r.id and d.receipt_line_id=l.id and k.origin_disposition_id=d.id and b.lot_id=k.id and b.id=%L',pg_temp.id('b1'))]) q;
-- Rows that point to another collection, or to nothing.
select is(pg_temp.broken(q),'XX000 BOTTLE_HISTORY_INCOMPLETE',q) from unnest(array[
 format('update public.receipt_lines l set receipt_id=(select r.id from public.receipts r where r.owner_tenant_id=%L) where l.owner_tenant_id=%L',pg_temp.cellar(2),pg_temp.cellar(1)),
 format('update public.physical_stock_events set operation_id=(select o.id from public.stock_operations o where o.owner_tenant_id=%L limit 1),entry_ordinal=99 where bottle_id=%L and event_kind=''waste''',pg_temp.cellar(2),pg_temp.id('b1')),
 format('update public.physical_stock_events set operation_id=%L where bottle_id=%L and event_kind=''waste''',pg_temp.key(999),pg_temp.id('b1')),
 format('update public.physical_bottles set lot_id=(select b.lot_id from public.physical_bottles b where b.id=%L),lot_ordinal=99 where id=%L',pg_temp.id('theirs'),pg_temp.id('b1')),
 format('update public.stock_lots set origin_disposition_id=(select k.origin_disposition_id from public.stock_lots k where k.owner_tenant_id=%L) where owner_tenant_id=%L',pg_temp.cellar(2),pg_temp.cellar(1)),
 format('update public.receipt_line_dispositions set receipt_line_id=(select l.id from public.receipt_lines l where l.owner_tenant_id=%L) where owner_tenant_id=%L',pg_temp.cellar(2),pg_temp.cellar(1)),
 format('update public.receipts set venue_id=%L where owner_tenant_id=%L',pg_temp.key(998),pg_temp.cellar(1)),format('update public.receipt_lines set venue_id=%L where owner_tenant_id=%L',pg_temp.key(998),pg_temp.cellar(1)),
 format('update public.stock_operations o set venue_id=%L,grant_scope_kind=''venue'' from public.physical_stock_events e where e.operation_id=o.id and e.bottle_id=%L and e.event_kind=''waste''',pg_temp.key(998),pg_temp.id('b1')),
 -- Its time is after the receipt, so only its version is wrong.
 format('update public.physical_stock_events set after_state=after_state||''{"stateVersion":0}'',recorded_at=(select max(r.received_at) from public.receipts r where r.owner_tenant_id=%L)+interval ''1 microsecond'' where bottle_id=%L and event_kind=''open''',pg_temp.cellar(1),pg_temp.id('b1'))]) q;
select is(pg_temp.broken('select 1'),'ok','and is not there otherwise');
select is(pg_temp.broken(format('update public.physical_bottles set venue_id=%L where id=%L',pg_temp.key(998),pg_temp.id('b1'))),'42501 BOTTLES_NOT_FOUND','a restaurant''s bottle is not found, whoever owns it');

-- An account that never had anything here.
insert into auth.users(id,email) values(pg_temp.uid('f1531000',9),'nobody-0212@example.invalid');
select is((select count(*)::integer from public.actors where auth_user_id=pg_temp.uid('f1531000',9)),0,'9 has no actor');
select is(pg_temp.look(9,'b1'),'42501 BOTTLES_NOT_FOUND','and finds nobody''s bottle');

-- The person leaves, and signs out.
select pg_temp.as_actor(1);
select is(public.close_membership(pg_temp.key(60))->>'deleteAccount','false','1 leaves and keeps the account');
select is((select count(*)::integer from public.member_profiles m where m.handle='rae_0212' and m.closed_at is null),0,'the profile is closed');
select is(pg_temp.kinds(pg_temp.read(1,'b1')),pg_temp.kinds((select j from s_b1)),'and still reads it all');
select set_config('request.jwt.claims','{}',true);
select is(pg_temp.said(format('select public.read_personal_bottle_history(%L)',pg_temp.id('b1'))),'42501 SETUP_AUTH_REQUIRED','signed out');
select * from finish();
