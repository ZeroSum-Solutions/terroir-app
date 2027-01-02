-- A sealed bottle leaves a personal collection and comes back. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Two commands at once need two sessions: here it only shows which
-- locks a command takes. pg_temp.run makes the checks of commit run after each command, so an answer also says that they passed.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 ana is a member with several collections and a restaurant, 2 ben is a member, 3 cleo never joined and has a collection,
-- 4 dov has no actor, 5 has an actor that is turned off.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f227a100-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f227a200-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.home(i integer) returns uuid language sql immutable as $$ select ('f227a300-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create function pg_temp.actor(i integer) returns uuid language sql security definer as $$ select a.id from public.actors a where a.auth_user_id=pg_temp.account(i) $$;
create temporary table s_bottle(name text primary key,id uuid,lot uuid);
create temporary table s_place(home uuid,name text,id uuid);
create temporary table s_answer(k integer primary key,j jsonb);
create temporary table s_change(n serial,bottle uuid,was_out boolean,is_out boolean,version bigint,recorded boolean);
grant all on s_bottle,s_place,s_answer to authenticated;
create function pg_temp.id(b text) returns uuid language sql as $$ select coalesce((select x.id from s_bottle x where x.name=b),pg_temp.key(9999)) $$;
create function pg_temp.settle() returns void language plpgsql as $$ begin set constraints all immediate;set constraints all deferred;end $$;
create function pg_temp.keep(who integer,home uuid,k integer,c jsonb) returns jsonb language plpgsql as $$
declare answer jsonb;
begin perform pg_temp.as_user(who);answer:=public.pilot_commit_collection(home,null,pg_temp.key(k),c||'{"version":1}');perform pg_temp.settle();return answer;end $$;
create function pg_temp.moves(b text,v bigint,p_home uuid,place text) returns jsonb language sql as $$
 select jsonb_build_object('kind','move','bottleId',pg_temp.id(b),'expectedVersion',v,'locationId',(select x.id from s_place x where x.home=p_home and x.name=place)) $$;
-- One delivery of these bottles, in a new place "cellar"; "shelf" is empty. Uses the keys k to k+3.
create function pg_temp.fill(who integer,home uuid,k integer,names text[]) returns void language plpgsql as $$
declare package jsonb;place jsonb;added jsonb;
begin
 package:=pg_temp.keep(who,home,k,'{"kind":"identity","producerName":"Synthetic estate","wineName":"Synthetic wine","vintageKind":"unknown","vintageYear":null,"volumeMl":750,"sourceRef":"Synthetic label","rights":"owner-created","consent":true,"consentVersion":"collection-v1"}')->'packageId';
 if not exists(select 1 from s_place p where p.home=$2) then
  insert into s_place select $2,n,(pg_temp.keep(who,home,k+i::integer,jsonb_build_object('kind','location','name',n,'parentLocationId',null,'locationKind','personal_cellar'))->>'locationId')::uuid from unnest(array['cellar','shelf']) with ordinality u(n,i);
 end if;
 select to_jsonb(p.id) into place from s_place p where p.home=$2 and p.name='cellar';
 added:=pg_temp.keep(who,home,k+3,jsonb_build_object('kind','add','packageId',package,'packageCount',cardinality(names),'locationId',place,'sourceRef','Synthetic delivery','consent',true,'consentVersion','collection-v1'));
 insert into s_bottle select n,(added->'bottleIds'->>(i::integer-1))::uuid,(added->>'lotId')::uuid from unnest(names) with ordinality u(n,i);
end $$;
create function pg_temp.takes(b text,v bigint,why text default 'sold',note text default null) returns jsonb language sql as $$
 select jsonb_build_object('kind','take_out','bottleId',pg_temp.id(b),'expectedVersion',v,'reason',why,'note',note) $$;
create function pg_temp.backs(b text,v bigint,k integer) returns jsonb language sql as $$
 select jsonb_build_object('kind','put_back','bottleId',pg_temp.id(b),'expectedVersion',v,'undoesKey',pg_temp.key(k),'sameBottleHere',true) $$;
create function pg_temp.run(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$
declare answer jsonb;
begin perform pg_temp.as_user(who);answer:=public.take_out_personal_bottle(pg_temp.key(k),c);perform pg_temp.settle();return answer;end $$;
create function pg_temp.serve(who integer,k integer,b text,kind text,extra jsonb) returns text language plpgsql as $$
declare x record;
begin
 perform pg_temp.as_user(who);select s.* into x from public.physical_bottles s where s.id=pg_temp.id(b);
 return public.pilot_commit_physical_service(x.owner_tenant_id,null,pg_temp.key(k),jsonb_build_object('version',1,'operationKey',pg_temp.key(k),'actorId',pg_temp.actor(who),'tenantId',x.owner_tenant_id,'venueId',null,
  'bottleId',x.id,'lotId',x.lot_id,'wineId',x.wine_id,'capturedCapacityMl',x.captured_capacity_ml,'expectedVersion',x.state_version,'expectedRemainingMl',x.remaining_ml,'expectedStatus',x.status,'kind',kind)||extra)->'postState'->>'status';
end $$;
-- cleo counts one place of a bottle's lot. Uses the keys k and k+1.
create function pg_temp.count_place(k integer,b text,place text,target integer) returns void language plpgsql as $$
declare s jsonb;
begin
 perform pg_temp.as_user(3);
 s:=public.pilot_begin_count(pg_temp.home(3),null,pg_temp.key(k),jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',
  jsonb_build_array(jsonb_build_object('lotId',(select x.lot from s_bottle x where x.name=b),'custodyLocationId',(select p.id from s_place p where p.home=pg_temp.home(3) and p.name=place)))));
 perform public.pilot_commit_count(pg_temp.home(3),null,pg_temp.key(k+1),jsonb_build_object('version',2,'kind','physical_count','actorId',pg_temp.actor(3),'tenantId',pg_temp.home(3),'venueId',null,
  'operationKey',pg_temp.key(k+1),'sessionId',s->'sessionId','entries','[]'::jsonb,'sealedEntries',(select jsonb_agg(jsonb_build_object('lotId',l->'lotId','custodyLocationId',l->'custodyLocationId',
   'expectedPostingVersion',l->'postingVersion','expectedPackages',l->'packageCount','targetPackages',target,'note',null)) from jsonb_array_elements(s->'lots') l)));
 perform pg_temp.settle();
end $$;
-- What the closed tables hold, read as their owner.
create function pg_temp.row_of(b text) returns text language sql security definer as $$
 select concat_ws(' ',x.status,x.remaining_ml,'v'||x.state_version,case when x.retired then 'out' else 'here' end,(select p.name from s_place p where p.id=x.custody_location_id)) from public.physical_bottles x where x.id=pg_temp.id(b) $$;
create function pg_temp.stock_of(b text) returns text language sql security definer as $$
 select string_agg(concat_ws(' ',a.kind,p.name,s.quantity),', ' order by a.kind,p.name) from public.stock_balances s join public.stock_accounts a on a.id=s.account_id
  left join s_place p on p.id=a.custody_location_id where s.lot_id=(select x.lot from s_bottle x where x.name=b) and s.quantity<>0 $$;
create function pg_temp.op(k integer) returns uuid language sql security definer as $$ select o.id from public.stock_operations o where o.operation_key=pg_temp.key(k) and o.kind='collection_take_out' and o.owner_tenant_id in (pg_temp.home(1),pg_temp.home(3)) $$;
create function pg_temp.posted(k integer) returns text language sql security definer as $$
 select string_agg(concat_ws(' ',p.posting_ordinal,p.quantity_delta,p.unit_kind,a.kind,l.name),', ' order by p.posting_ordinal) from public.stock_movements m join public.stock_postings p on p.movement_id=m.id
  join public.stock_accounts a on a.id=p.account_id left join s_place l on l.id=a.custody_location_id where m.operation_id=pg_temp.op(k) $$;
-- The owner's history of a bottle, by its read: the kinds with the version after each, or one line.
create function pg_temp.told(who integer,b text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_personal_bottle_history(pg_temp.id(b),null);end $$;
create function pg_temp.kinds(who integer,b text) returns text language sql as $$ select string_agg(concat_ws(' ',x->>'kind',x->>'version'),', ' order by n) from jsonb_array_elements(pg_temp.told(who,b)->'rows') with ordinality l(x,n) $$;

insert into member_internal.accounts(account_id) values(pg_temp.account(1)),(pg_temp.account(2));
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-227a-'||i||'@example.test',now(),now(),now() from generate_series(1,5) i;
insert into public.actors(auth_user_id,disabled_at) values(pg_temp.account(3),null),(pg_temp.account(5),now());
set local role authenticated;
select pg_temp.as_user(1);select public.join_terroir(pg_temp.key(1),'ana','Ana',true,'age-1','US',true,'membership-test-1');
select pg_temp.as_user(2);select public.join_terroir(pg_temp.key(1),'ben','Ben',true,'age-1','US',true,'membership-test-1');
reset role;
-- ana's collections 1, 2, 4 and 5, beside the one she got by joining, and cleo's, number 3, which cleo may count but not serve from.
insert into public.tenants(id,kind,name) select pg_temp.home(i),'personal','Synthetic collection '||i from unnest(array[1,2,3,4,5]) i;
insert into public.personal_contexts(id,owner_actor_id) select pg_temp.home(i),pg_temp.actor(case i when 3 then 3 else 1 end) from unnest(array[1,2,3,4,5]) i;
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,can_count,can_manage_collection,granted_by_actor_id)
 select p.owner_actor_id,p.id,'personal','personal','owner',p.id<>pg_temp.home(3),p.id=pg_temp.home(3),true,p.owner_actor_id from public.personal_contexts p where p.id::text like 'f227a300-%';
set local role authenticated;
select pg_temp.fill(1,pg_temp.home(1),100,array['a1','a2','a3','a4','a5','a6']);
select pg_temp.fill(1,pg_temp.home(1),110,array['b1','b2','b3','b4','b5','b6']);
select pg_temp.fill(1,pg_temp.home(2),120,array['c1','c2']);
select pg_temp.fill(3,pg_temp.home(3),130,array['e1','e2','e3','e4','e5','e6']);
select pg_temp.fill(1,pg_temp.home(4),140,array['closed1','closed2']);
select pg_temp.fill(1,pg_temp.home(5),150,array['off1','off2']);
reset role;
create temporary table s_ben as select p.id from public.personal_contexts p where p.owner_actor_id=pg_temp.actor(2);
grant select on s_ben to authenticated;
set local role authenticated;
select pg_temp.fill(2,(select id from s_ben),160,array['d1']);
reset role;
-- A restaurant's bottle. ana has every right there, also the one to manage a collection. Only the row: no command here may reach it.
set local session_replication_role=replica;
insert into public.tenants(id,kind,name) values(pg_temp.home(8),'business','Synthetic restaurant');
insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,can_count,can_manage_collection,granted_by_actor_id) values(pg_temp.actor(1),pg_temp.home(8),'business','business_all','owner',true,true,true,pg_temp.actor(1)),
 (pg_temp.actor(1),(select id from s_ben),'personal','personal','owner',true,true,true,pg_temp.actor(2));
