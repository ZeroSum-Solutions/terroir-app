-- 0190 operation lookup. Run as postgres against the bootstrapped candidate; rollback-only.
-- Proves that pilot_read_operation tells a person only about their own stock entry, at a venue where they still have the
-- access that entry's write asks for, and that every other case is the same answer. Actors (fixtures/0153 and 0154):
-- 1 has every right at venue A1 and, from this file, at A2 and at B1 of the other business; 2 only receives at A1.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. An entry that another session has written
-- and not committed can't be shown inside one transaction, so this file does not cover it.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql

create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.k(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1908000',i) $$;
create function pg_temp.biz(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1534000',i) $$;
create function pg_temp.venue(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1535000',i) $$;
create function pg_temp.nothing() returns jsonb language sql immutable as $$ select '{"version":1,"status":"not_recorded_yet"}'::jsonb $$;
-- What actor i is told about key n. Venue 3 is B1, of business 2.
create function pg_temp.look(i integer,n integer,p_venue integer default 1,p_biz integer default 1) returns jsonb language plpgsql as $$
begin
 perform pg_temp.as_actor(i);
 return public.pilot_read_operation(pg_temp.biz(p_biz),pg_temp.venue(p_venue),pg_temp.k(n));
end $$;

select ok((select prosecdef and provolatile='s' and proconfig=array['search_path=""'] from pg_proc
 where oid='public.pilot_read_operation(uuid,uuid,uuid)'::regprocedure),'it runs as its owner with an empty search path and cannot write');
select ok(has_function_privilege('authenticated','public.pilot_read_operation(uuid,uuid,uuid)','EXECUTE')
 and not has_function_privilege('anon','public.pilot_read_operation(uuid,uuid,uuid)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_read_operation(uuid,uuid,uuid)','EXECUTE')
 and not exists(select 1 from pg_proc p,aclexplode(p.proacl) x where p.oid='public.pilot_read_operation(uuid,uuid,uuid)'::regprocedure
  and x.grantee=0),'only authenticated callers may execute it');
select ok(not has_table_privilege('authenticated','public.stock_operations','SELECT'),'the operations themselves stay unreadable');

update public.scope_grants set can_manage_places=true,can_place_sealed=true where id='f1536000-0000-4000-8000-000000000001';
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,view_cost,can_receive,
 can_correct,enter_cost,can_service,can_count,can_reconcile_pos,can_manage_places,can_place_sealed,granted_by_actor_id)
 select pg_temp.uid('f1906000',v),pg_temp.uid('f1532000',1),pg_temp.biz(b),'business','venue',pg_temp.venue(v),'staff',
 true,true,true,true,true,true,true,true,true,true,pg_temp.uid('f1532000',1) from (values (2,1),(3,2)) g(v,b);

-- One real entry of each kind a screen sends, through its own command. `command` is what the caller sent.
create temporary table s9_sent(n integer primary key,name text not null unique,kind text not null,command jsonb not null,result jsonb,at text);
grant all on s9_sent to authenticated;
create function pg_temp.r(p_name text) returns jsonb language sql as $$ select result from s9_sent where name=p_name $$;
create function pg_temp.receipt(n integer,p_name text,p_command jsonb,i integer default 1) returns void language plpgsql as $$
begin
 perform pg_temp.as_actor(i);
 insert into s9_sent values(n,p_name,p_command->>'kind',p_command,public.pilot_commit_receipt(pg_temp.biz(1),pg_temp.venue(1),pg_temp.k(n),p_command));
end $$;
create function pg_temp.receive(p_ref text,p_count text,p_cost jsonb default null) returns jsonb language sql as $$
 select jsonb_build_object('version',1,'kind','receive','source_ref',p_ref,'approval_id',pg_temp.uid('f1537400',1),
 'package_id',pg_temp.uid('f1537300',1),'package_count',p_count,'cost',p_cost) $$;
-- A delivery prepared as a private cost draft (0164), without a price unless one is given: draft d keeps key n and the account it was made with.
create function pg_temp.prepared(d integer,n integer,p_ref text,p_amount text default '',p_cost jsonb default 'null') returns jsonb language plpgsql as $$
declare v_sent jsonb;
begin
 perform pg_temp.as_actor(1);
 v_sent:=jsonb_build_object('operationKey',pg_temp.k(n),'approvalId',pg_temp.uid('f1537400',1),'packageId',pg_temp.uid('f1537300',1),'packageCount',1,
  'packageVolumeMl',375,'sourceRef',p_ref,'expectedActorUserId',pg_temp.uid('f1531000',1),'cost',p_cost);
 perform public.pilot_write_receiving_cost_draft(pg_temp.biz(1),pg_temp.venue(1),pg_temp.uid('f1909000',d),0,'save',jsonb_build_object('version',2,
  'scope',jsonb_build_object('actorUserId',pg_temp.uid('f1531000',1),'businessId',pg_temp.biz(1),'venueId',pg_temp.venue(1)),
  'query','synthetic','packageCount','1','sourceRef',p_ref,'costAmount',p_amount,'costCurrency','EUR','costConfirmed',true,'attempt',jsonb_build_object('operationKey',pg_temp.k(n),
  'candidate',jsonb_build_object('approvalId',pg_temp.uid('f1537400',1),'packageId',pg_temp.uid('f1537300',1),'producerName','Synthetic producer','wineName','Synthetic wine',
  'vintageKind','unknown','vintageYear',null,'packageKind','bottle','volumeMl',375,'countryCode',null,'canonicalIdentity','synthetic 375 ml'))));
 perform public.pilot_write_receiving_cost_draft(pg_temp.biz(1),pg_temp.venue(1),pg_temp.uid('f1909000',d),1,'prepare',v_sent);
 return v_sent;
end $$;
create function pg_temp.digest() returns text language sql security definer as $$ select digest from public.agent_proposals where id=pg_temp.uid('f1909100',1) $$;
create function pg_temp.assistant_undo() returns jsonb language sql as $$
 select public.pilot_agent_undo(pg_temp.biz(1),pg_temp.venue(1),pg_temp.uid('f1909100',1),pg_temp.digest(),pg_temp.k(27),'Synthetic undo') $$;
create function pg_temp.scoped(n integer) returns jsonb language sql as $$ select jsonb_build_object('version',1,'operationKey',pg_temp.k(n),
 'actorId',pg_temp.uid('f1532000',1),'tenantId',pg_temp.biz(1),'venueId',pg_temp.venue(1)) $$;
create function pg_temp.bottle(n integer,b integer,k text,extra jsonb default '{}') returns jsonb language sql as $$
 select pg_temp.scoped(n)||jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,
 'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,'kind',k)||extra
 from public.pilot_stock_bottles s where s.bottle_id=(pg_temp.r('set up')->'bottleIds'->>b)::uuid $$;
create function pg_temp.send(n integer,p_name text,p_kind text,p_write text,p_command jsonb) returns void language plpgsql as $$
declare v_result jsonb;
begin
 perform pg_temp.as_actor(1);
 execute format('select public.%I($1,$2,$3,$4)',p_write) into v_result using pg_temp.biz(1),pg_temp.venue(1),pg_temp.k(n),p_command;
 insert into s9_sent values(n,p_name,p_kind,p_command,v_result);
end $$;
create function pg_temp.undo_of(n integer,p_ml integer) returns jsonb language sql as $$ select jsonb_build_object(
 'reversalOfOperationKey',pg_temp.k(n),'restoreMl',p_ml,'confirmsSameBottlePresent',true) $$;

set local role authenticated;
select pg_temp.receipt(1,'receive',pg_temp.receive('Synthetic "quoted" \ délivery 1','6'));
select pg_temp.receipt(2,'receive with cost',pg_temp.receive('Synthetic delivery 2','2','{"cost_minor":"1250","currency":"EUR"}'));
select pg_temp.receipt(3,'reverse',jsonb_build_object('version',1,'kind','reverse','source_ref','Synthetic reversal',
 'receipt_id',pg_temp.r('receive with cost')->>'receipt_id','reason','Counted twice'));
select pg_temp.receipt(4,'receive to replace',pg_temp.receive('Synthetic delivery 3','3'));
select pg_temp.receipt(5,'replace',pg_temp.receive('Synthetic delivery 3, again','2')||jsonb_build_object('kind','replace',
 'receipt_id',pg_temp.r('receive to replace')->>'receipt_id','reason','One was missing'));
select pg_temp.send(10,'set up','physical_materialize','pilot_materialize_bottles',jsonb_build_object('version',1,'lotId',
 (select lot_id from public.stock_cellar where receipt_id=(pg_temp.r('receive')->>'receipt_id')::uuid)));
select pg_temp.send(11,'open','physical_service','pilot_commit_physical_service',pg_temp.bottle(11,0,'open','{"preservationMethod":"none"}'));
select pg_temp.send(12,'pour','physical_service','pilot_commit_physical_service',pg_temp.bottle(12,0,'pour','{"amountMl":100}'));
select pg_temp.send(13,'comp','pour_comp','pilot_commit_pour_comp',pg_temp.scoped(13)||jsonb_build_object('bottleId',pg_temp.r('pour')#>'{postState,bottleId}',
 'pourEventId',pg_temp.r('pour')->'eventId','amountMl',100,'kind','comp','reason','other','note',E'Synthetic\ttoast'));
select pg_temp.send(14,'waste','physical_service','pilot_commit_physical_service',pg_temp.bottle(14,0,'waste','{"amountMl":50,"reason":"spill"}'));
select pg_temp.send(15,'undo a waste','physical_service','pilot_commit_physical_service',pg_temp.bottle(15,0,'undo',pg_temp.undo_of(14,50)));
select pg_temp.send(16,'write-off','bottle_disposal','pilot_commit_write_off',pg_temp.bottle(16,1,'write_off','{"reason":"broken","note":null}'));
select pg_temp.send(17,'undo a write-off','bottle_disposal','pilot_commit_write_off',pg_temp.bottle(17,1,'undo',pg_temp.undo_of(16,375)||'{"restoreStatus":"sealed"}'));
select pg_temp.send(18,'start a count','count_session','pilot_begin_count',jsonb_build_object('version',1,'lotIds','[]'::jsonb,
 'bottleIds',jsonb_build_array(pg_temp.r('set up')#>'{bottleIds,0}')));
select pg_temp.send(19,'count','physical_count','pilot_commit_count',pg_temp.scoped(19)||jsonb_build_object('version',2,'kind','physical_count',
 'sessionId',pg_temp.r('start a count')->'sessionId','sealedEntries','[]'::jsonb,'entries',jsonb_build_array(jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,
 'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,
 'targetRemainingMl',s.remaining_ml-25,'note',null)))) from public.pilot_stock_bottles s where s.bottle_id=(pg_temp.r('set up')#>>'{bottleIds,0}')::uuid;
-- An exact count (0168) keeps the account it was started with.
select pg_temp.send(21,'start an exact count','count_session','pilot_begin_count',jsonb_build_object('version',2,'lotLocations','[]'::jsonb,
 'bottleIds',jsonb_build_array(pg_temp.r('set up')#>'{bottleIds,0}')));
select pg_temp.send(22,'exact count','physical_count','pilot_commit_count',pg_temp.scoped(22)||jsonb_build_object('version',2,'kind','physical_count',
 'sessionId',pg_temp.r('start an exact count')->'sessionId','sealedEntries','[]'::jsonb,'entries',jsonb_build_array(jsonb_build_object('bottleId',s.bottle_id,'lotId',s.lot_id,
 'wineId',s.wine_id,'capturedCapacityMl',s.captured_capacity_ml,'expectedVersion',s.state_version,'expectedRemainingMl',s.remaining_ml,'expectedStatus',s.status,
 'targetRemainingMl',s.remaining_ml-25,'note',null)))) from public.pilot_stock_bottles s where s.bottle_id=(pg_temp.r('set up')#>>'{bottleIds,0}')::uuid;
select pg_temp.receipt(23,'replace with cost',pg_temp.receive('Synthetic delivery 3, once more','2','{"cost_minor":"990","currency":"EUR"}')||jsonb_build_object('kind','replace',
 'receipt_id',pg_temp.r('replace')->>'receipt_id','reason','The price was missing'));
-- One private delivery through its own command (its draft ends as recorded), one through the ordinary command (its draft stays prepared).
insert into s9_sent values(24,'private delivery','receive',pg_temp.receive('Synthetic private 1','1'),
 public.pilot_commit_prepared_receiving_cost(pg_temp.biz(1),pg_temp.venue(1),pg_temp.uid('f1909000',1),2,pg_temp.prepared(1,24,'Synthetic private 1')));
-- A priced private delivery confirmed and undone through the assistant (0170). The undo is stored as an ordinary reversal, under its own key 27.
select pg_temp.prepared(3,26,'Synthetic private 3','12.50','{"costMinor":"1250","currency":"EUR","basis":"per_package"}');
select public.pilot_agent_propose(pg_temp.biz(1),pg_temp.venue(1),pg_temp.uid('f1909100',1),'receive.commit_prepared_cost',
 jsonb_build_object('draftId',pg_temp.uid('f1909000',3),'revision',2),'agent','receiving_agent');
select public.pilot_agent_confirm(pg_temp.biz(1),pg_temp.venue(1),pg_temp.uid('f1909100',1),pg_temp.digest());
select pg_temp.assistant_undo();
select pg_temp.prepared(2,25,'Synthetic private 2');
select pg_temp.receipt(25,'private delivery sent the ordinary way',pg_temp.receive('Synthetic private 2','1'));
select pg_temp.receipt(20,'receive by actor 2',pg_temp.receive('Synthetic delivery 4','1'),2);

reset role;
select is((select string_agg(state,' ' order by id) from public.pilot_receiving_cost_drafts where id in (pg_temp.uid('f1909000',1),pg_temp.uid('f1909000',2))),
 'recorded prepared','one private delivery in each state that keeps its key');
update s9_sent s set at=to_char(o.committed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from public.stock_operations o where o.operation_key=pg_temp.k(s.n);
set local role authenticated;
-- The whole answer, with the digest made here from what the caller sent: that is how a caller proves it is the same entry.
select is(pg_temp.look(case when n=20 then 2 else 1 end,n),jsonb_build_object('version',1,'status','recorded','kind',kind,
 'recordedAt',at,'payloadSha256',
 encode(sha256(convert_to(jsonb_build_array(1,pg_temp.biz(1),pg_temp.venue(1),pg_temp.uid('f1532000',case when n=20 then 2 else 1 end),command)::text,'UTF8')),'hex')),
 'recorded: '||name) from s9_sent order by n;
-- One thing changed under the same key gives another digest.
select isnt(pg_temp.look(1,12)->>'payloadSha256',encode(sha256(convert_to(jsonb_build_array(1,pg_temp.biz(1),pg_temp.venue(1),pg_temp.uid('f1532000',1),
 command||'{"amountMl":101}')::text,'UTF8')),'hex'),'a pour of another amount is not the same entry') from s9_sent where n=12;

-- Everyone and everything else: one and the same answer. Actor 1 has every right at all three venues.
select is(pg_temp.look(i,n,v,b),pg_temp.nothing(),who) from (values
 ('a key nobody used',1,99,1,1),('another person with the same right at the venue',2,1,1,1),('the first person asks about the second',1,20,1,1),
 ('the same key at the business''s other venue',1,1,2,1),('the same key at another business',1,1,3,2),('a venue named under the wrong business',1,1,1,2),
 ('another person who only views',4,1,1,1),('a person with no grant',5,1,1,1),('a signed-in person with no record here',0,1,1,1)) t(who,i,n,v,b);
select is(pg_temp.look(1,1)->>'status','recorded','and the owner is still told');
select throws_ok(format('select public.pilot_read_operation(%s,%s,%s)',b,v,k),'22023','OPERATION_LOOKUP_INPUT_INVALID','refuses a missing '||what)
 from (values ('business','null',quote_literal(pg_temp.venue(1)),quote_literal(pg_temp.k(1))),('venue',quote_literal(pg_temp.biz(1)),'null',quote_literal(pg_temp.k(1))),
 ('key',quote_literal(pg_temp.biz(1)),quote_literal(pg_temp.venue(1)),'null')) t(what,b,v,k);
select throws_ok(format('select public.pilot_read_operation(%L,%L,%L)',pg_temp.biz(1),pg_temp.venue(1),'not-a-key'),'22P02',null,'a malformed key is an error, not an answer');
reset role;
set local role anon;
select throws_ok(format('select public.pilot_read_operation(%L,%L,%L)',pg_temp.biz(1),pg_temp.venue(1),pg_temp.k(1)),'42501',null,'anon is refused');
reset role;

-- Every kind the table allows, as bare rows of actor 1: the venue kinds are answered. Only a delivery's cost asks for the cost rights. A new kind fails here until it is given its right.
create temporary table s9_kinds as select row_number() over (order by m.kind)::integer+100 as n,m.kind
 from pg_constraint c,lateral (select (regexp_matches(pg_get_constraintdef(c.oid),'''([a-z_0-9]+)''','g'))[1] as kind) m where c.conname='stock_operations_kind_check';
grant select on s9_kinds to authenticated;
insert into public.stock_operations select gen_random_uuid(),pg_temp.biz(1),pg_temp.venue(1),pg_temp.k(n),pg_temp.uid('f1532000',1),pg_temp.uid('f1536000',1),
 'venue',kind,1,
 case when kind in ('receive','replace') then '[1]'::jsonb else '[1,null,null,null,{"cost":{}}]' end,sha256('x'),'{}',now() from s9_kinds;
-- What actor 1 is told after a change, signed in with account i. The change is undone.
create temporary table s9_asked as select kind,n from s9_kinds union all select * from (values ('receive+cost',2),('replace+cost',23),('receive+private',24),
 ('receive+prepared',25),('count_session+exact',21),('physical_count+exact',22)) x(kind,n);
grant select on s9_asked to authenticated;
create function pg_temp.told(change text,i integer default 1) returns text language plpgsql as $$
declare v_result text;
begin
 execute change;
 perform set_config('role','authenticated',true);
 select string_agg(kind,' ' order by kind) into v_result from s9_asked where pg_temp.look(i,n)->>'status'='recorded';
 raise exception using errcode='P0001',message='S9_UNWIND',detail=coalesce(v_result,'none');
exception when sqlstate 'P0001' then
 get stacked diagnostics v_result = pg_exception_detail;
 if sqlerrm <> 'S9_UNWIND' then raise; end if;
 return v_result;
end $$;
create temporary table s9_all as select pg_temp.told('select 1') as kinds;
select is(kinds,'bottle_disposal count_session count_session+exact physical_count physical_count+exact physical_materialize physical_service pos_import pos_import_v2 pos_link pos_mapping '
 ||'pos_observe pour_comp receive receive+cost receive+prepared receive+private replace replace+cost reverse venue_place_create venue_sealed_move','every kind written at a venue') from s9_all;
select is((select string_agg(kind,' ' order by kind) from s9_kinds where kind<>all(string_to_array((select kinds from s9_all),' '))),
 'collection_identity collection_location collection_move collection_photo collection_take_out collection_year count_carry count_set_aside personal_receive physical_materialize_batch venue_sealed_batch_move',
 'not answered: the private collection''s kinds, which have no venue, the two batch kinds 0184 closed, and the two a correction writes under keys nobody sends (0197)');

-- Rights taken away after the entry was recorded. Each change is undone before the next.
create function pg_temp.lost(change text) returns text language sql as $$ select coalesce(string_agg(k,' ' order by k),'none') from s9_all,unnest(string_to_array(kinds,' ')) k
 where k<>all(string_to_array(pg_temp.told(change),' ')) $$;
select is(pg_temp.lost(format('update public.scope_grants set %s where id=%L',change,pg_temp.uid('f1536000',1))),gone,'withdrawn: '||change) from (values
 ('can_receive=false','receive receive+cost receive+prepared receive+private replace replace+cost'),('can_correct=false','replace replace+cost reverse'),
 ('enter_cost=false','receive+cost receive+prepared receive+private replace+cost'),('view_cost=false','receive+cost receive+prepared receive+private replace+cost'),
 ('can_service=false','bottle_disposal physical_materialize physical_service pour_comp'),('can_count=false','count_session count_session+exact physical_count physical_count+exact'),
 ('can_reconcile_pos=false','pos_import pos_import_v2 pos_link pos_mapping pos_observe'),('can_manage_places=false','venue_place_create'),
 ('can_place_sealed=false','venue_sealed_move')) t(change,gone);
select is(pg_temp.told(change),'none','withdrawn: '||what) from (values
 ('the grant',format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=%L where id=%L',pg_temp.uid('f1532000',1),pg_temp.uid('f1536000',1))),
 ('the catalog right',format('update public.scope_grants set can_view_catalog=false where id=%L',pg_temp.uid('f1536000',1))),
 ('the person',format('update public.actors set disabled_at=now() where id=%L',pg_temp.uid('f1532000',1))),
 ('the venue',format('update public.venues set archived_at=now() where id=%L',pg_temp.venue(1))),
 ('the business',format('update public.tenants set archived_at=now() where id=%L',pg_temp.biz(1)))) t(what,change);
-- A second grant over the whole business that views the catalog and has `wide`. Rights are never added up over grants, and a revoked one gives none.
create function pg_temp.second_grant(change text,wide text default 'can_correct=true') returns text language sql as $$ select format('insert into public.scope_grants(id,actor_id,
 tenant_id,tenant_kind,scope_kind,role_label,can_view_catalog,granted_by_actor_id) values(%1$L,%2$L,%3$L,''business'',''business_all'',''staff'',true,%2$L);
 update public.scope_grants set %4$s where id=%1$L; update public.scope_grants set %5$s where id=%6$L',
 pg_temp.uid('f1906000',9),pg_temp.uid('f1532000',1),pg_temp.biz(1),wide,change,pg_temp.uid('f1536000',1)) $$;
select is(pg_temp.told(pg_temp.second_grant(format('revoked_at=now(),revoked_by_actor_id=%L',pg_temp.uid('f1532000',1)))),'reverse','only what the grant that is left allows');
select is(pg_temp.lost(pg_temp.second_grant('can_correct=false')),'replace replace+cost','a replacement needs both rights in one grant');
select is(pg_temp.lost(pg_temp.second_grant('enter_cost=false,view_cost=false','enter_cost=true,view_cost=true')),'receive+cost receive+prepared receive+private replace+cost',
 'a priced or private delivery needs the cost rights in the grant that receives');
select is(pg_temp.told(pg_temp.second_grant('can_view_catalog=false')),'reverse','the catalog right counts only in the grant that has the entry''s own right: not for places, moves or a priced delivery');
select is(pg_temp.lost(format('update public.scope_grants set can_receive=false where id=%L; insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,
 role_label,can_view_catalog,view_cost,can_receive,can_correct,enter_cost,granted_by_actor_id) values(%L,%L,%L,''business'',''business_all'',''staff'',true,true,true,true,true,%3$L)',
 pg_temp.uid('f1536000',1),pg_temp.uid('f1906000',9),pg_temp.uid('f1532000',1),pg_temp.biz(2))),'receive receive+cost receive+prepared receive+private replace replace+cost','rights over the whole of another business do not count here');
-- The person's record moves to another account. 0164 and 0168 refuse the new account a replay, so the lookup doesn't answer it either; the rest is still theirs.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 values(pg_temp.uid('f1531000',9),'authenticated','authenticated','stock-9@example.test','{}','{}',now(),now());
select is((select string_agg(k,' ' order by k) from s9_all,unnest(string_to_array(kinds,' ')) k where k<>all(string_to_array(pg_temp.told(
 format('update public.actors set auth_user_id=%L where id=%L',pg_temp.uid('f1531000',9),pg_temp.uid('f1532000',1)),9),' '))),
 'count_session+exact physical_count+exact receive+prepared receive+private','another account of the same person: not the private deliveries, the exact session or its count');
-- The assistant's undo of that delivery. Its own replay asks for the cost rights and the account; the ordinary reversal, sent with the same key and
-- the stored command, replays without them, and with another reason it says the key is used. So the lookup tells nothing that command doesn't, and
-- neither holds the price.
create temporary table s9_undo as select canonical_payload->4 as command,result,encode(payload_sha256,'hex') as sha from public.stock_operations where operation_key=pg_temp.k(27);
grant select on s9_undo to authenticated;
create function pg_temp.undo_asked(change text,i integer) returns jsonb language plpgsql as $$
declare v_said jsonb; v_detail text; v_count bigint;
begin
 select count(*) into v_count from public.stock_operations;
 execute change;
 perform set_config('role','authenticated',true); perform pg_temp.as_actor(i);
 begin v_said:=jsonb_build_object('assistant',pg_temp.assistant_undo()); exception when others then v_said:=jsonb_build_object('assistant',sqlstate||' '||sqlerrm); end;
 begin v_said:=v_said||jsonb_build_object('replay',(select public.pilot_commit_receipt(pg_temp.biz(1),pg_temp.venue(1),pg_temp.k(27),command) from s9_undo));
 exception when others then v_said:=v_said||jsonb_build_object('replay',sqlstate||' '||sqlerrm); end;
 begin v_said:=v_said||jsonb_build_object('changed',(select public.pilot_commit_receipt(pg_temp.biz(1),pg_temp.venue(1),pg_temp.k(27),command||'{"reason":"Another"}') from s9_undo));
 exception when others then v_said:=v_said||jsonb_build_object('changed',sqlstate||' '||sqlerrm); end;
 v_said:=v_said||jsonb_build_object('lookup',pg_temp.look(i,27),'delivery',pg_temp.look(i,26));
 perform set_config('role','postgres',true);
 v_said:=v_said||jsonb_build_object('written',(select count(*) from public.stock_operations)-v_count);
 raise exception using errcode='P0001',message='S9_UNWIND',detail=v_said::text;
exception when sqlstate 'P0001' then
 get stacked diagnostics v_detail = pg_exception_detail;
 if sqlerrm <> 'S9_UNWIND' then raise; end if;
 return v_detail::jsonb;
end $$;
create temporary table s9_undo_said as select what,pg_temp.undo_asked(change,i) as said from (values
 ('nothing changed','select 1',1),
 ('cost rights lost',format('update public.scope_grants set enter_cost=false,view_cost=false where id=%L',pg_temp.uid('f1536000',1)),1),
 ('another account',format('update public.actors set auth_user_id=%L where id=%L',pg_temp.uid('f1531000',9),pg_temp.uid('f1532000',1)),9)) c(what,change,i);
select is(said-'assistant',jsonb_build_object('replay',u.result,'changed','23505 STOCK_OPERATION_CONFLICT','written',0,
 'lookup',jsonb_build_object('version',1,'status','recorded','kind','reverse','recordedAt',u.result->>'committed_at','payloadSha256',u.sha),
 'delivery',case what when 'nothing changed' then s.said->'delivery' else pg_temp.nothing() end),
 'undo of a private delivery, '||what||': the ordinary reversal replays and the lookup says recorded') from s9_undo_said s,s9_undo u;
select is(string_agg(what||': '||case jsonb_typeof(said->'assistant') when 'object' then 'replayed' else said->>'assistant' end,', ' order by what),
 'another account: 42501 STOCK_PERMISSION_DENIED, cost rights lost: 42501 STOCK_PERMISSION_DENIED, nothing changed: replayed','the assistant''s own replay is the stricter one') from s9_undo_said;
select ok(bool_and((said->'replay')::text||(said->'lookup')::text !~* 'cost|price|currency|eur') and (select command::text !~* 'cost|price|currency|eur' from s9_undo),
 'neither the replay, the lookup nor the command behind the digest holds a price') from s9_undo_said;
-- A private delivery keeps its key at its own venue only: the same key at A2 is an ordinary entry there, told without the cost rights.
insert into public.stock_operations select gen_random_uuid(),pg_temp.biz(1),pg_temp.venue(2),pg_temp.k(24),pg_temp.uid('f1532000',1),pg_temp.uid('f1906000',2),
 'venue','receive',1,'[1]',sha256('x'),'{}',now();
update public.scope_grants set enter_cost=false,view_cost=false where id=pg_temp.uid('f1906000',2);
set local role authenticated;
select is(pg_temp.look(1,24,2)->>'status','recorded','a key reserved at A1 does not hide an entry with that key at A2');
reset role;
select is(pg_temp.told('select 1'),kinds,'and with everything back, all of them again') from s9_all;
select * from finish();
