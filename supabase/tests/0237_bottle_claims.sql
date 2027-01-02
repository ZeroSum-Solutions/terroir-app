-- 0237: what an owner says of the past of a bottle. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps
-- this file in BEGIN ... ROLLBACK. Its commands and its orders are also tried with the rules of the port, by src/test/contracts/pilot-claim-matrix.test.ts.
-- The people and bottles are those of the suite of 0212: 1 has a cellar and joined, 2 has a cellar too and never joined, 3 has neither.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql

create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f2372000',i) $$;
create function pg_temp.actor(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1532000',i) $$;
create function pg_temp.cellar(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1544000',i) $$;
create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid('f1531000',i),'role','authenticated')::text,true) $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create temporary table s_id(what text primary key,id uuid);
create function pg_temp.id(p_what text) returns uuid language sql as $$ select s.id from s_id s where s.what=p_what $$;

insert into public.tenants(id,kind,name) values(pg_temp.cellar(2),'personal','Synthetic second cellar');
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.cellar(2),pg_temp.actor(2));
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_manage_collection,granted_by_actor_id)
 values(pg_temp.uid('f1546000',2),pg_temp.actor(2),pg_temp.cellar(2),'personal','personal','owner',true,pg_temp.actor(2));
insert into member_internal.accounts(account_id) values(pg_temp.uid('f1531000',1));
select pg_temp.as_actor(1);
select isnt(public.join_terroir(pg_temp.key(1),'rae_0237','Rae',true,'age-1','US',true,'membership-test-1'),null,'1 joined');

-- A wine, a place and twelve bottles for 1, and a bottle for 2.
create function pg_temp.stock(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_actor(who);return public.pilot_commit_collection(pg_temp.cellar(who),null,pg_temp.key(k),'{"version":1}'::jsonb||c);end $$;
create function pg_temp.wine(who integer,k integer) returns uuid language sql as $$ select (pg_temp.stock(who,k,jsonb_build_object('kind','identity','producerName','Made up','wineName','Hill','vintageKind','year','vintageYear',2020,
 'volumeMl',750,'sourceRef','Made up','rights','owner-created','consent',true,'consentVersion','collection-v1'))->>'packageId')::uuid $$;
create function pg_temp.place(who integer,k integer,n text) returns uuid language sql as $$ select (pg_temp.stock(who,k,jsonb_build_object('kind','location','name',n,'parentLocationId',null,'locationKind','personal_cellar'))->>'locationId')::uuid $$;
create function pg_temp.add(who integer,k integer,package uuid,place uuid,n integer) returns jsonb language sql as $$ select pg_temp.stock(who,k,jsonb_build_object('kind','add','packageId',package,'packageCount',n,'locationId',place,
 'sourceRef','Made up','consent',true,'consentVersion','collection-v1'))->'bottleIds' $$;
insert into s_id values('wine',pg_temp.wine(1,2)),('their wine',pg_temp.wine(2,3)),('cellar',pg_temp.place(1,4,'Cellar')),('their place',pg_temp.place(2,6,'Cellar'));
insert into s_id select 'b'||n,(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(1,7,pg_temp.id('wine'),pg_temp.id('cellar'),12)) with ordinality l(b,n);
insert into s_id select 'theirs',(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(2,8,pg_temp.id('their wine'),pg_temp.id('their place'),1)) l(b);
update public.scope_grants set can_service=true where tenant_id=pg_temp.cellar(1);

-- Commands. A claim in short: its kind, its date or -, and its words.
create function pg_temp.claim(t text) returns jsonb language sql as $$ select jsonb_build_object('kind',split_part(t,' ',1),'when',nullif(split_part(t,' ',2),'-'),'source','memory','confidence','likely','words',nullif(substr(t,char_length(split_part(t,' ',1)||split_part(t,' ',2))+3),'')) $$;
create function pg_temp.tell(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_actor(who);return public.record_bottle_claim(pg_temp.key(k),c);end $$;
create function pg_temp.adds(bottle text,t text) returns jsonb language sql as $$ select jsonb_build_object('kind','add_claim','bottleId',pg_temp.id(bottle),'claim',pg_temp.claim(t)) $$;
create function pg_temp.corrects(bottle text,entry uuid,t text) returns jsonb language sql as $$ select jsonb_build_object('kind','correct_claim','bottleId',pg_temp.id(bottle),'entryId',entry,'claim',pg_temp.claim(t)) $$;
create function pg_temp.back(bottle text,entry uuid) returns jsonb language sql as $$ select jsonb_build_object('kind','take_back_claim','bottleId',pg_temp.id(bottle),'entryId',entry) $$;
create function pg_temp.try(who integer,k integer,c jsonb) returns text language sql as $$ select pg_temp.said(format('select pg_temp.tell(%s,%L,%L)',who,k,c)) $$;
create function pg_temp.read(who integer,what text,after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_actor(who);return public.read_personal_bottle_history(pg_temp.id(what),after);end $$;
-- The lines of an answer: a claim by its words, with what it said before and whether it was taken back, and the others by their kind.
create function pg_temp.lines(j jsonb) returns text language sql as $$ select string_agg(case x->>'kind' when 'claim' then concat_ws(' ',x#>>'{said,words}',(select 'was '||string_agg(e#>>'{said,words}',' ' order by m) from jsonb_array_elements(x->'earlier') with ordinality y(e,m)),
  case when x->>'takenBackAt' is not null then 'taken back' end) else x->>'kind' end,', ' order by n) from jsonb_array_elements(j->'rows') with ordinality l(x,n) $$;
create function pg_temp.entry(bottle text,w text) returns uuid language sql as $$ select c.entry_id from public.bottle_claims c where c.bottle_id=pg_temp.id(bottle) and c.words=w $$;

-- Rights.
select is((select string_agg(r,' ') from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.record_bottle_claim(uuid,jsonb)','execute')),'authenticated','only signed-in people');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and nobody the inner ones');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege(r,'public.bottle_claims',p)),0,'nobody the table');
select is((select relrowsecurity::text||' '||(select count(*) from pg_policy where polrelid='public.bottle_claims'::regclass) from pg_class where oid='public.bottle_claims'::regclass),'true 0','which has row level security and no policy');
select is((select string_agg(p.proname||' '||p.provolatile::text||' '||p.prosecdef||' '||array_to_string(p.proconfig,','),'; ' order by p.proname) from pg_proc p where p.proname in ('record_bottle_claim','bottle_lines','read_personal_bottle_history')),
 'bottle_lines s true search_path=""; read_personal_bottle_history s true search_path=""; record_bottle_claim v true search_path=""','with an empty search path, as their owner');

-- Commands of the port: which fit.
create temporary table s_shape(command text,fits boolean);
insert into s_shape values
-- shapes
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"bought","when":"2019","source":"memory","confidence":"sure","words":null}}',true),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":"From a friend\nat home"}}',true),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"inherited","when":"1800","source":"bottle","confidence":"unsure","words":null}}',true),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"stored","when":"2019-12","source":"seller","confidence":"sure","words":null}}',true),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"inspected","when":"2020-02-29","source":"someone","confidence":"sure","words":null}}',true),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"other","when":"2000-02-29","source":"unknown","confidence":"sure","words":"x"}}',true),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"other","when":"2019-12-31","source":"unknown","confidence":"sure","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"1799","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2200","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":2019,"source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019-00","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019-13","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019-1","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019-02-29","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"1900-02-29","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019-04-31","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019-04-00","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019-04-30 ","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019-04-30T00:00","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":"2019\n","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"sold","when":null,"source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":null,"when":null,"source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"hearsay","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":null,"confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":"certain","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":null,"words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":""}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":7}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":"a\tb"}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely"}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":null,"price":12}}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":null}',false),
 ('{"kind":"add_claim","bottleId":"B","claim":["gift"]}',false),
 ('{"kind":"add_claim","bottleId":"B"}',false),
 ('{"kind":"add_claim","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"b","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"add_claim","bottleId":"B","entryId":"E","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"correct_claim","bottleId":"B","entryId":"E","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":null}}',true),
 ('{"kind":"correct_claim","bottleId":"B","entryId":"E","claim":{"kind":"gift","when":"2019-02-30","source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"correct_claim","bottleId":"B","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"correct_claim","bottleId":"B","entryId":null,"claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":null}}',false),
 ('{"kind":"correct_claim","bottleId":"B","entryId":"E"}',false),
 ('{"kind":"correct_claim","bottleId":"B","entryId":"E","claim":{"kind":"gift","when":null,"source":"paper","confidence":"likely","words":null},"x":1}',false),
 ('{"kind":"take_back_claim","bottleId":"B","entryId":"E"}',true),
 ('{"kind":"take_back_claim","bottleId":"B","entryId":"e"}',false),
 ('{"kind":"take_back_claim","bottleId":"B"}',false),
 ('{"kind":"take_back_claim","bottleId":null,"entryId":"E"}',false),
 ('{"kind":"take_back_claim","bottleId":"B","entryId":"E","claim":null}',false),
 ('{"kind":"forget_claim","bottleId":"B","entryId":"E"}',false),
 ('{"bottleId":"B","entryId":"E"}',false),
 ('[]',false),
 ('null',false);