insert into public.physical_bottles(id,owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,captured_capacity_ml,remaining_ml,status)
 values(pg_temp.home(81),pg_temp.home(8),pg_temp.home(82),pg_temp.home(83),pg_temp.home(84),pg_temp.home(85),1,750,750,'sealed');
insert into s_bottle values('r1',pg_temp.home(81),pg_temp.home(83));
set local session_replication_role=origin;
-- What a trigger of another lane sees: every change of a bottle's row, and whether the event of that version is there already.
create function pg_temp.saw() returns trigger language plpgsql as $$ begin insert into pg_temp.s_change(bottle,was_out,is_out,version,recorded) values(new.id,old.retired,new.retired,new.state_version,
 exists(select 1 from public.physical_stock_events e where e.bottle_id=new.id and (e.after_state->>'stateVersion')::bigint=new.state_version));return null;end $$;
create trigger s_saw after update on public.physical_bottles for each row execute function pg_temp.saw();

-- a1 has a slot in a rack, and ana offers it.
create function pg_temp.keep_in(k integer,c jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(1);return public.run_storage_command(pg_temp.home(1),pg_temp.key(k),c);end $$;
create temporary table s_rack as select (pg_temp.keep_in(60,jsonb_build_object('kind','create_unit','name','Rack','look','rack','placeId',(select p.id from s_place p where p.home=pg_temp.home(1) and p.name='cellar'),'photo',null,
 'rows','[{"columns":3,"holds":1,"pile":false,"missing":[],"height":10}]'::jsonb))->>'unitId')::uuid id;
select pg_temp.keep_in(61,jsonb_build_object('kind','arrange','unitId',r.id,'expectedVersion',1,'moves',jsonb_build_array(jsonb_build_object('bottleId',pg_temp.id('a1'),'from',null,'to','{"row":1,"column":2,"place":1}'::jsonb)))) from s_rack r;
insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.home(91),m.member_id,'Synthetic estate','Synthetic wine' from public.member_profiles m where m.actor_id=pg_temp.actor(1);
insert into public.listings(listing_id,seller_id,bottle_id,owner_tenant_id,size_ml,wine_id,note,expires_at) select pg_temp.home(92),m.member_id,pg_temp.id('a1'),pg_temp.home(1),750,pg_temp.home(91),'Synthetic',now()+interval '9 days' from public.member_profiles m where m.actor_id=pg_temp.actor(1);
select is((select concat_ws(' ',bottle_gone,outcome is null) from public.listings where listing_id=pg_temp.home(92))||' '||(pg_temp.told(1,'a1')#>>'{bottle,slot,slotName}'),'f t Row 1, column 2','a1 is offered, and has its slot');

-- Who may call it, and what a caller has to be.
select is((select array_agg(p.proname||' '||r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.proname in ('take_out_personal_bottle','take_out_command_ok','check_take_out','check_operation') and has_function_privilege(r,p.oid,'execute')),array['take_out_personal_bottle authenticated'],'signed-in people call the command, and nobody a helper');
select is((select array_agg(concat_ws(' ',p.proname,p.prosecdef,p.provolatile,p.proconfig) order by p.pronamespace::regnamespace::text,p.proname) from pg_proc p where p.proname in ('take_out_personal_bottle','take_out_command_ok','check_take_out','check_operation')),
 array['take_out_personal_bottle t v {"search_path=\"\""}','check_operation t v {"search_path=\"\""}','check_take_out t v {"search_path=\"\""}','take_out_command_ok t i {"search_path=\"\""}'],'each runs as its owner with an empty search path');
select matches((select p.prosrc from pg_proc p where p.oid='public.take_out_personal_bottle(uuid,jsonb)'::regprocedure),
 'own_actor.*lock_physical_scope.*from public.stock_operations o.*stock_lots l where l.id=lot for update.*physical_bottles x where [^;]* for update;.*clock_timestamp.*state_version<>.*insert into public.stock_postings',
 'the collection, the lot and the bottle are locked in this order, before anything is read that they guard');
set local role authenticated;
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.take_out_personal_bottle(null,null)$$,'42501','SETUP_AUTH_REQUIRED','signed out comes before everything');
select throws_ok($$select pg_temp.run(5,900,'{}')$$,'42501','SETUP_ACTOR_DISABLED','an account that is turned off comes before the request');
select throws_ok($$select pg_temp.run(4,900,'{}')$$,'22023','BOTTLES_REQUEST_INVALID','the request comes before what an account without an actor owns');
select throws_ok($$select pg_temp.run(4,900,pg_temp.takes('a1',0))$$,'42501','BOTTLES_NOT_FOUND','which is nothing');
select pg_temp.as_user(1);
select throws_ok($$select public.take_out_personal_bottle(null,pg_temp.takes('a1',0))$$,'22023','BOTTLES_REQUEST_INVALID','no key');
select throws_ok(format('select pg_temp.run(1,900,%s)',c),'22023','BOTTLES_REQUEST_INVALID','not a command: '||c) from unnest(array['null','''null''','''[]''','''"take_out"''','''{}''',
 'pg_temp.takes(''a1'',0)-''note''','pg_temp.takes(''a1'',0)-''kind''','pg_temp.takes(''a1'',0)||''{"version":1}''','pg_temp.takes(''a1'',0)||''{"kind":"open"}''','pg_temp.takes(''a1'',0)||''{"kind":null}''','pg_temp.takes(''a1'',0)||''{"kind":"put_back"}''',
 'pg_temp.takes(''a1'',0)||jsonb_build_object(''bottleId'',upper(pg_temp.id(''a1'')::text))','pg_temp.takes(''a1'',0)||''{"bottleId":null}''','pg_temp.takes(''a1'',0)||''{"bottleId":7}''','pg_temp.takes(''a1'',0)||jsonb_build_object(''bottleId'',pg_temp.id(''a1'')||chr(10))',
 'pg_temp.takes(''a1'',-1)','pg_temp.takes(''a1'',9007199254740991)','pg_temp.takes(''a1'',0)||''{"expectedVersion":"0"}''','pg_temp.takes(''a1'',0)||''{"expectedVersion":0.0}''','pg_temp.takes(''a1'',0)||''{"expectedVersion":1e30}''','pg_temp.takes(''a1'',0)||''{"expectedVersion":null}''',
 'pg_temp.takes(''a1'',0,''corked'')','pg_temp.takes(''a1'',0,null)','pg_temp.takes(''a1'',0)||''{"reason":["sold"]}''','pg_temp.takes(''a1'',0,''other'')','pg_temp.takes(''a1'',0,''other'','''')','pg_temp.takes(''a1'',0,''sold'',''  '')','pg_temp.takes(''a1'',0,''sold'','' to a friend'')',
 'pg_temp.takes(''a1'',0,''sold'',''to a friend''||chr(10))','pg_temp.takes(''a1'',0,''sold'',chr(160)||''to a friend'')','pg_temp.takes(''a1'',0,''sold'',''to a friend''||chr(65279))','pg_temp.takes(''a1'',0,''sold'',chr(65279)||''to a friend'')','pg_temp.takes(''a1'',0,''other'',chr(65279))','pg_temp.takes(''a1'',0,''sold'',''a''||chr(9)||''b'')','pg_temp.takes(''a1'',0,''sold'',''a''||chr(133)||''b'')','pg_temp.takes(''a1'',0,''sold'',repeat(''x'',501))','pg_temp.takes(''a1'',0)||''{"note":5}''',
 'pg_temp.backs(''a1'',1,9)-''sameBottleHere''','pg_temp.backs(''a1'',1,9)||''{"sameBottleHere":false}''','pg_temp.backs(''a1'',1,9)||''{"sameBottleHere":"true"}''','pg_temp.backs(''a1'',1,9)||''{"undoesKey":null}''','pg_temp.backs(''a1'',1,9)||''{"undoesKey":"x"}''','pg_temp.backs(''a1'',1,9)||jsonb_build_object(''undoesKey'',upper(pg_temp.key(9)::text))','pg_temp.backs(''a1'',1,9)||jsonb_build_object(''undoesKey'',pg_temp.key(9)||chr(10))','pg_temp.backs(''a1'',1,9)||''{"note":null}''','pg_temp.backs(''a1'',1,9)||''{"expectedVersion":"1"}''']) c;

-- Taking one out.
insert into s_answer select 10,pg_temp.run(1,10,pg_temp.takes('a1',0,'given_away','For a friend'||chr(10)||'on her birthday'));
reset role;
create function pg_temp.event(k integer) returns uuid language sql security definer as $$ select e.id from public.physical_stock_events e where e.operation_id=pg_temp.op(k) $$;
select is((select j from s_answer where k=10),jsonb_build_object('version',1,'operationKey',pg_temp.key(10),'replayed',false,'command',pg_temp.takes('a1',0,'given_away','For a friend'||chr(10)||'on her birthday'),
 'entryId',pg_temp.event(10),'state','{"status":"sealed","remainingMl":750,"version":1}'::jsonb),'the answer is the receipt of the port, with the event''s id');
select is(pg_temp.row_of('a1'),'sealed 750 v1 out cellar','the bottle is out, still sealed and full, and keeps its place');
select is(pg_temp.posted(10),'1 -1 package available_sealed cellar, 2 1 package external_receipt','one package goes from its place to the outside, and no wine moves');
select is(pg_temp.stock_of('a1'),'available_sealed cellar 5, external_receipt -5','five are left');
select is((select string_agg(pg_temp.row_of(n),', ') from unnest(array['a2','a6','b1']) n),'sealed 750 v0 here cellar, sealed 750 v0 here cellar, sealed 750 v0 here cellar','no other bottle changed');
select is((select jsonb_agg(to_jsonb(m)-'id'-'operation_id'-'grant_id'-'occurred_at'-'source_ref') from public.stock_movements m where m.operation_id=pg_temp.op(10)),jsonb_build_array(jsonb_build_object('owner_tenant_id',pg_temp.home(1),'venue_id',null,
 'receipt_id',(select r.id from public.receipts r join public.stock_operations o on o.id=r.operation_id where o.operation_key=pg_temp.key(103)),'kind','take_out','actor_id',pg_temp.actor(1),'grant_scope_kind','personal','reverses_movement_id',null,'reason_code','given_away')),'the movement has the reason and the bottle''s own delivery');
select is((select count(*)::integer from public.physical_stock_events e join public.stock_operations o on o.id=e.operation_id join public.stock_movements m on m.id=e.movement_id and m.operation_id=o.id
 where o.id=pg_temp.op(10) and e.event_kind='take_out' and e.occurred_at=o.committed_at and m.occurred_at=o.committed_at and e.custody_location_id=(select p.id from s_place p where p.home=pg_temp.home(1) and p.name='cellar')),1,'one event, at the time and the place of the operation');
set local role authenticated;select pg_temp.as_user(1);
select is((select concat_ws(' ',count(*),count(*) filter(where bottle_id=pg_temp.id('a1'))) from public.pilot_stock_bottles where lot_id=(select lot from s_bottle where name='a1')),'5 0','the collection page doesn''t list it any more');
select is((select concat_ws(' ',l.package_count,l.materialized_count) from public.pilot_stock_lots l where l.lot_id=(select lot from s_bottle where name='a1')),'5 5','nor the lots');
select is(jsonb_array_length(public.pilot_materialize_bottles(pg_temp.home(1),null,pg_temp.key(901),jsonb_build_object('version',1,'lotId',(select lot from s_bottle where name='a1')))->'bottleIds'),5,'and setting up the lot again makes no bottle for it');
-- What its owner reads, and what else the leaving did.
select is(pg_temp.kinds(1,'a1'),'added, placed 0, take_out 1, left 1','its history has the leaving, and then the slot that it left');
select is(pg_temp.told(1,'a1')#>'{rows,2}',(select jsonb_build_object('kind','take_out','entryId',j->'entryId','at',pg_temp.told(1,'a1')#>'{rows,2,at}','version',1,'operationKey',pg_temp.key(10),'undone',false,'reason','given_away','note','For a friend'||chr(10)||'on her birthday') from s_answer where k=10),'the line has all that the port asks');
select is((select concat_ws(' ',b->'gone',b->'slot',b->'state') from (select pg_temp.told(1,'a1')->'bottle' b) x),'true null {"status": "sealed", "version": 1, "remainingMl": 750}','the bottle is gone and in no slot');
select is(pg_temp.told(1,'a1')#>>'{rows,3,reason}','retired','the slot says why');
reset role;
select is((select concat_ws(' ',bottle_gone,outcome is null) from public.listings where listing_id=pg_temp.home(92)),'t t','its listing says that the bottle is gone');
set local role authenticated;select pg_temp.as_user(1);
-- Every reason of the port.
select pg_temp.run(1,30+i::integer,pg_temp.takes('b'||i,0,why,case why when 'other' then repeat('é',500) end)) from unnest(array['sold','broken','lost','mistake','other']) with ordinality u(why,i);
reset role;
select is((select string_agg(m.reason_code,' ' order by o.operation_key) from public.stock_movements m join public.stock_operations o on o.id=m.operation_id where o.id in (select pg_temp.op(30+i) from generate_series(1,5) i)),'sold broken lost mistake other','each reason is kept, and a note may have 500 characters');

-- The same key.
set local role authenticated;
select is(pg_temp.run(1,10,pg_temp.takes('a1',0,'given_away','For a friend'||chr(10)||'on her birthday')),(select j||'{"replayed":true}' from s_answer where k=10),'the same key and command: the first answer again');
select throws_ok(format('select pg_temp.run(1,10,%s)',c),'23505','BOTTLES_KEY_CONFLICT','the same key with another command: '||c) from unnest(array['pg_temp.takes(''a1'',0,''given_away'')','pg_temp.takes(''a1'',1,''given_away'',''For a friend''||chr(10)||''on her birthday'')',
 'pg_temp.takes(''a2'',0,''given_away'',''For a friend''||chr(10)||''on her birthday'')','pg_temp.backs(''a1'',1,10)']) c;
select throws_ok(format('select pg_temp.run(1,10,pg_temp.takes(%L,0))',b),'42501','BOTTLES_NOT_FOUND','whose bottle it is comes before the key: '||b) from unnest(array['d1','nothing']) b;
select throws_ok($$select pg_temp.run(1,103,pg_temp.takes('a2',0))$$,'23505','BOTTLES_KEY_CONFLICT','a key of another kind of entry of this collection');
select is(pg_temp.run(2,10,pg_temp.takes('d1',0))->>'replayed','false','ben has keys of his own');
select is(pg_temp.run(1,10,pg_temp.takes('c1',0))->>'replayed','false','and so has each collection: the same key there is another command');
select is(pg_temp.run(1,10,pg_temp.takes('c1',0))->>'replayed','true','with an answer of its own');
select is(pg_temp.run(1,123,pg_temp.takes('b6',0))->'state'->>'version','1','and so is the key of a delivery there');
select is(pg_temp.run(1,124,pg_temp.backs('b6',1,123))->'state'->>'version','2','which also undoes it');
select is(pg_temp.run(1,11,pg_temp.takes('c2',0))->'state'->>'version','1','another bottle of that collection');
reset role;

-- Whose bottle.
update public.scope_grants set can_manage_collection=true where tenant_id=pg_temp.home(3);
set local role authenticated;
select pg_temp.run(1,12,pg_temp.takes('closed1',0)),pg_temp.run(1,13,pg_temp.takes('off1',0));
reset role;
update public.tenants set archived_at=now() where id=pg_temp.home(4);
update public.scope_grants set can_manage_collection=false where tenant_id=pg_temp.home(5);
set local role authenticated;
select throws_ok(format('select pg_temp.run(1,900,pg_temp.%s)',format(c,b)),'42501','BOTTLES_NOT_FOUND','not in her collections, whatever the version: '||format(c,b))
 from unnest(array['nothing','d1','e1','r1','closed1','closed2','off1','off2']) b cross join unnest(array['takes(%L,99)','backs(%L,99,12)']) c;
select throws_ok(format('select pg_temp.run(1,%s,pg_temp.takes(%L,0))',k,b),'42501','BOTTLES_NOT_FOUND','nor a command that was done before, while her collection is '||why) from (values(12,'closed1','archived'),(13,'off1','one she may not manage')) x(k,b,why);
reset role;
update public.scope_grants set can_manage_collection=true,revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=pg_temp.home(5);
set local role authenticated;
select throws_ok($$select pg_temp.run(1,900,pg_temp.takes('off2',0))$$,'42501','BOTTLES_NOT_FOUND','a grant that was taken back');
select is(pg_temp.run(3,14,pg_temp.takes('e1',0,'sold','To a neighbour'))->'state'->>'version','1','cleo never joined and may not serve: no profile, age, consent or can_service is asked');
create function pg_temp.holds(who integer) returns integer language sql as $$ select count(*)::integer from pg_locks l where l.locktype='advisory' and l.pid=pg_backend_pid() and l.granted and ((l.classid::bigint<<32)|l.objid::bigint)=hashtextextended('pilot_setup:'||pg_temp.account(who),175) $$;
select is(pg_temp.holds(1)||' '||pg_temp.holds(3),'1 0','ana joined in here, so this transaction holds her account. It never asked for cleo''s');

-- The state that the person saw.
select throws_ok($$select pg_temp.run(1,900,pg_temp.takes('a2',1))$$,'PT409','BOTTLES_CHANGED','a version that isn''t there yet');
select throws_ok($$select pg_temp.run(1,900,pg_temp.takes('a2',9007199254740990))$$,'PT409','BOTTLES_CHANGED','nor the highest one of the port');
select throws_ok($$select pg_temp.run(1,900,pg_temp.takes('a1',1))$$,'PT409','BOTTLES_CHANGED','one that is out already');
select is(pg_temp.serve(1,300,'b6','open','{"preservationMethod":"none"}'),'open','one is opened');
select throws_ok($$select pg_temp.run(1,900,pg_temp.takes('b6',3))$$,'PT409','BOTTLES_CHANGED','an open bottle');
select throws_ok($$select pg_temp.run(1,900,pg_temp.takes('b6',2))$$,'PT409','BOTTLES_CHANGED','and the version from before');
select is(pg_temp.serve(1,301,'b6','pour','{"amountMl":750}')||pg_temp.serve(1,302,'b6','close','{}'),'openclosed','it is finished');
select throws_ok($$select pg_temp.run(1,900,pg_temp.takes('b6',5))$$,'PT409','BOTTLES_CHANGED','a finished bottle');
select throws_ok($$select pg_temp.serve(1,303,'a1','open','{"preservationMethod":"none"}')$$,'22023','PHYSICAL_IDENTITY_MISMATCH','a bottle that is out can''t be opened');
select throws_ok($$select pg_temp.keep(1,pg_temp.home(1),304,pg_temp.moves('a1',1,pg_temp.home(1),'shelf'))$$,'22023','PHYSICAL_IDENTITY_MISMATCH','nor moved');
select is(pg_temp.run(1,900,pg_temp.takes('a2',0))->>'replayed','false','a refusal used up no key');

-- Putting back.
select throws_ok($$select pg_temp.run(1,902,pg_temp.backs('a1',2,10))$$,'PT409','BOTTLES_CHANGED','another version comes first');
select throws_ok(format('select pg_temp.run(1,902,pg_temp.backs(%L,1,%s))',b,k),'PT409','BOTTLES_UNDO_UNAVAILABLE',why) from (values('a1',900,'the key of another bottle''s entry'),('a1',902,'its own key'),('a1',777,'a key that nobody used'),('a1',103,'the key of a delivery'),('a1',11,'a key of her other collection'),('b1',10,'another bottle')) x(b,k,why);
insert into s_answer select 20,pg_temp.run(1,20,pg_temp.backs('a1',1,10));
reset role;
select is((select j from s_answer where k=20),jsonb_build_object('version',1,'operationKey',pg_temp.key(20),'replayed',false,'command',pg_temp.backs('a1',1,10),'entryId',pg_temp.event(20),'state','{"status":"sealed","remainingMl":750,"version":2}'::jsonb),'its receipt');
select is(pg_temp.row_of('a1')||'; '||pg_temp.posted(20)||'; '||pg_temp.stock_of('a1'),'sealed 750 v2 here cellar; 1 1 package available_sealed cellar, 2 -1 package external_receipt; available_sealed cellar 5, external_receipt -5','it is back in its place with the opposite postings, and a2 is out');
select is((select concat_ws(' ',m.kind,e.event_kind,m.reason_code is null,m.reverses_movement_id=(select x.id from public.stock_movements x where x.operation_id=pg_temp.op(10)),e.reverses_event_id=pg_temp.event(10))
 from public.stock_movements m join public.physical_stock_events e on e.movement_id=m.id where m.operation_id=pg_temp.op(20)),'undo undo t t t','an undo of that movement and that event');
select is((select array_agg(concat_ws(' ',m.source_ref,e.entry_ordinal,e.after_state->'retired',e.before_state->'retired') order by e.occurred_at) from public.stock_movements m join public.physical_stock_events e on e.movement_id=m.id where m.operation_id in (pg_temp.op(10),pg_temp.op(20))),
 array['Taken out of a personal collection 0 true','Put back in a personal collection 0 true'],'each movement says what it was, and the state between the two that the bottle is out');
-- The two entries of the lane's history, read from the rows.
select is((select jsonb_agg(x-'at' order by n) from jsonb_array_elements(pg_temp.told(1,'a1')->'rows') with ordinality l(x,n) where x->>'kind' in ('take_out','put_back')),
 jsonb_build_array(jsonb_build_object('kind','take_out','version',1,'reason','given_away','note','For a friend'||chr(10)||'on her birthday','operationKey',pg_temp.key(10),'undone',true,'entryId',pg_temp.event(10)),jsonb_build_object('kind','put_back','version',2,'undoes',pg_temp.event(10),'entryId',pg_temp.event(20))),'its history has both, and the first one is undone');
select is((select concat_ws(' ',b->'gone',b->'slot') from (select pg_temp.told(1,'a1')->'bottle' b) x),'false null','it is here again, in no slot');
select is((select array_agg(concat_ws(' ',c.was_out,c.is_out,c.version,c.recorded) order by c.n) from s_change c where c.bottle=pg_temp.id('a1')),array['f t 1 f','t f 2 f'],'each command changes the row once, before its event is added');
set local role authenticated;
select is(pg_temp.run(1,20,pg_temp.backs('a1',1,10)),(select j||'{"replayed":true}' from s_answer where k=20),'the same key and command again');
select is(pg_temp.run(1,10,pg_temp.takes('a1',0,'given_away','For a friend'||chr(10)||'on her birthday')),(select j||'{"replayed":true}' from s_answer where k=10),'the first command still has its first answer');
select throws_ok($$select pg_temp.run(1,20,pg_temp.backs('a1',2,10))$$,'23505','BOTTLES_KEY_CONFLICT','not with another version');
select throws_ok($$select pg_temp.run(1,902,pg_temp.backs('a1',2,10))$$,'PT409','BOTTLES_CHANGED','it can''t come back twice: it is here');
select throws_ok($$select pg_temp.run(1,902,pg_temp.takes('a1',1))$$,'PT409','BOTTLES_CHANGED','a sealed bottle that is here, with a version from before');
-- Again, from another place.
select pg_temp.keep(1,pg_temp.home(1),310,pg_temp.moves('a1',2,pg_temp.home(1),'shelf'));
select is(pg_temp.run(1,21,pg_temp.takes('a1',3,'lost'))->'state'->>'version','4','it leaves from the shelf');
select is(pg_temp.stock_of('a1'),'available_sealed cellar 4, external_receipt -4','nothing is left there');
select throws_ok($$select pg_temp.run(1,902,pg_temp.backs('a1',4,10))$$,'PT409','BOTTLES_UNDO_UNAVAILABLE','its first leaving is not the last word any more');
select throws_ok($$select pg_temp.run(1,902,pg_temp.backs('a1',4,20))$$,'PT409','BOTTLES_UNDO_UNAVAILABLE','nor is a putting back undone');
select throws_ok($$select pg_temp.run(1,902,pg_temp.backs('a1',3,21))$$,'PT409','BOTTLES_CHANGED','a version from before doesn''t bring it back');
select is(pg_temp.run(1,22,pg_temp.backs('a1',4,21))->'state'->>'version','5','and comes back');
select is(pg_temp.row_of('a1')||'; '||pg_temp.stock_of('a1'),'sealed 750 v5 here shelf; available_sealed cellar 4, available_sealed shelf 1, external_receipt -5','to the shelf');
select is(pg_temp.serve(1,320,'a1','open','{"preservationMethod":"none"}')||' '||pg_temp.serve(1,321,'a1','pour','{"amountMl":150}'),'open open','it can be opened and poured like any other');
select throws_ok(format('select pg_temp.run(1,902,pg_temp.backs(''a1'',7,%s))',k),'PT409','BOTTLES_CHANGED',why) from (values(21,'an open bottle doesn''t come back'),(321,'and a pour isn''t undone here')) x(k,why);
select is(pg_temp.serve(1,322,'a1','undo',jsonb_build_object('reversalOfOperationKey',pg_temp.key(321),'restoreMl',150,'confirmsSameBottlePresent',true)),'open','the older command undoes the pour');
select is(pg_temp.kinds(1,'a1'),'added, placed 0, take_out 1, left 1, put_back 2, move 3, take_out 4, put_back 5, open 6, pour 7, undo 8','its whole history, where the undo of a pour is still an undo');
-- Its photos.
select is(array(select public.pilot_collection_object_owner(concat_ws('/',pg_temp.home(1),pg_temp.id(b),pg_temp.key(1))||'.png') from unnest(array['a1','a2','a3']) b),array[true,false,true],'the photos of a bottle that is out are closed, and open again when it is back');

-- What a count did stays. No person gets the right to count a personal collection today; cleo has it here.
select pg_temp.run(3,40,pg_temp.takes('e6',0)),pg_temp.run(3,41,pg_temp.backs('e6',1,40));
select pg_temp.count_place(400,'e6','cellar',4);
select is(pg_temp.row_of('e6'),'sealed 750 v3 out cellar','a count found one less and retired e6');
select throws_ok($$select pg_temp.run(3,902,pg_temp.backs('e6',3,40))$$,'PT409','BOTTLES_UNDO_UNAVAILABLE','it never comes back');
select is(pg_temp.kinds(3,'e6'),'added, take_out 1, put_back 2','its history stays readable');
select throws_ok($$select pg_temp.run(3,902,pg_temp.takes('e6',3))$$,'PT409','BOTTLES_CHANGED','nor leaves');
select throws_ok($$select pg_temp.run(3,902,pg_temp.backs('e1',1,14))$$,'PT409','BOTTLES_UNDO_UNAVAILABLE','and e1 left before that count, which settled its place');
select pg_temp.run(3,42,pg_temp.takes('e2',0)),pg_temp.run(3,43,pg_temp.backs('e2',1,42));
select is(pg_temp.row_of('e2'),'sealed 750 v2 here cellar','a count from before doesn''t matter');
select pg_temp.keep(3,pg_temp.home(3),410,pg_temp.moves('e3',0,pg_temp.home(3),'shelf')),pg_temp.keep(3,pg_temp.home(3),411,pg_temp.moves('e4',0,pg_temp.home(3),'shelf'));
select pg_temp.run(3,44,pg_temp.takes('e3',1));
select pg_temp.count_place(420,'e6','cellar',2);
select is(pg_temp.run(3,45,pg_temp.backs('e3',2,44))->>'replayed','false','nor does a later one in another place that found what the records held');
select pg_temp.run(3,46,pg_temp.takes('e3',3));
select pg_temp.count_place(430,'e6','cellar',3);
select throws_ok($$select pg_temp.run(3,902,pg_temp.backs('e3',4,46))$$,'PT409','BOTTLES_UNDO_UNAVAILABLE','but one that found more may have found this one');

-- The checks of commit refuse a row that doesn't fit. $1 is the operation. Every change is taken back.
reset role;
create function pg_temp.spoil(k integer,change text) returns text language plpgsql as $$
declare operation uuid:=pg_temp.op(k);
begin
 set local session_replication_role=replica;execute change using operation;set local session_replication_role=origin;
 perform stock_internal.check_operation(operation);raise exception 'passed';
exception when others then return sqlerrm;end $$;
create function pg_temp.payload(what text) returns text language sql as $$
 select 'update public.stock_operations o set canonical_payload=x.p,payload_sha256=sha256(convert_to(x.p::text,''UTF8'')) from (select '||what||' p from public.stock_operations where id=$1) x where o.id=$1' $$;
select is(pg_temp.spoil(900,'select $1'),'passed','a2 is out, and its rows fit');
select is(pg_temp.spoil(22,'select $1'),'passed','a1 came back, and those fit');
select is(pg_temp.spoil(k,change),answer,answer||' for '||k||': '||change) from (values
 (900,'update public.stock_movements set reason_code=''lost'' where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (22,'update public.stock_movements set reason_code=''lost'' where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.stock_movements set occurred_at=occurred_at-interval ''1 day'' where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.stock_movements set receipt_id=(select r.id from public.receipts r where r.owner_tenant_id=owner_tenant_id and r.id<>receipt_id limit 1) where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'with n as (insert into public.stock_movements select (jsonb_populate_record(m,jsonb_build_object(''id'',gen_random_uuid(),''operation_id'',pg_temp.op(22)))).* from public.stock_movements m where m.operation_id=$1 returning id) update public.physical_stock_events set movement_id=(select id from n) where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.physical_stock_events set occurred_at=occurred_at-interval ''1 day'' where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.physical_stock_events set bottle_id=pg_temp.id(''a3'') where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.physical_stock_events set lot_id=(select lot from s_bottle where name=''b1'') where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.physical_stock_events set event_kind=''undo'' where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.physical_stock_events set before_state=before_state||''{"remainingMl":700}'' where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.physical_stock_events set after_state=after_state||''{"status":"closed"}'' where operation_id=$1','PHYSICAL_RESULT_BINDING'),
 (900,'update public.physical_stock_events set after_state=after_state||''{"stateVersion":3}'' where operation_id=$1','PHYSICAL_RESULT_BINDING'),
 (900,'update public.physical_stock_events set after_state=after_state-''retired'' where operation_id=$1','PHYSICAL_RESULT_BINDING'),
 (22,'update public.physical_stock_events set after_state=after_state||''{"retired":true}'' where operation_id=$1','PHYSICAL_RESULT_BINDING'),
 (22,'update public.physical_stock_events set before_state=before_state-''retired'' where operation_id=$1','PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,'update public.physical_stock_events set reverses_event_id=pg_temp.event(14) where operation_id=$1','PHYSICAL_REVERSAL_INVALID'),
 (22,'update public.physical_stock_events set reverses_event_id=null where operation_id=$1','PHYSICAL_REVERSAL_INVALID'),
 (22,'update public.physical_stock_events set reverses_event_id=pg_temp.event(31) where operation_id=$1','PHYSICAL_REVERSAL_INVALID'),
 (22,'update public.physical_stock_events set reverses_event_id=(select e.id from public.physical_stock_events e join public.stock_operations o on o.id=e.operation_id where o.operation_key=pg_temp.key(310)) where operation_id=$1','PHYSICAL_REVERSAL_INVALID'),
 (22,'update public.physical_stock_events set event_kind=''write_off'' where id=(select e.reverses_event_id from public.physical_stock_events e where e.operation_id=$1)','PHYSICAL_REVERSAL_INVALID'),
 (22,'update public.physical_stock_events set after_state=after_state||''{"remainingMl":749}'' where id=(select e.reverses_event_id from public.physical_stock_events e where e.operation_id=$1)','PHYSICAL_REVERSAL_INVALID'),
 (22,'update public.physical_stock_events set custody_location_id=(select id from s_place where home=owner_tenant_id and name=''cellar'') where id=(select e.reverses_event_id from public.physical_stock_events e where e.operation_id=$1)','PHYSICAL_REVERSAL_INVALID'),
 (22,pg_temp.payload('jsonb_set(canonical_payload,''{4,undoesKey}'',to_jsonb(pg_temp.key(10)))'),'PHYSICAL_REVERSAL_INVALID'),
 (900,'update public.stock_postings set posting_ordinal=3 where posting_ordinal=2 and movement_id=(select id from public.stock_movements where operation_id=$1)','PHYSICAL_EFFECT_BINDING'),
 (900,'update public.stock_postings set posting_ordinal=3 where posting_ordinal=1 and movement_id=(select id from public.stock_movements where operation_id=$1)','PHYSICAL_EFFECT_BINDING'),
 (31,'with p as (update public.stock_postings x set lot_id=(select lot from s_bottle where name=''a1'') from public.stock_postings was where was.id=x.id and x.movement_id=(select id from public.stock_movements where operation_id=$1) returning was.lot_id old_lot,x.lot_id new_lot,x.account_id,x.quantity_delta d) update public.stock_balances b set quantity=b.quantity+case when b.lot_id=p.new_lot then d else -d end,posting_version=b.posting_version+case when b.lot_id=p.new_lot then 1 else -1 end from p where b.account_id=p.account_id and b.lot_id in (p.old_lot,p.new_lot)','PHYSICAL_EFFECT_BINDING'),
 (900,'with q as (select stock_internal.account(m.owner_tenant_id,e.custody_location_id,''quarantine'',''package'') id from public.stock_movements m join public.physical_stock_events e on e.movement_id=m.id where m.operation_id=$1),p as (update public.stock_postings x set account_id=q.id from q,public.stock_postings was where was.id=x.id and x.posting_ordinal=2 and x.movement_id=(select id from public.stock_movements where operation_id=$1) returning x.owner_tenant_id,x.lot_id,was.account_id old_account,x.account_id),n as (insert into public.stock_balances select owner_tenant_id,lot_id,account_id,''package'',1,1,now() from p) update public.stock_balances b set quantity=quantity-1,posting_version=posting_version-1 from p where b.lot_id=p.lot_id and b.account_id=p.old_account','PHYSICAL_EFFECT_BINDING'),
 (900,'update public.physical_stock_events set custody_location_id=(select id from s_place where home=owner_tenant_id and name=''shelf'') where operation_id=$1','PHYSICAL_EFFECT_BINDING'),
 (900,'update public.stock_accounts set kind=''quarantine'' where kind=''available_sealed'' and id in (select p.account_id from public.stock_postings p join public.stock_movements m on m.id=p.movement_id where m.operation_id=$1)','PHYSICAL_EFFECT_BINDING'),
 (900,'with p as (update public.stock_postings set quantity_delta=2*quantity_delta where movement_id=(select id from public.stock_movements where operation_id=$1) returning lot_id,account_id,quantity_delta/2 more) update public.stock_balances b set quantity=quantity+p.more from p where p.lot_id=b.lot_id and p.account_id=b.account_id','PHYSICAL_EFFECT_BINDING'),
 (900,'with p as (insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) select p.movement_id,p.owner_tenant_id,p.lot_id,p.account_id,p.unit_kind,d,d+4 from public.stock_postings p join public.stock_movements m on m.id=p.movement_id cross join unnest(array[-1,1]) d where m.operation_id=$1 and p.posting_ordinal=1 returning lot_id,account_id) update public.stock_balances b set posting_version=posting_version+2 from p where p.lot_id=b.lot_id and p.account_id=b.account_id','PHYSICAL_EFFECT_BINDING'),
 (900,'update public.stock_operations set result=result||''{"replayed":true}'' where id=$1','PHYSICAL_RESULT_BINDING'),
 (900,'update public.stock_operations set result=jsonb_set(result,''{state,version}'',''2'') where id=$1','PHYSICAL_RESULT_BINDING'),
 (900,'update public.stock_operations set result=result||jsonb_build_object(''entryId'',pg_temp.event(10)) where id=$1','PHYSICAL_RESULT_BINDING'),
 (900,pg_temp.payload('jsonb_set(canonical_payload,''{4,note}'',''"Another note"'')'),'PHYSICAL_RESULT_BINDING'),
 (900,pg_temp.payload('jsonb_set(canonical_payload,''{4,expectedVersion}'',''3'')'),'PHYSICAL_COMMAND_EFFECT_BINDING'),
 (900,pg_temp.payload('jsonb_set(canonical_payload,''{4,price}'',''12'')'),'PHYSICAL_OPERATION_INCOMPLETE'),
 (900,pg_temp.payload('canonical_payload||''[1]'''),'PHYSICAL_OPERATION_INCOMPLETE'),
 (900,'delete from public.physical_stock_events where operation_id=$1','PHYSICAL_OPERATION_INCOMPLETE'),
 (900,'insert into public.stock_movements select (jsonb_populate_record(m,jsonb_build_object(''id'',gen_random_uuid(),''kind'',''count'',''reason_code'',null))).* from public.stock_movements m where m.operation_id=$1','PHYSICAL_OPERATION_INCOMPLETE'),
 (900,'insert into public.stock_conversions select m.id,pg_temp.id(''a2''),1,750,750 from public.stock_movements m where m.operation_id=$1','PHYSICAL_OPERATION_INCOMPLETE'),
 (900,'update public.physical_bottles set retired=false where id=pg_temp.id(''a2'') and $1 is not null','PHYSICAL_EVENT_STATE_DRIFT'),
 (900,'update public.physical_bottles set state_version=2 where id=pg_temp.id(''a2'') and $1 is not null','PHYSICAL_EVENT_STATE_DRIFT'),
 (900,'update public.physical_bottles set status=''open'' where id=pg_temp.id(''a2'') and $1 is not null','PHYSICAL_EVENT_STATE_DRIFT'),
 (900,'update public.physical_bottles set custody_location_id=(select id from s_place where home=owner_tenant_id and name=''shelf'') where id=pg_temp.id(''a2'') and $1 is not null','PHYSICAL_EVENT_STATE_DRIFT'),
 (43,'update public.physical_bottles set retired=true where id=pg_temp.id(''e2'') and $1 is not null','PHYSICAL_EVENT_STATE_DRIFT'),
 (43,'update public.physical_bottles set state_version=3 where id=pg_temp.id(''e2'') and $1 is not null','PHYSICAL_EVENT_STATE_DRIFT'),
 (900,'update public.stock_operations set payload_sha256=sha256(''x'') where id=$1','PHYSICAL_OPERATION_INTEGRITY'),
 (43,'update public.stock_operations set kind=''collection_move'' where id=$1','PHYSICAL_UNEXPECTED_EFFECT'),
 (900,'update public.stock_operations set kind=''collection_move'' where id=$1','PHYSICAL_UNEXPECTED_EFFECT'),
 (900,'with gone as (delete from public.physical_stock_events where operation_id=$1) update public.stock_operations set kind=''collection_move'' where id=$1','PHYSICAL_UNEXPECTED_EFFECT'),
 (43,'with gone as (delete from public.physical_stock_events where operation_id=$1) update public.stock_operations set kind=''collection_move'' where id=$1','PHYSICAL_UNEXPECTED_EFFECT'),
 (43,'with gone as (delete from public.stock_movements where operation_id=$1) update public.stock_operations set kind=''collection_move'' where id=$1','PHYSICAL_UNEXPECTED_EFFECT'),
 (900,'with gone as (delete from public.stock_movements where operation_id=$1) update public.stock_operations set kind=''collection_move'' where id=$1','PHYSICAL_UNEXPECTED_EFFECT')) x(k,change,answer);
select is(pg_temp.spoil(41,'select $1'),'passed','the putting back of a bottle that a count retired later still fits');
-- a2 is out and a3 is here, sealed, in the same lot and place.
create function pg_temp.by_hand(change text) returns text language plpgsql as $$
begin execute change;set constraints all immediate;raise exception 'passed';exception when others then set constraints all deferred;return sqlerrm;end $$;
select is(pg_temp.by_hand('update public.physical_bottles set retired=(id=pg_temp.id(''a3'')) where id in (pg_temp.id(''a2''),pg_temp.id(''a3''))'),'PHYSICAL_EVENT_STATE_DRIFT','no bottle comes back without its event, also when the numbers fit');
select is(pg_temp.by_hand('insert into public.physical_stock_events select (jsonb_populate_record(e,jsonb_build_object(''id'',gen_random_uuid(),''entry_ordinal'',1,''before_state'',e.after_state-''retired'',''after_state'',e.after_state||''{"stateVersion":2}''))).* from public.physical_stock_events e where e.id=pg_temp.event(900)'),'PHYSICAL_EVENT_CHAIN','and no event but its undo follows a taking out');
select throws_ok(format('insert into public.stock_movements select (jsonb_populate_record(m,%L::jsonb||jsonb_build_object(''id'',gen_random_uuid(),''operation_id'',pg_temp.op(900)))).* from public.stock_movements m where m.operation_id=pg_temp.op(22)',c),'23514','new row for relation "stock_movements" violates check constraint "stock_movements_check"','a movement can''t be '||c)
 from unnest(array['{"kind":"take_out","reverses_movement_id":null,"reason_code":null}','{"kind":"take_out","reverses_movement_id":null,"reason_code":"corked"}','{"kind":"take_out","reason_code":"sold"}','{"kind":"write_off","reverses_movement_id":null,"reason_code":"sold"}','{"kind":"write_off","reason_code":"corked"}',
 '{"kind":"undo","reverses_movement_id":null}','{"kind":"receive"}','{"kind":"receive","reverses_movement_id":null,"reason_code":"sold"}','{"kind":"reverse"}','{"kind":"reverse","reverses_movement_id":null,"reason_code":"sold"}','{"kind":"open"}','{"kind":"pour"}','{"kind":"waste"}','{"kind":"close"}','{"kind":"count"}','{"kind":"move"}']) c;
select is((select string_agg(k,' ') from (values('stock_operations_kind_check','receive reverse replace physical_materialize physical_service physical_count count_session collection_identity collection_location collection_move collection_photo personal_receive pos_observe pos_link pos_import pos_import_v2 pos_mapping venue_place_create venue_sealed_move bottle_disposal pour_comp physical_materialize_batch venue_sealed_batch_move count_set_aside count_carry'),
 ('stock_movements_kind_check','receive reverse open pour waste close undo count move write_off'),('physical_stock_events_event_kind_check','open pour waste close undo count move sealed_count write_off')) x(name,kinds) cross join unnest(string_to_array(kinds,' ')) k
 where not exists(select 1 from pg_constraint c where c.conname=x.name and pg_get_constraintdef(c.oid) like '%'''||k||'''%')),null,'every older kind is still allowed');

-- Closing the profile changes nothing here.
set local role authenticated;select pg_temp.as_user(1);
select public.close_membership(pg_temp.key(50));
select is(pg_temp.run(1,51,pg_temp.backs('a2',1,900))->'state','{"status":"sealed","remainingMl":750,"version":2}'::jsonb,'a2 comes back after ana closed her profile');
reset role;
select lives_ok('set constraints all immediate','every row of this suite passes the checks of commit');
create or replace function stock_internal.lock_physical_scope(p_tenant uuid,p_venue uuid,p_capability text) returns public.scope_grants language plpgsql security definer set search_path='' as $$ begin raise exception using errcode='42501',message='permission denied for table tenants';end $$;
select throws_ok($$select pg_temp.run(1,902,pg_temp.takes('a3',0))$$,'42501','permission denied for table tenants','a fault isn''t told as a missing bottle');
-- The account is turned off while the command waits for the collection: asked again, own_actor says so.
create temporary sequence s_asked;
create or replace function member_internal.own_actor() returns uuid language plpgsql volatile security definer set search_path='' as $$ begin
 if nextval('pg_temp.s_asked')>1 then raise exception using errcode='42501',message='SETUP_ACTOR_DISABLED';end if;return null;end $$;
create or replace function stock_internal.lock_physical_scope(p_tenant uuid,p_venue uuid,p_capability text) returns public.scope_grants language plpgsql security definer set search_path='' as $$ begin raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end $$;
select throws_ok($$select pg_temp.run(1,902,pg_temp.takes('a3',0))$$,'42501','SETUP_ACTOR_DISABLED','an account that was turned off meanwhile is told so');
-- Going down stops while any of this is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.stock_operations where kind='collection_take_out') then
  raise exception using errcode='55000',message='PERSONAL_BOTTLE_OUT_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PERSONAL_BOTTLE_OUT_DOWN_REQUIRES_NO_ROWS','the down file refuses');
select * from finish();