-- end of shapes
create function pg_temp.fits(c jsonb) returns boolean language sql as $$ select member_internal.claim_command_ok(c) $$;
select is(pg_temp.fits(replace(replace(s.command,'"B"','"'||pg_temp.id('b1')||'"'),'"E"','"'||pg_temp.id('b2')||'"')::jsonb),s.fits,s.command) from s_shape s;
select is(pg_temp.fits(null),false,'no command');
-- The port trims words before it sends them, so here a space at either end is wrong. 500 characters fit.
select is(pg_temp.fits(jsonb_set(pg_temp.adds('b1','gift - x'),'{claim,words}',to_jsonb(w))),f,'words: '||coalesce(n,left(w,20))) from (values(' x',null,false),('x ',null,false),(E'x\n',null,false),(chr(65279)||'x','a mark in front',false),('x'||chr(160),'a hard space behind',false),
 ('   ','blank',false),(repeat('x',500),'500',true),(repeat('x',501),'501',false),(E'a\n\nb','two lines',true),('a'||chr(127),'a control character',false),('a'||chr(133)||'b','another one',false),(repeat('é',500),'500 with accents',true)) v(w,n,f);

-- The first thing that somebody says, whole.
create temporary table s_stock as select (select count(*) from public.stock_operations) ops,(select count(*) from public.physical_stock_events) events,(select count(*) from public.slot_events) slots;
create temporary table s_first as select pg_temp.tell(1,10,pg_temp.adds('b1','bought 2019-05 In a small shop')) j;
select is((select j-'entryId' from s_first),jsonb_build_object('version',1,'operationKey',pg_temp.key(10),'replayed',false,'command',pg_temp.adds('b1','bought 2019-05 In a small shop'),'state',null),'the receipt');
select is((select count(*)::integer||' '||min(c.entry_id::text) from public.bottle_claims c),(select '1 '||(j->>'entryId') from s_first),'names the one row');
select is(pg_temp.read(1,'b1')#>'{rows,0}',(select jsonb_build_object('kind','claim','entryId',j->'entryId','at',(select member_internal.moment(c.recorded_at) from public.bottle_claims c),'said',pg_temp.claim('bought 2019-05 In a small shop'),'takenBackAt',null,'earlier','[]'::jsonb) from s_first),'the line in the history');
select is(pg_temp.lines(pg_temp.read(1,'b1')),'In a small shop, added','before the bottle came here');
select is((select c.recorded_at between now() and clock_timestamp() from public.bottle_claims c),true,'at the time of the server');
select is(pg_temp.lines(pg_temp.read(1,'b2')),'added','and nothing on the bottle beside it');

-- Corrected and taken back.
create temporary table s_second as select pg_temp.tell(1,11,pg_temp.corrects('b1',(select (j->>'entryId')::uuid from s_first),'gift 2018 From a friend')) j;
select is((select j#>>'{command,kind}'||' '||(j->>'replayed')||' '||(j->>'state' is null) from s_second),'correct_claim false true','a correction');
select is(pg_temp.read(1,'b1')#>'{rows,0}',(select jsonb_build_object('kind','claim','entryId',s.j->'entryId','at',(select member_internal.moment(c.recorded_at) from public.bottle_claims c where c.words='From a friend'),'said',pg_temp.claim('gift 2018 From a friend'),'takenBackAt',null,
 'earlier',jsonb_build_array(jsonb_build_object('entryId',f.j->'entryId','at',(select member_internal.moment(c.recorded_at) from public.bottle_claims c where c.words='In a small shop'),'said',pg_temp.claim('bought 2019-05 In a small shop')))) from s_first f,s_second s),'is one line with what it said before');
select is(pg_temp.try(1,12,pg_temp.corrects('b1',(select (j->>'entryId')::uuid from s_first),'gift - Late')),'PT409 BOTTLES_CLAIM_CHANGED','the older row can''t be corrected again');
select is(pg_temp.try(1,12,pg_temp.back('b1',(select (j->>'entryId')::uuid from s_first))),'PT409 BOTTLES_CLAIM_CHANGED','or taken back');
select is(pg_temp.try(1,12,pg_temp.back('b2',(select (j->>'entryId')::uuid from s_second))),'PT409 BOTTLES_CLAIM_CHANGED','nor is it one of another bottle');
select is(pg_temp.try(1,12,pg_temp.corrects('b1',(pg_temp.read(1,'b1')#>>'{rows,1,entryId}')::uuid,'gift - Late')),'PT409 BOTTLES_CLAIM_CHANGED','and the receipt is no claim');
select is(pg_temp.try(1,12,pg_temp.back('b1',pg_temp.key(999))),'PT409 BOTTLES_CLAIM_CHANGED','nor is an id of nothing');
select is(pg_temp.tell(1,13,pg_temp.corrects('b1',pg_temp.entry('b1','From a friend'),'gift 2018 Third'))->>'replayed','false','corrected once more');
select is(pg_temp.lines(pg_temp.read(1,'b1')),'Third was In a small shop From a friend, added','the oldest first');
create temporary table s_back as select pg_temp.tell(1,14,pg_temp.back('b1',pg_temp.entry('b1','Third'))) j;
select is((select j-'entryId' from s_back),jsonb_build_object('version',1,'operationKey',pg_temp.key(14),'replayed',false,'command',pg_temp.back('b1',pg_temp.entry('b1','Third')),'state',null),'taken back');
select is(pg_temp.lines(pg_temp.read(1,'b1')),'Third was In a small shop From a friend taken back, added','it keeps its words');
select is(pg_temp.read(1,'b1')#>>'{rows,0,takenBackAt}',(select member_internal.moment(c.recorded_at) from public.bottle_claims c,s_back where c.entry_id=(j->>'entryId')::uuid),'and says when');
select is(pg_temp.read(1,'b1')#>>'{rows,0,entryId}',pg_temp.entry('b1','Third')::text,'its id is that of its last words');
select is(pg_temp.try(1,15,c),'PT409 BOTTLES_CLAIM_CHANGED','and it stays so') from unnest(array[pg_temp.corrects('b1',pg_temp.entry('b1','Third'),'gift - Again'),pg_temp.back('b1',pg_temp.entry('b1','Third')),pg_temp.back('b1',(select (j->>'entryId')::uuid from s_back)),pg_temp.corrects('b1',(select (j->>'entryId')::uuid from s_back),'gift - Again')]) c;
select is((select count(*)::integer from public.bottle_claims),4,'four commands are four rows');

-- Keys.
select is(pg_temp.tell(1,10,pg_temp.adds('b1','bought 2019-05 In a small shop')),(select j||'{"replayed":true}' from s_first),'the same again gives the first answer, whatever came after');
select is(pg_temp.tell(1,11,(select j->'command' from s_second)),(select j||'{"replayed":true}' from s_second),'a correction too');
select is(pg_temp.tell(1,14,(select j->'command' from s_back)),(select j||'{"replayed":true}' from s_back),'and a taking back');
select is(pg_temp.try(1,10,c),'23505 BOTTLES_KEY_CONFLICT','another command under that key: '||left(c::text,300)) from unnest(array[pg_temp.adds('b1','bought 2019-05 In a small shoP'),pg_temp.adds('b1','bought 2019-05'),pg_temp.adds('b1','bought - In a small shop'),pg_temp.adds('b1','gift 2019-05 In a small shop'),
 pg_temp.adds('b2','bought 2019-05 In a small shop'),pg_temp.adds('theirs','bought 2019-05 In a small shop'),jsonb_set(pg_temp.adds('b1','bought 2019-05 In a small shop'),'{claim,source}','"paper"'),jsonb_set(pg_temp.adds('b1','bought 2019-05 In a small shop'),'{claim,confidence}','"sure"'),
 pg_temp.corrects('b1',pg_temp.key(5),'bought 2019-05 In a small shop'),pg_temp.back('b1',pg_temp.key(5))]) c;
select is(pg_temp.try(1,11,pg_temp.corrects('b1',pg_temp.entry('b1','Third'),'gift 2018 From a friend')),'23505 BOTTLES_KEY_CONFLICT','also when only the entry is another');
select is(pg_temp.try(1,7,pg_temp.adds('b2','gift - Shared')),'ok','a key of the ledger is another key');
select is(pg_temp.try(2,10,pg_temp.adds('theirs','gift - Shared')),'ok','and so is that of another person, who never joined');
select is(pg_temp.try(1,12,pg_temp.adds('b2','gift 2018 Used')),'ok','a refusal uses up no key');
select is(pg_temp.try(1,12,pg_temp.adds('b1','gift 2018 Used')),'23505 BOTTLES_KEY_CONFLICT','and an answer does');
select is(pg_temp.try(1,null,pg_temp.adds('b2','gift - None')),'22023 BOTTLES_REQUEST_INVALID','there has to be one');
select is(pg_temp.try(1,10,'{"kind":"add_claim"}'),'22023 BOTTLES_REQUEST_INVALID','the request is looked at before the key');

-- Whose bottle.
select is(pg_temp.try(who,20,c),want,format('%s: %s',who,c)) from (values(2,pg_temp.adds('b1','gift - X'),'42501 BOTTLES_NOT_FOUND'),(3,pg_temp.adds('b1','gift - X'),'42501 BOTTLES_NOT_FOUND'),(1,pg_temp.adds('theirs','gift - X'),'42501 BOTTLES_NOT_FOUND'),
 (2,pg_temp.back('b2',pg_temp.entry('b2','Used')),'42501 BOTTLES_NOT_FOUND'),(2,pg_temp.back('theirs',pg_temp.entry('b2','Used')),'PT409 BOTTLES_CLAIM_CHANGED'),
 (1,jsonb_set(pg_temp.adds('b1','gift - X'),'{bottleId}',to_jsonb(pg_temp.key(999))),'42501 BOTTLES_NOT_FOUND')) v(who,c,want);
create function pg_temp.undone(q text,run text) returns text language plpgsql as $$ declare t text;begin
 begin set local session_replication_role=replica;execute q;set local session_replication_role=origin;t:=pg_temp.said(run);raise exception 'undone';exception when raise_exception then return t;end;end $$;
select is(pg_temp.undone(q,format('select pg_temp.tell(1,20,%L)',pg_temp.adds('b1','gift 2199 X'))),'42501 '||want,left(q,80)) from (values(format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=%L',pg_temp.cellar(1)),'BOTTLES_NOT_FOUND'),
 (format('update public.scope_grants set can_manage_collection=false where tenant_id=%L',pg_temp.cellar(1)),'BOTTLES_NOT_FOUND'),(format('update public.tenants set archived_at=now() where id=%L',pg_temp.cellar(1)),'BOTTLES_NOT_FOUND'),
 (format('update public.physical_bottles set venue_id=%L where id=%L',pg_temp.key(998),pg_temp.id('b1')),'BOTTLES_NOT_FOUND'),(format('update public.actors set disabled_at=now() where id=%L',pg_temp.actor(1)),'SETUP_ACTOR_DISABLED')) v(q,want);
select is(pg_temp.undone(format('update public.actors set disabled_at=now() where id=%L',pg_temp.actor(1)),'select pg_temp.tell(1,10,''{}'')'),'42501 SETUP_ACTOR_DISABLED','turned off comes before what is wrong with the request');
select is(pg_temp.undone(format('update public.tenants set archived_at=now() where id=%L',pg_temp.cellar(1)),format('select pg_temp.tell(1,10,%L)',pg_temp.adds('b1','bought 2019-05 In a small shop'))),'ok','a retry finds its key also when the bottle can''t be opened any more');
insert into auth.users(id,email) values(pg_temp.uid('f1531000',9),'nobody-0237@example.invalid');
select is(pg_temp.try(9,20,pg_temp.adds('b1','gift - X')),'42501 BOTTLES_NOT_FOUND','an account that never had anything here');
select is((select count(*)::integer from public.actors where auth_user_id=pg_temp.uid('f1531000',9)),0,'gets no actor by asking');
select set_config('request.jwt.claims','{}',true);
select is(pg_temp.said(format('select public.record_bottle_claim(%L,%L)',pg_temp.key(20),pg_temp.adds('b1','gift - X'))),'42501 SETUP_AUTH_REQUIRED','signed out');

-- Dates. The day has begun somewhere once it is that day 14 hours ahead of UTC.
create function pg_temp.ahead(days integer,form text) returns text language sql volatile as $$ select to_char((clock_timestamp() at time zone 'UTC')+interval '14 hours'+days*interval '1 day',form) $$;
select is(pg_temp.try(1,30,pg_temp.adds('b3','gift '||pg_temp.ahead(d,f)||' X')),want,f||' '||d) from (values(1,'YYYY-MM-DD','22023 BOTTLES_DATE_AHEAD'),(32,'YYYY-MM','22023 BOTTLES_DATE_AHEAD'),(366,'YYYY','22023 BOTTLES_DATE_AHEAD')) v(d,f,want);
select is(pg_temp.try(1,31+n::integer,pg_temp.adds('b3','gift '||pg_temp.ahead(0,f)||' '||f)),'ok',f||' of today') from unnest(array['YYYY-MM-DD','YYYY-MM','YYYY']) with ordinality v(f,n);
select is(pg_temp.try(1,35,pg_temp.corrects('b3',pg_temp.entry('b3','YYYY'),'gift 2199 X')),'22023 BOTTLES_DATE_AHEAD','in a correction too');
select is(pg_temp.try(1,35,pg_temp.corrects('b3',pg_temp.key(999),'gift 2199 X')),'PT409 BOTTLES_CLAIM_CHANGED','which first asks for the entry');
select is(pg_temp.lines(pg_temp.read(1,'b3')) in ('YYYY, YYYY-MM, added, YYYY-MM-DD','YYYY, YYYY-MM, YYYY-MM-DD, added'),true,'none stands later than the moment it was said');

-- Order. Each line is what happened, and when: "says a 2019 T" is a claim or its correction, "backs a T" takes it back, "put T" and "year T" are recorded.
create temporary table s_order(name text,story text,wants text);
insert into s_order values
-- orders
 ('one without a date comes first, then by the date',$s$says a - 2026-04-01T10:00; says b 2019 2026-04-01T11:00; says c 1985-07-02 2026-04-01T12:00$s$,'a c b added'),
 ('a year before its first month, and that before its first day',$s$says a 2019-01-01 2026-04-01T10:00; says b 2019-01 2026-04-01T11:00; says c 2019 2026-04-01T12:00$s$,'c b a added'),
 ('the same date goes by when it was written down',$s$says a 2019 2026-04-01T11:00; says b 2019 2026-04-01T10:00; says c - 2026-04-01T13:00; says d - 2026-04-01T12:00$s$,'d c b a added'),
 ('between what Terroir recorded',$s$put 2026-03-12T09:00; put 2026-03-14T09:00; says a 2026-03-13 2026-04-01T10:00; says b 2026-03-15 2026-04-01T10:00; says c 2026-03 2026-04-01T10:00$s$,'c added put1 a put2 b'),
 ('before what was recorded at that very moment',$s$put 2026-03-12T00:00; year 2026-03-12T00:00; says a 2026-03-12 2026-04-01T10:00$s$,'added a put1 year1'),
 ('never later than it was said',$s$says a 2026-03-12 2026-03-11T15:00; put 2026-03-11T16:00; put 2026-03-11T14:00$s$,'added put2 a put1'),
 ('a correction keeps the first moment of a date',$s$says a 2026-03-12 2026-03-11T15:00; put 2026-03-11T16:00; says a 2026-03-12 2026-03-11T17:00$s$,'added a+1 put1'),
 ('but not that of another date',$s$says a 2026-03-10 2026-03-11T15:00; put 2026-03-11T16:00; says a 2026-03-12 2026-03-11T17:00$s$,'added put1 a+1'),
 ('and a date that was given before, and left, counts from the first time',$s$says a 2026-03-12 2026-03-11T15:00; put 2026-03-11T16:00; says a - 2026-03-11T17:00; says a 2026-03-12 2026-03-11T18:00$s$,'added a+2 put1'),
 ('one that was corrected stands once, by what it says now',$s$says a 2019 2026-04-01T10:00; says b 2020 2026-04-01T11:00; says a 2021 2026-04-01T12:00; says b - 2026-04-01T13:00$s$,'b+1 a+1 added'),
 ('one that was taken back stays where it is',$s$says a 2019 2026-04-01T10:00; says b 2020 2026-04-01T11:00; backs a 2026-04-01T12:00$s$,'a* b added'),
 ('taken back after a correction',$s$says a 2019 2026-04-01T10:00; says a 2018 2026-04-01T11:00; backs a 2026-04-01T12:00; says b 2018-01-01 2026-04-01T09:00$s$,'a+1* b added'),
 ('where the clock went back, a recorded line counts as no earlier than the one before it',$s$put 2026-03-20T09:00; put 2026-03-15T09:00 later; says a 2026-03-18 2026-04-01T10:00; says b 2026-03-20 2026-04-01T10:00; says c 2026-03-21 2026-04-01T10:00$s$,'added a b put1 put2 c'),
 ('a year goes by its own time',$s$year 2026-03-11T09:00; year 2026-03-13T09:00; put 2026-03-12T09:00; says a 2026-03-13 2026-04-01T10:00$s$,'added year1 put1 a year2'),
 ('two that begin at the same moment go by how exact they are, also below the year',$s$says a 2026-03-01 2026-04-01T09:00; says b 2026-03 2026-04-01T10:00; put 2026-03-01T00:00$s$,'b a added put1');
-- end of orders
-- A bottle of its own, whose receipt is from 2026-03-10T12:00. Recorded lines are slot events of version 0, in the order of their times, or of a later version.
create function pg_temp.plays(story text) returns text language plpgsql as $$
declare s text;w text[];n_put integer:=0;n_year integer:=0;last uuid;root uuid;made uuid;answer text;b uuid:=pg_temp.id('b4');
begin
 begin
  set local session_replication_role=replica;
  create temporary table s_name(id uuid,name text,root uuid) on commit drop;
  update public.receipts r set received_at='2026-03-10T12:00Z' where r.owner_tenant_id=pg_temp.cellar(1);
  delete from public.collection_year_corrections;delete from public.slot_events where bottle_id=b;delete from public.bottle_claims where bottle_id=b;
  foreach s in array string_to_array(story,'; ') loop
   w:=string_to_array(s,' ');made:=gen_random_uuid();
   if w[1]='put' then n_put:=n_put+1;
    insert into public.slot_events(event_id,bottle_id,owner_tenant_id,unit_id,kind,unit_name,slot_name,reason,bottle_version,at) values(made,b,pg_temp.cellar(1),pg_temp.key(900),'placed','Rack','Slot',null,(w[3] is not null)::integer,(w[2]||'Z')::timestamptz);
    insert into s_name values(made,'put'||n_put,null);
   elsif w[1]='year' then n_year:=n_year+1;
    insert into public.collection_year_corrections(id,owner_tenant_id,package_id,actor_ref,operation_id,before_kind,before_year,after_kind,after_year,corrected_at)
     values(made,pg_temp.cellar(1),pg_temp.id('wine'),pg_temp.actor(1),gen_random_uuid(),'year',2020,'unknown',null,(w[2]||'Z')::timestamptz);insert into s_name values(made,'year'||n_year,null);
   else
    select x.id,x.root into last,root from s_name x where x.name=w[2];
    insert into public.bottle_claims(entry_id,claim_id,replaces,bottle_id,owner_tenant_id,actor_id,operation_key,kind,said_when,source,confidence,words,recorded_at) select made,coalesce(root,made),last,b,pg_temp.cellar(1),pg_temp.actor(1),gen_random_uuid(),
     t.k,nullif(t.d,'-'),t.s,t.c,t.w,(t.at||'Z')::timestamptz from (select case w[1] when 'says' then 'gift' end k,case w[1] when 'says' then w[3] end d,case w[1] when 'says' then 'memory' end s,case w[1] when 'says' then 'sure' end c,case w[1] when 'says' then w[2] end w,w[cardinality(w)] at) t;
    if w[1]='says' then delete from s_name x where x.name=w[2];insert into s_name values(made,w[2],coalesce(root,made));end if;
   end if;
  end loop;
  select string_agg(coalesce(x.name,l.entry->>'kind')||case when jsonb_array_length(l.entry->'earlier')>0 then '+'||jsonb_array_length(l.entry->'earlier') else '' end||case when l.entry->>'takenBackAt' is not null then '*' else '' end,' ' order by l.n) into answer
   from public.physical_bottles p cross join lateral member_internal.bottle_lines(p) l left join s_name x on x.id=l.id where p.id=b and not l.replaced;
  raise exception 'undone';
 exception when raise_exception then return answer;end;
end $$;
select is(pg_temp.plays(o.story),o.wants,o.name) from s_order o;
set local time zone 'Pacific/Honolulu';
select is(pg_temp.plays(o.story),o.wants,'in Honolulu: '||o.name) from s_order o;
set local time zone 'UTC';

-- On a bottle that is open, finished or gone.
create function pg_temp.serve(k integer,bottle text,extra jsonb) returns text language plpgsql as $$ declare b public.physical_bottles%rowtype;j jsonb;begin
 perform pg_temp.as_actor(1);select * into b from public.physical_bottles where id=pg_temp.id(bottle);
 j:=public.pilot_commit_physical_service(pg_temp.cellar(1),null,pg_temp.key(k),jsonb_build_object('version',1,'operationKey',pg_temp.key(k),'actorId',pg_temp.actor(1),'tenantId',pg_temp.cellar(1),'venueId',null,'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,
  'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status)||extra);
 return j#>>'{postState,status}';end $$;
select is((select count(*) from public.stock_operations)||' '||(select count(*) from public.physical_stock_events)||' '||(select count(*) from public.slot_events)||' '||(select sum(state_version) from public.physical_bottles where owner_tenant_id=pg_temp.cellar(1)),
 (select ops||' '||events||' '||slots||' 0' from s_stock),'nothing that was said so far changed any stock');
select is(pg_temp.serve(40,'b5','{"kind":"open","preservationMethod":"none"}'),'open','opened');
select is(pg_temp.try(1,41,pg_temp.adds('b5','inspected 2026 Cork was dry')),'ok','something about an open one');
select is(pg_temp.serve(42,'b5','{"kind":"pour","amountMl":750}')||' '||pg_temp.serve(43,'b5','{"kind":"close"}'),'open closed','finished');
select is(pg_temp.try(1,44,pg_temp.adds('b5','gift 2001 Old')),'ok','something about a finished one');
select is(pg_temp.tell(1,45,pg_temp.back('b5',pg_temp.entry('b5','Old')))->>'replayed','false','and taken back');
select is(pg_temp.lines(pg_temp.read(1,'b5')) in ('Old taken back, Cork was dry, added, open, pour, close','Old taken back, added, open, Cork was dry, pour, close'),true,'among what was recorded');
select is((public.take_out_personal_bottle(pg_temp.key(46),jsonb_build_object('kind','take_out','bottleId',pg_temp.id('b6'),'expectedVersion',0,'reason','sold','note',null)))->>'replayed','false','one is taken out');
select is(pg_temp.try(1,47,pg_temp.adds('b6','gift 2001 Gone')),'ok','something about one that is gone');
select is(pg_temp.lines(pg_temp.read(1,'b6')),'Gone, added, take_out','which can still be read');

-- A hundred rows say something.
set local session_replication_role=replica;
insert into public.bottle_claims(entry_id,claim_id,bottle_id,owner_tenant_id,actor_id,operation_key,kind,source,confidence,words,recorded_at)
 select x.id,x.id,pg_temp.id('b7'),pg_temp.cellar(1),pg_temp.actor(1),x.id,'gift','memory','sure','No '||x.n,now()+x.n*interval '1 second' from (select n,pg_temp.uid('f2378000',n) id from generate_series(1,98) n) x;
set local session_replication_role=origin;
select is(pg_temp.try(1,50,pg_temp.back('b7',pg_temp.entry('b7','No 1'))),'ok','ninety-eight, and one of them taken back');
select is(pg_temp.try(1,51,pg_temp.corrects('b7',pg_temp.entry('b7','No 2'),'gift - No 2 anew')),'ok','a correction is the ninety-ninth');
select is(pg_temp.try(1,52,pg_temp.adds('b7','gift - No 100')),'ok','the hundredth');
select is(pg_temp.try(1,53,pg_temp.adds('b7','gift 2199 No 101')),'PT409 BOTTLES_CLAIMS_FULL','no more, and that is said before the date');
select is(pg_temp.try(1,53,pg_temp.corrects('b7',pg_temp.entry('b7','No 3'),'gift - No 3 anew')),'PT409 BOTTLES_CLAIMS_FULL','a correction would be one more');
select is(pg_temp.try(1,53,pg_temp.corrects('b7',pg_temp.entry('b7','No 2'),'gift - No 2 anew')),'PT409 BOTTLES_CLAIM_CHANGED','and that it changed is said first');
select is(pg_temp.try(1,53,pg_temp.back('b7',pg_temp.entry('b7','No 3'))),'ok','taking back always works');
select is(pg_temp.try(1,54,pg_temp.adds('b7','gift - No 101')),'PT409 BOTTLES_CLAIMS_FULL','and makes no room');
select is(pg_temp.try(1,54,pg_temp.adds('b8','gift - Else')),'ok','on that bottle alone');
select is(pg_temp.tell(1,52,pg_temp.adds('b7','gift - No 100'))->>'replayed','true','a retry of the hundredth still has its answer');
-- The clock was ahead when that was written: the next row of the claim is later all the same.
select is((select y.recorded_at-x.recorded_at from public.bottle_claims x join public.bottle_claims y on y.replaces=x.entry_id where x.words='No 2'),interval '1 microsecond','a microsecond after the row that it replaces');

-- Pages, with a claim that changes between two of them. 100 lines are 99 claims and the receipt, so some slot events more.
set local session_replication_role=replica;
insert into public.slot_events(bottle_id,owner_tenant_id,unit_id,kind,unit_name,slot_name,reason,bottle_version,at)
 select pg_temp.id(b),pg_temp.cellar(1),pg_temp.key(900),case when n%2=0 then 'left' else 'placed' end,'Rack','Slot '||n,case when n%2=0 then 'owner' end,0,'2026-05-01Z'::timestamptz+n*interval '1 day' from generate_series(1,120) n,unnest(array['b9','b10']) b;
update public.receipts r set received_at='2026-03-10T12:00Z' where r.owner_tenant_id=pg_temp.cellar(1);
insert into public.bottle_claims(entry_id,claim_id,bottle_id,owner_tenant_id,actor_id,operation_key,kind,said_when,source,confidence,words,recorded_at)
 select x.id,x.id,pg_temp.id('b9'),pg_temp.cellar(1),pg_temp.actor(1),x.id,'gift',x.d,'memory','sure',x.w,'2027-01-01Z' from (values(pg_temp.uid('f2379000',1),'2001','early'),(pg_temp.uid('f2379000',2),'2026-08-07','last')) x(id,d,w);
set local session_replication_role=origin;
create function pg_temp.pages(bottle text,between_them text default null) returns text language plpgsql as $$ declare j jsonb;last text;answer text:='';turn integer:=0;begin
 loop turn:=turn+1;j:=pg_temp.read(1,bottle,last);answer:=answer||case when turn>1 then ' | ' else '' end||jsonb_array_length(j->'rows')||' '||(select concat_ws(' ',string_agg(coalesce(x#>>'{said,words}','-'),' ' order by n) filter(where x->>'kind'='claim'),
   'from',min(coalesce(x->>'slotName',x#>>'{said,words}',x->>'kind')) filter(where n=1),'to',min(coalesce(x->>'slotName',x#>>'{said,words}',x->>'kind')) filter(where n=jsonb_array_length(j->'rows'))) from jsonb_array_elements(j->'rows') with ordinality l(x,n));
  last:=j->>'next';exit when last is null or turn>9;
  if turn=1 and between_them is not null then execute between_them;end if;end loop;
 return answer;end $$;
create function pg_temp.pages_undone(bottle text,q text) returns text language plpgsql as $$ declare t text;begin begin t:=pg_temp.pages(bottle,q);raise exception 'undone';exception when raise_exception then return t;end;end $$;
select is(pg_temp.pages('b10'),'100 from added to Slot 99 | 21 from Slot 100 to Slot 120','without a claim');
select is(pg_temp.pages('b9'),'100 early last from early to last | 23 from Slot 98 to Slot 120','a page that ends on a claim');
select is(pg_temp.pages_undone('b9',format('select pg_temp.tell(1,60,%L)',pg_temp.corrects('b9',pg_temp.entry('b9','last'),'gift 2000 moved'))),'100 early last from early to last | 23 from Slot 98 to Slot 120','which then gets an earlier date: the rest comes once');
select is(pg_temp.pages_undone('b9',format('select pg_temp.tell(1,60,%L)',pg_temp.corrects('b9',pg_temp.entry('b9','last'),'gift 2026-08-20 moved'))),'100 early last from early to last | 24 moved from Slot 98 to Slot 120','or a later one: it comes once more, in its new place');
select is(pg_temp.pages_undone('b9',format('select pg_temp.tell(1,60,%L)',pg_temp.back('b9',pg_temp.entry('b9','last')))),'100 early last from early to last | 23 from Slot 98 to Slot 120','or is taken back');
select is(pg_temp.pages_undone('b9',format('select pg_temp.tell(1,60,%L),pg_temp.tell(1,61,jsonb_build_object(''kind'',''correct_claim'',''bottleId'',%L,''entryId'',pg_temp.entry(''b9'',''one''),''claim'',pg_temp.claim(''gift 2002 two'')))',pg_temp.corrects('b9',pg_temp.entry('b9','last'),'gift 2000 one'),pg_temp.id('b9'))),
 '100 early last from early to last | 23 from Slot 98 to Slot 120','or is corrected twice');
select is(pg_temp.said(format('select pg_temp.read(1,%L,%L)',b,after)),want,b||' after '||what) from (values('b9',pg_temp.entry('b9','early'),'its own claim','ok'),('b10',pg_temp.entry('b9','early'),'a claim of another','22023 BOTTLES_REQUEST_INVALID'),('b1',pg_temp.entry('b1','From a friend'),'a row that was corrected','ok'),
 ('b1',(select (j->>'entryId')::uuid from s_back),'a taking back, which no page shows','22023 BOTTLES_REQUEST_INVALID'),('b9',pg_temp.key(999),'nothing','22023 BOTTLES_REQUEST_INVALID')) v(b,after,what,want);
select is(pg_temp.undone(format('delete from public.receipts where owner_tenant_id=%L',pg_temp.cellar(1)),'select pg_temp.read(1,''b9'')'),'XX000 BOTTLE_HISTORY_INCOMPLETE','without its receipt the history is a fault, also when a claim comes first');

select is((select p.prosrc ~ 'begin\s+perform member_internal\.lock_account\(\);a:=member_internal\.own_actor' from pg_proc p where p.proname='record_bottle_claim'),true,'the account is locked first');

-- Nothing is rewritten, and the table holds no claim that the port doesn't know.
select is(pg_temp.said(q),'23514 MEMBER_HISTORY_IMMUTABLE',q) from unnest(array['update public.bottle_claims set words=''x'' where words=''Third''','delete from public.bottle_claims where words=''Third''']) q;
create function pg_temp.put(o jsonb) returns text language sql as $$ select pg_temp.said(format('insert into public.bottle_claims select (jsonb_populate_record(null::public.bottle_claims,%L)).*',jsonb_build_object('entry_id',x,'claim_id',x,'bottle_id',pg_temp.id('b11'),'owner_tenant_id',pg_temp.cellar(1),'actor_id',pg_temp.actor(1),
 'operation_key',x,'kind','gift','source','memory','confidence','sure','words','x','recorded_at',now())||o)) from gen_random_uuid() x $$;
select is(left(pg_temp.put(o),5),want,o::text) from (values('{}'::jsonb,'ok'),('{"kind":"other"}','ok'),('{"kind":null}','23514'),('{"kind":"sold"}','23514'),('{"source":null}','23514'),('{"source":"x"}','23514'),('{"confidence":null}','23514'),('{"confidence":"x"}','23514'),('{"words":""}','23514'),('{"kind":"other","words":null}','23514'),
 ('{"said_when":"19"}','23514'),('{"said_when":"2019-1"}','23514'),('{"said_when":"2019-02-31"}','23514'),(jsonb_build_object('claim_id',pg_temp.key(702)),'23514'),(jsonb_build_object('owner_tenant_id',pg_temp.cellar(2)),'23503')) v(o,want);
-- A row after another: of the same claim and the same bottle, and only one.
create function pg_temp.after_it(w text,o jsonb default '{}') returns text language sql as $$ select pg_temp.put(jsonb_build_object('entry_id',gen_random_uuid(),'operation_key',gen_random_uuid(),'replaces',c.entry_id,'claim_id',c.claim_id,'bottle_id',c.bottle_id)||o) from public.bottle_claims c where c.words=w $$;
select is(left(pg_temp.after_it(w,o),5),want,w||' '||o) from (values('Third','{}'::jsonb,'23505'),('Else',jsonb_build_object('claim_id',pg_temp.key(702)),'23503'),('Else',jsonb_build_object('bottle_id',pg_temp.id('b11')),'23503'),('Else','{"kind":null}','23514'),
 ('Else','{"kind":null,"source":null,"confidence":null,"words":null}','ok'),('Cork was dry','{}','ok')) v(w,o,want);

-- Whoever leaves keeps it all, and goes on.
select pg_temp.as_actor(1);
select is(public.close_membership(pg_temp.key(80))->>'deleteAccount','false','1 leaves and keeps the account');
select is(pg_temp.tell(1,10,pg_temp.adds('b1','bought 2019-05 In a small shop'))->>'replayed','true','a key is known after that');
select is(pg_temp.try(1,81,pg_temp.adds('b1','gift - After all')),'ok','and something more can be said');
select is(pg_temp.lines(pg_temp.read(1,'b1')),'After all, Third was In a small shop From a friend taken back, added','it is all there');

-- The down file's guard, word for word.
select throws_ok($down$do $$begin
 if exists(select 1 from public.bottle_claims) then raise exception using errcode='55000',message='BOTTLE_CLAIMS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','BOTTLE_CLAIMS_DOWN_REQUIRES_NO_ROWS','not while there is a claim');
truncate public.bottle_claims;
select lives_ok($down$do $$begin
 if exists(select 1 from public.bottle_claims) then raise exception using errcode='55000',message='BOTTLE_CLAIMS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with none it may go');
select * from finish();
