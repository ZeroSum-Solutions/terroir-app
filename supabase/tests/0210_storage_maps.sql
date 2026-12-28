-- 0210: maps of a person's own racks, fridges and bins. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Fixture 0154: 1 has a cellar of their own. Here 1 joins; 2
-- has a cellar too and never joined; 3 has neither.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql
-- Racks that a browser journey left on this database don't count. The rollback brings them back.
truncate public.slot_placements,public.slot_events,public.storage_units;

create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f2102000',i) $$;
create function pg_temp.photo(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f2105000',i) $$;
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
select public.join_terroir(pg_temp.key(1),'rae_0210','Rae',true,'age-1','US',true,'membership-test-1') is not null;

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

-- Rights.
select is((select string_agg(r||':'||t||':'||p,' ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['storage_units','slot_placements','slot_events']) t,unnest(array['select','insert','update','delete']) p
 where has_table_privilege(r,'public.'||t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class where oid in ('public.storage_units'::regclass,'public.slot_placements'::regclass,'public.slot_events'::regclass) and relrowsecurity),3,'row security is on');
select is((select string_agg(r,' ') from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.run_storage_command(uuid,uuid,jsonb)','execute')),'authenticated','only signed-in people');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and nobody the inner ones');

-- The grid, with the cases of rules.test.ts.
select is(member_internal.has_slot(g,r,c,p),want,format('slot %s %s %s',r,c,p)) from (select jsonb_build_array(pg_temp.row(3,2,false,'[2]'),pg_temp.row(2,12,true)) g) g,
 (values(1,1,1,true),(1,1,2,true),(1,1,3,false),(1,1,0,false),(1,1,null,false),(1,2,1,false),(1,3,1,true),(1,4,1,false),(1,0,1,false),(0,1,1,false),(-1,1,null,false),(3,1,1,false),(2,1,null,true),(2,2,null,true),(2,1,1,false)) v(r,c,p,want);
select is(member_internal.slot_name(jsonb_build_array(pg_temp.row(3),pg_temp.row(3,2),pg_temp.row(3,3),pg_temp.row(3,2,true),pg_temp.row(3,3,true)),r,3,p),want,want) from (values(1,1,'Row 1, column 3'),(2,1,'Row 2, column 3, front'),(2,2,'Row 2, column 3, back'),
 (3,2,'Row 3, column 3, middle'),(3,3,'Row 3, column 3, back'),(4,2,'Row 4, column 3'),(5,2,'Row 5, column 3')) v(r,p,want);
select is(member_internal.grid_ok(g,ch),want,coalesce(g::text,'no rows')) from (values(jsonb_build_array(pg_temp.row(3)),false,true),(null,false,false),('[]',false,false),('{}',false,false),('[1]',false,false),(jsonb_build_array(pg_temp.row(41)),false,false),
 (jsonb_build_array(pg_temp.row(0)),false,false),(jsonb_build_array(pg_temp.row(3,4)),false,false),(jsonb_build_array(pg_temp.row(3,1,true)),false,false),(jsonb_build_array(pg_temp.row(3,100,true)),false,true),(jsonb_build_array(pg_temp.row(3,101,true)),false,false),
 (jsonb_build_array(pg_temp.row(3,1,false,'[1,3]')),false,true),(jsonb_build_array(pg_temp.row(3,1,false,'[1,2,3]')),false,false),(jsonb_build_array(pg_temp.row(3,1,false,'[3,1]')),false,false),(jsonb_build_array(pg_temp.row(3,1,false,'[2,2]')),false,false),
 (jsonb_build_array(pg_temp.row(3,1,false,'[4]')),false,false),(jsonb_build_array(pg_temp.row(3,1,false,'["1"]')),false,false),(jsonb_build_array(pg_temp.row(3,1,false,'{}')),false,false),(jsonb_build_array(pg_temp.row(3)||'{"height":1}'),false,false),
 (jsonb_build_array(pg_temp.row(3)||'{"columns":2.5}'),false,false),(jsonb_build_array(pg_temp.row(3)||'{"columns":99999999999}'),false,false),(jsonb_build_array(pg_temp.row(3)||'{"more":1}'),false,false),(jsonb_build_array(pg_temp.row(3)-'height'),false,false),
 (jsonb_build_array(pg_temp.row(3)||'{"pile":"no"}'),false,false),(jsonb_build_array(pg_temp.row(12,100,true)),false,true),(jsonb_build_array(pg_temp.row(12,100,true),pg_temp.row(1)),false,false),
 (jsonb_build_array(pg_temp.row(3)),true,false),(jsonb_build_array(pg_temp.was(pg_temp.row(3)),pg_temp.was(pg_temp.row(3))),true,true),(jsonb_build_array(pg_temp.was(pg_temp.row(3),1),pg_temp.was(pg_temp.row(3),1)),true,false),
 (jsonb_build_array(pg_temp.was(pg_temp.row(3),2,-39),pg_temp.was(pg_temp.row(3),1,39)),true,true),(jsonb_build_array(pg_temp.was(pg_temp.row(3),41)),true,false),(jsonb_build_array(pg_temp.was(pg_temp.row(3),1,40)),true,false),
 (jsonb_build_array(pg_temp.row(3)||'{"from":{"row":1}}'),true,false),(jsonb_build_array(pg_temp.row(3)||'{"from":1}'),true,false)) v(g,ch,want);
select is((select jsonb_array_length(jsonb_agg(pg_temp.row(1))) from generate_series(1,40)),40,'forty rows');
select is(member_internal.grid_ok((select jsonb_agg(pg_temp.row(1)) from generate_series(1,n)),false),n=40,n||' rows') from unnest(array[40,41]) n;
select is(member_internal.corners_ok(c),want,c::text) from (values('[{"x":0,"y":0},{"x":10000,"y":0},{"x":10000,"y":10000},{"x":0,"y":10000}]'::jsonb,true),('[{"x":0,"y":0},{"x":0,"y":10000},{"x":10000,"y":10000},{"x":10000,"y":0}]',false),
 ('[{"x":0,"y":0},{"x":10000,"y":10000},{"x":10000,"y":0},{"x":0,"y":10000}]',false),('[{"x":-10000,"y":-10000},{"x":20000,"y":-10000},{"x":20000,"y":20000},{"x":-10000,"y":20000}]',true),('[{"x":-10001,"y":0},{"x":10000,"y":0},{"x":10000,"y":10000},{"x":0,"y":10000}]',false),
 ('[{"x":0,"y":0},{"x":200,"y":0},{"x":200,"y":200},{"x":0,"y":200}]',true),('[{"x":0,"y":0},{"x":199,"y":0},{"x":199,"y":200},{"x":0,"y":200}]',false),('[{"x":0,"y":0},{"x":10000,"y":0},{"x":10000,"y":10000}]',false),('[1,2,3,4]',false),('{}',false)) v(c,want);

-- A unit.
create temporary table s_answer(what text primary key,j jsonb);
insert into s_answer values('rack',pg_temp.run(1,20,pg_temp.unit(jsonb_build_array(pg_temp.row(3),pg_temp.row(3,2),pg_temp.row(2,4,true)))));
insert into s_id select 'rack',(j->>'unitId')::uuid from s_answer where what='rack';
select is((select j-'unitId' from s_answer where what='rack'),jsonb_build_object('version',1,'operationKey',pg_temp.key(20),'kind','create_unit','unitVersion',1,'replayed',false),'a rack is made');
select is(pg_temp.run(1,20,pg_temp.unit(jsonb_build_array(pg_temp.row(3),pg_temp.row(3,2),pg_temp.row(2,4,true)))),(select j||'{"replayed":true}' from s_answer where what='rack'),'the same key answers the same');
select is(pg_temp.try(1,20,pg_temp.unit(jsonb_build_array(pg_temp.row(4)))),'23505 STORAGE_KEY_CONFLICT','and never something else');
select is((select count(*)::integer from public.storage_units),1,'one unit');
select is((select place_id from public.storage_units),pg_temp.id('cellar'),'in its place');
select is(pg_temp.try(1,21,pg_temp.unit(jsonb_build_array(pg_temp.row(3)),p)),'42501 STORAGE_NOT_FOUND','not in somebody else''s place, nor nowhere') from unnest(array[pg_temp.id('their place'),pg_temp.key(999),'f1535000-0000-4000-8000-000000000001']) p;
select is(pg_temp.said(format('update public.custody_locations set active=false where id=%L;select pg_temp.run(1,21,%L)',pg_temp.id('kitchen'),pg_temp.unit(jsonb_build_array(pg_temp.row(3)),pg_temp.id('kitchen')))),'42501 STORAGE_NOT_FOUND','nor in a closed one');
select is(pg_temp.try(2,22,pg_temp.unit(jsonb_build_array(pg_temp.row(3)),pg_temp.id('their place'))),'42501 PEOPLE_NOT_JOINED','who never joined makes none');

-- Whose cellar.
select is(pg_temp.said(format('select pg_temp.as_actor(%s);select public.run_storage_command(%L,%L,%L)',who,t,pg_temp.key(23),pg_temp.unit(jsonb_build_array(pg_temp.row(3))))),'42501 STORAGE_CELLAR_CLOSED',why)
from (values(2,pg_temp.cellar(1),'somebody else''s cellar'),(1,'f1534000-0000-4000-8000-000000000001'::uuid,'a restaurant'),(1,pg_temp.key(999),'no cellar'),(3,pg_temp.cellar(1),'no cellar of one''s own')) v(who,t,why);
select is(pg_temp.said(format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=%L;select pg_temp.run(1,20,%L)',pg_temp.cellar(1),pg_temp.unit(jsonb_build_array(pg_temp.row(3))))),'42501 STORAGE_CELLAR_CLOSED','a grant that was taken back, also for a known key');
select is(pg_temp.try(2,24,jsonb_build_object('kind','delete_unit','unitId',pg_temp.id('rack'),'expectedVersion',1,'takesOut',0)),'42501 STORAGE_NOT_FOUND','nobody finds somebody else''s unit in their own cellar');

-- Twelve bottles, some of them in slots.
select is(pg_temp.run(1,30,pg_temp.arrange(1,pg_temp.move('b1',null,'[1,1,1]'),pg_temp.move('b2',null,'[2,1,1]'),pg_temp.move('b3',null,'[2,1,2]'),pg_temp.move('b4',null,'[3,1,null]'),pg_temp.move('b5',null,'[3,1,null]')))->>'unitVersion','1','placing changes no version');
select is((select string_agg(b||': '||pg_temp.at(b),'; ' order by b) from unnest(array['b1','b2','b3','b4','b5']) b),'b1: Row 1, column 1; b2: Row 2, column 1, front; b3: Row 2, column 1, back; b4: Row 3, column 1; b5: Row 3, column 1','each in its slot');
select is(member_internal.bottle_spot(pg_temp.id('b4')),jsonb_build_object('unitId',pg_temp.id('rack'),'unitName','Rack','slotName','Row 3, column 1','row',3,'column',1,'place',null),'a pile tells no place');
select is(member_internal.bottle_spot(pg_temp.id('b6')),null,'a loose bottle has none');
select is(pg_temp.try(1,31,pg_temp.arrange(1,m)),want||coalesce(' '||pg_temp.id(d),''),why) from (values
 (pg_temp.move('b6',null,'[1,1,1]'),'PT409 STORAGE_SLOT_TAKEN',null,'a full slot'),
 (pg_temp.move('b6',null,'[1,4,1]'),'22023 STORAGE_REQUEST_INVALID',null,'no such slot'),
 (pg_temp.move('b6',null,'[3,1,1]'),'22023 STORAGE_REQUEST_INVALID',null,'a place in a pile'),
 (pg_temp.move('b1',null,'[1,2,1]'),'PT409 STORAGE_BOTTLE_MOVED','b1','it has a slot'),
 (pg_temp.move('b6','[1,2,1]','[1,3,1]'),'PT409 STORAGE_BOTTLE_MOVED','b6','it has none'),
 (pg_temp.move('b1','[1,2,1]','[1,3,1]'),'PT409 STORAGE_BOTTLE_MOVED','b1','it is in another'),
 (pg_temp.move('b4','[3,2,null]','[1,3,1]'),'PT409 STORAGE_BOTTLE_MOVED','b4','it is in another pile'),
 (pg_temp.move('theirs',null,'[1,2,1]'),'42501 STORAGE_NOT_FOUND','theirs','somebody else''s bottle')) v(m,want,d,why);
select is(pg_temp.try(1,31,pg_temp.arrange(2,pg_temp.move('b6',null,'[1,2,1]'))),'PT409 STORAGE_UNIT_STALE','another version');
select is(pg_temp.try(1,31,pg_temp.arrange(1,pg_temp.move('b6',null,'[1,2,1]'),pg_temp.move('b7',null,'[1,1,1]'))),'PT409 STORAGE_SLOT_TAKEN','all or none');
select is(pg_temp.at('b6'),null,'so the first has no slot either');
select is(pg_temp.run(1,32,pg_temp.arrange(1,pg_temp.move('b1','[1,1,1]','[2,1,1]'),pg_temp.move('b2','[2,1,1]','[1,1,1]')))->>'kind','arrange','two change places');
select is(pg_temp.at('b1')||'; '||pg_temp.at('b2'),'Row 2, column 1, front; Row 1, column 1','and did');
select is(pg_temp.past('b1'),'placed Row 1, column 1; left Row 1, column 1 owner; placed Row 2, column 1, front','a move is a left and a placed');
select is((select count(distinct e.at)::integer from public.slot_events e where e.bottle_id=pg_temp.id('b1')),2,'at one moment');
select is(pg_temp.run(1,33,pg_temp.arrange(1,pg_temp.move('b6',null,'[3,1,null]'),pg_temp.move('b7',null,'[3,1,null]')))->>'kind','arrange','the pile is full');
select is(pg_temp.try(1,34,pg_temp.arrange(1,pg_temp.move('b8',null,'[3,1,null]'))),'PT409 STORAGE_SLOT_TAKEN','and takes no fifth');
select is(pg_temp.run(1,34,pg_temp.arrange(1,pg_temp.move('b5','[3,1,null]',null),pg_temp.move('b8',null,'[3,1,null]')))->>'kind','arrange','one out, one in');
select is(pg_temp.past('b5'),'placed Row 3, column 1; left Row 3, column 1 owner','taken out by its owner');
select is((select custody_location_id=pg_temp.id('cellar') and state_version=0 from public.physical_bottles where id=pg_temp.id('b5')),true,'and the ledger did not change');

-- New rows. A row on top and a column on the left, a second column of a pile goes, and the deep row becomes a pile.
select is(pg_temp.try(1,40,pg_temp.change('rack',v,t,rows,place)),want,why) from (values
 (2,0,jsonb_build_array(pg_temp.was(pg_temp.row(3),1)),pg_temp.id('cellar'),'PT409 STORAGE_UNIT_STALE','another version'),
 (1,0,jsonb_build_array(pg_temp.was(pg_temp.row(3),4)),pg_temp.id('cellar'),'22023 STORAGE_REQUEST_INVALID','from a row there never was'),
 (1,0,jsonb_build_array(pg_temp.was(pg_temp.row(3),1)),pg_temp.id('their place'),'42501 STORAGE_NOT_FOUND','to somebody else''s place'),
 (1,0,jsonb_build_array(pg_temp.was(pg_temp.row(2,3,true),3)),pg_temp.id('cellar'),'PT409 STORAGE_PILE_TOO_SMALL','a pile of four in a bin for three'),
 (1,5,jsonb_build_array(pg_temp.was(pg_temp.row(3),1)),pg_temp.id('cellar'),'PT409 STORAGE_COUNT_CHANGED','six would lose their slot'),
 (1,6,jsonb_build_array(pg_temp.was(pg_temp.row(3),1)),pg_temp.id('kitchen'),'PT409 STORAGE_PLACE_IN_USE','a bottle stays in it')) v(v,t,rows,place,want,why);
select is(pg_temp.run(1,41,pg_temp.change('rack',1,0,jsonb_build_array(pg_temp.was(pg_temp.row(4)),pg_temp.was(pg_temp.row(4),1,1),pg_temp.was(pg_temp.row(3,2,true),2),pg_temp.was(pg_temp.row(2,4,true),3)),name=>'Big rack'))->>'unitVersion','2','a missed row on top moves no bottle');
select is((select string_agg(b||': '||pg_temp.at(b),'; ' order by b) from unnest(array['b1','b2','b3','b4']) b),'b1: Row 3, column 1; b2: Row 2, column 2; b3: Row 3, column 1; b4: Row 4, column 1','they have other numbers');
select is(pg_temp.past('b2'),'placed Row 2, column 1, front; left Row 2, column 1, front owner; placed Row 1, column 1','and nothing happened to them');
select is((select string_agg(distinct s.place_number::text,' ') from public.slot_placements s where s.row_number=4),'1 2 3 4','a pile counts from one');
select is(pg_temp.try(1,42,pg_temp.change('rack',2,0,jsonb_build_array(pg_temp.was(pg_temp.row(4),2),pg_temp.was(pg_temp.row(3,3),3),pg_temp.was(pg_temp.row(2,4,true),4)))),'PT409 STORAGE_COUNT_CHANGED','a pile never said who was in front');
select is(pg_temp.run(1,42,pg_temp.change('rack',2,2,jsonb_build_array(pg_temp.was(pg_temp.row(4),2),pg_temp.was(pg_temp.row(3,3),3),pg_temp.was(pg_temp.row(2,4,true),4))))->>'unitVersion','3','so its two bottles lose their slot');
select is(pg_temp.at('b1'),null,'one of them');
select is(pg_temp.past('b3'),'placed Row 2, column 1, back; left Row 3, column 1 unit_changed','with the words from before the change');
select is((select unit_name from public.slot_events where bottle_id=pg_temp.id('b3') and kind='left'),'Big rack','and the name');
select is((select jsonb_path_exists(rows,'$[*].from') from public.storage_units),false,'what rows were is not kept');
select is(pg_temp.run(1,43,pg_temp.arrange(3,pg_temp.move('b1',null,'[2,1,1]'),pg_temp.move('b3',null,'[2,1,2]'),pg_temp.move('b9',null,'[2,1,3]')))->>'kind','arrange','three deep');
select is(pg_temp.try(1,44,pg_temp.change('rack',3,0,jsonb_build_array(pg_temp.was(pg_temp.row(4),1),pg_temp.was(pg_temp.row(3,2,true),2),pg_temp.was(pg_temp.row(2,4,true),3)))),'PT409 STORAGE_PILE_TOO_SMALL','three from a deep row in a bin for two');
select is(pg_temp.run(1,44,pg_temp.change('rack',3,1,jsonb_build_array(pg_temp.was(pg_temp.row(4),1),pg_temp.was(pg_temp.row(3,2),2),pg_temp.was(pg_temp.row(2,4,true),3))))->>'unitVersion','4','the last of a row that got less deep');
select is(pg_temp.past('b9'),'placed Row 2, column 1, back; left Row 2, column 1, back unit_changed','is out');

-- What the ledger does: first through its own commands, with its own checks at the end of each.
update public.scope_grants set can_service=true where tenant_id=pg_temp.cellar(1);
create function pg_temp.serve(k integer,bottle text,extra jsonb) returns text language plpgsql as $$ declare b public.physical_bottles%rowtype;j jsonb;begin
 perform pg_temp.as_actor(1);select * into b from public.physical_bottles where id=pg_temp.id(bottle);
 j:=public.pilot_commit_physical_service(pg_temp.cellar(1),null,pg_temp.key(k),jsonb_build_object('version',1,'operationKey',pg_temp.key(k),'actorId',pg_temp.actor(1),'tenantId',pg_temp.cellar(1),'venueId',null,'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,
  'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status)||extra);
 set constraints all immediate;set constraints all deferred;
 return j#>>'{postState,status}'||' '||(j#>>'{postState,remainingMl}');end $$;
select is(pg_temp.run(1,45,pg_temp.arrange(4,pg_temp.move('b10',null,'[1,4,1]')))->>'kind','arrange','a bottle to drink');
select is(pg_temp.serve(46,'b10','{"kind":"open","preservationMethod":"none"}'),'open 750','is opened');
select is(pg_temp.at('b10'),null,'and its slot is empty');
select is(pg_temp.serve(47,'b10','{"kind":"pour","amountMl":150}'),'open 600','poured from');
select is(pg_temp.serve(48,'b10',jsonb_build_object('kind','undo','reversalOfOperationKey',pg_temp.key(47),'restoreMl',150,'confirmsSameBottlePresent',true)),'open 750','not after all');
select is(pg_temp.serve(49,'b10','{"kind":"pour","amountMl":750}'),'open 0','drunk');
select is(pg_temp.serve(55,'b10','{"kind":"close"}'),'closed 0','and finished');
select is(pg_temp.past('b10'),'placed Row 1, column 4; left Row 1, column 4 opened','it left its slot once');
select is((select bottle_version from public.slot_events where bottle_id=pg_temp.id('b10') and kind='left'),1::bigint,'with the version of the opening');
select is(pg_temp.said('set constraints all immediate'),'ok','the ledger agrees');
set constraints all deferred;
-- Then as other commands would write it.
select is(pg_temp.stock(1,50,jsonb_build_object('kind','move','bottleId',pg_temp.id('b2'),'locationId',pg_temp.id('kitchen'),'expectedVersion',0))->>'action','move','the ledger moves a bottle');
select is(pg_temp.at('b2'),null,'and its slot is empty');
select is((select reason||' '||bottle_version from public.slot_events where bottle_id=pg_temp.id('b2') order by at desc,kind desc limit 1),'moved 1','which says why, and the version of the move');
select is(pg_temp.try(1,51,pg_temp.arrange(4,pg_temp.move('b2',null,'[1,2,1]'))),'PT409 STORAGE_BOTTLE_ELSEWHERE '||pg_temp.id('b2'),'it is in the kitchen now');
update public.physical_bottles set state_version=state_version+1,status=status where id=pg_temp.id('b1');
select is(pg_temp.at('b1'),'Row 2, column 1, front','a change of the version alone empties nothing');
update public.physical_bottles set status='open',remaining_ml=600,state_version=state_version+1 where id=pg_temp.id('b1');
update public.physical_bottles set status='closed',remaining_ml=0,state_version=state_version+1 where id=pg_temp.id('b3');
update public.physical_bottles set retired=true where id=pg_temp.id('b4');
update public.physical_bottles set retired=true,status='closed',remaining_ml=0,state_version=state_version+1 where id=pg_temp.id('b6');
select is((select string_agg((select e.reason||' '||e.bottle_version from public.slot_events e where e.bottle_id=pg_temp.id(b) order by e.at desc,e.kind desc limit 1),', ' order by b) from unnest(array['b1','b3','b4','b6']) b),'opened 2, finished 1, retired 0, retired 1','opened, finished and retired');
select is((select count(*)::integer from public.slot_placements s where s.bottle_id in (pg_temp.id('b1'),pg_temp.id('b3'),pg_temp.id('b4'),pg_temp.id('b6'))),0,'none has a slot');
update public.physical_bottles set status='closed',remaining_ml=0 where id=pg_temp.id('b1');
select is((select count(*)::integer from public.slot_events where bottle_id=pg_temp.id('b1') and reason='finished'),0,'a loose one leaves nothing');
select is(pg_temp.try(1,52,pg_temp.arrange(4,pg_temp.move('b1',null,'[1,1,1]'))),'PT409 STORAGE_BOTTLE_NOT_SEALED '||pg_temp.id('b1'),'an opened one gets no slot');
select is(pg_temp.try(1,52,pg_temp.arrange(4,pg_temp.move('b4',null,'[1,1,1]'))),'42501 STORAGE_NOT_FOUND '||pg_temp.id('b4'),'a retired one is not found');
select is(pg_temp.said('delete from public.slot_events'),'23514 STOCK_HISTORY_IMMUTABLE','what happened stays');
select is(pg_temp.said('update public.slot_events set reason=null'),'23514 STOCK_HISTORY_IMMUTABLE','as it was');
-- As after a clock that went back.
alter table public.slot_events disable trigger slot_events_immutable;
update public.slot_events set at='2100-01-01' where bottle_id=pg_temp.id('b7');
alter table public.slot_events enable trigger slot_events_immutable;
select is(pg_temp.run(1,53,pg_temp.arrange(4,pg_temp.move('b7','[3,1,null]','[1,1,1]')))->>'kind','arrange','a move while the clock is behind');
select is((select string_agg(kind||' '||to_char(at,'YYYY US'),', ' order by at,kind) from public.slot_events where bottle_id=pg_temp.id('b7')),'placed 2100 000000, left 2100 000001, placed 2100 000001','is still later than what was before it');

-- Photos.
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.photo(n),pg_temp.actor(who),pg_temp.key(1000+n),repeat('a',64),9,'took_it','media-rights-test-1',now(),repeat('b',64),1000+n,640,480 from (values(1,1),(2,1),(3,2),(4,1),(5,1)) v(n,who);
create function pg_temp.used(unit text default 'rack') returns text language sql as $$ select string_agg(right(u.media_id::text,1)||coalesce(' '||u.description,''),' ' order by u.position) from public.member_media_uses u where u.kind='storage_unit' and u.item_id=pg_temp.id(unit) $$;
create function pg_temp.again(v integer,photo jsonb) returns jsonb language sql as $$ select pg_temp.change('rack',v,0,jsonb_build_array(pg_temp.was(pg_temp.row(4),1),pg_temp.was(pg_temp.row(3,2),2),pg_temp.was(pg_temp.row(2,4,true),3)),photo=>photo) $$;
-- A second unit, made with a photo, and a bottle that goes from it to the first.
insert into s_id select 'fridge',(pg_temp.run(1,64,pg_temp.unit(jsonb_build_array(pg_temp.row(2)),photo=>pg_temp.shot(5)||'{"description":"By the door"}',name=>'Fridge'))->>'unitId')::uuid;
select is(pg_temp.used('fridge'),'5 By the door','made with a photo and its words');
select is(pg_temp.run(1,65,pg_temp.arrange(1,pg_temp.move('b12',null,'[1,2,1]','fridge'))||jsonb_build_object('unitId',pg_temp.id('fridge')))->>'unitVersion','1','a bottle in it');
select is(pg_temp.try(1,66,pg_temp.arrange(4,pg_temp.move('b12','[1,1,1]','[1,3,1]','fridge'))),'PT409 STORAGE_BOTTLE_MOVED '||pg_temp.id('b12'),'not from another slot of it');
select is(pg_temp.run(1,66,pg_temp.arrange(4,pg_temp.move('b12','[1,2,1]','[1,3,1]','fridge')))->>'kind','arrange','goes to the other unit');
select is((select string_agg(e.kind||' '||e.unit_name||', '||e.slot_name||' '||(e.unit_id=pg_temp.id(case when e.unit_name='Fridge' then 'fridge' else 'rack' end)),'; ' order by e.at,e.kind) from public.slot_events e where e.bottle_id=pg_temp.id('b12')),
 'placed Fridge, Row 1, column 2 true; left Fridge, Row 1, column 2 true; placed Rack, Row 1, column 3 true','each event names its own unit');
select is(pg_temp.run(1,67,pg_temp.arrange(4,pg_temp.move('b12','[1,3,1]',null)))->>'kind','arrange','and out');
select is(pg_temp.run(1,68,jsonb_build_object('kind','delete_unit','unitId',pg_temp.id('fridge'),'expectedVersion',1,'takesOut',0))->'unitVersion','null'::jsonb,'the second unit goes');
select is(pg_temp.used('fridge'),null,'with its photo');

select is(pg_temp.try(1,60,pg_temp.again(4,pg_temp.shot(3))),'42501 MEDIA_NOT_FOUND','not somebody else''s photo');
select is(pg_temp.run(1,60,pg_temp.again(4,pg_temp.shot(1,'[{"x":0,"y":0},{"x":9000,"y":0},{"x":9000,"y":9000},{"x":0,"y":9000}]')))->>'unitVersion','5','a photo with its corners');
select is(pg_temp.used()||' '||(select photo_id=pg_temp.photo(1) and corners->2='{"x":9000,"y":9000}' from public.storage_units),'1 true','is on the unit');
select is(member_internal.can_see(pg_temp.actor(1),'storage_unit',pg_temp.id('rack')),true,'its owner sees the unit');
select is(member_internal.can_see(a,'storage_unit',pg_temp.id('rack')),false,'nobody else does') from unnest(array[pg_temp.actor(2),pg_temp.actor(3),null]) a;
select is(member_internal.can_see(pg_temp.actor(1),'storage_unit',pg_temp.key(999)),false,'there is no such unit');
select is(member_internal.can_read_media(a,pg_temp.photo(1)),a is not distinct from pg_temp.actor(1),'nor the photo') from unnest(array[pg_temp.actor(1),pg_temp.actor(2),null]) a;
create function pg_temp.after(q text) returns boolean language plpgsql as $$ declare r boolean;begin begin execute q;r:=member_internal.can_see(pg_temp.actor(1),'storage_unit',pg_temp.id('rack'));raise exception 'undo';exception when raise_exception then return r;end;end $$;
select is(pg_temp.after(q),false,'nor its owner without the cellar') from unnest(array[format('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=actor_id where tenant_id=%L',pg_temp.cellar(1)),format('update public.tenants set archived_at=now() where id=%L',pg_temp.cellar(1))]) q;
select is(pg_temp.run(1,61,pg_temp.again(5,pg_temp.shot(2)))->>'unitVersion','6','another photo');
select is(pg_temp.used()||' '||(select corners is null from public.storage_units),'2 true','takes the place of the first, and its corners go');
select is((select deleted_at is not null from public.member_media where media_id=pg_temp.photo(1)),true,'which nothing else uses');
select is(pg_temp.try(1,62,pg_temp.again(6,pg_temp.shot(1))),'42501 MEDIA_NOT_FOUND','a deleted photo');
select is(pg_temp.run(1,62,pg_temp.again(6,null))->>'unitVersion','7','no photo');
select is(pg_temp.used(),null,'is on it');
select is(pg_temp.run(1,63,pg_temp.again(7,pg_temp.shot(4)))->>'unitVersion','8','a last one');

-- Standing: making and changing need it, the rest doesn't.
select pg_temp.as_actor(1);
select is(public.close_membership(pg_temp.key(70))->>'deleteAccount','false','1 leaves and keeps the account');
select is(pg_temp.run(1,63,pg_temp.again(7,pg_temp.shot(4)))->>'replayed','true','a repeat still answers what was said first');
select is(pg_temp.try(1,71,c),'42501 PEOPLE_NOT_JOINED','no '||(c->>'kind')) from unnest(array[pg_temp.unit(jsonb_build_array(pg_temp.row(3))),pg_temp.again(8,null)]) c;
select is(pg_temp.run(1,72,pg_temp.arrange(8,pg_temp.move('b9',null,'[1,2,1]')))->>'kind','arrange','but bottles go in');
select is(pg_temp.try(1,73,jsonb_build_object('kind','delete_unit','unitId',pg_temp.id('rack'),'expectedVersion',8,'takesOut',2)),'PT409 STORAGE_COUNT_CHANGED','three would lose their slot');
select is(pg_temp.run(1,73,jsonb_build_object('kind','delete_unit','unitId',pg_temp.id('rack'),'expectedVersion',8,'takesOut',3))->'unitVersion','null'::jsonb,'and a unit goes');
select is((select count(*) from public.storage_units)||' '||(select count(*) from public.slot_placements)||' '||coalesce(pg_temp.used(),'none'),'0 0 none','with its slots and photo');
select is(pg_temp.past('b9'),'placed Row 2, column 1, back; left Row 2, column 1, back unit_changed; placed Row 1, column 2; left Row 1, column 2 unit_deleted','what happened in it stays');
select is((select count(*)::integer from public.physical_bottles where owner_tenant_id=pg_temp.cellar(1) and not retired),10,'and every bottle');
select is(pg_temp.try(1,74,pg_temp.arrange(8,pg_temp.move('b9',null,'[1,2,1]'))),'42501 STORAGE_NOT_FOUND','a deleted unit');

-- The most one cellar and one hour hold.
select public.join_terroir(pg_temp.key(75),'rae_0210b','Rae',true,'age-1','US',true,'membership-test-1') is not null;
insert into public.storage_units(owner_tenant_id,place_id,name,look,rows) select pg_temp.cellar(1),pg_temp.id('cellar'),'Unit '||n,'other',jsonb_build_array(pg_temp.row(1)) from generate_series(1,99) n;
select is(pg_temp.try(1,76,pg_temp.unit(jsonb_build_array(pg_temp.row(3)))),'ok','a hundredth unit');
select is(pg_temp.try(1,77,pg_temp.unit(jsonb_build_array(pg_temp.row(3)))),'PT409 STORAGE_TOO_MANY_UNITS','and no more');
delete from public.storage_units where name like 'Unit %';
update public.write_allowances set hourly=1 where action='storage_map';
select is((pg_temp.try(1,78,pg_temp.unit(jsonb_build_array(pg_temp.row(3)))) ='54000 SAFETY_SLOW_DOWN'),true,'nor more than the allowance');

-- What is not a request.
select is(pg_temp.try(1,90,c),'22023 STORAGE_REQUEST_INVALID',left(coalesce(c::text,'nothing'),90)) from (select pg_temp.unit(jsonb_build_array(pg_temp.row(3))) u,pg_temp.change('rack',1,0,jsonb_build_array(pg_temp.was(pg_temp.row(3),1))) ch,
 jsonb_build_object('kind','delete_unit','unitId',pg_temp.id('rack'),'expectedVersion',1,'takesOut',0) d,pg_temp.move('b1',null,'[1,1,1]') m) x,
 unnest(array[null,'[]','1','"arrange"','{}','{"kind":"other"}','{"kind":null}',u||'{"more":1}',u-'photo',u||'{"kind":"change_unit"}',u||'{"name":""}',u||'{"name":" Rack"}',u||'{"name":1}',u||jsonb_build_object('name',repeat('x',81)),u||'{"name":"a\nb"}',u||'{"look":"shelf"}',u||'{"look":null}',
  u||'{"placeId":"x"}',u||'{"placeId":null}',u||'{"rows":[]}',u||'{"photo":1}',u||jsonb_build_object('photo',pg_temp.shot(1)-'corners'),u||jsonb_build_object('photo',pg_temp.shot(1)||'{"mediaId":null}'),u||jsonb_build_object('photo',pg_temp.shot(1)||'{"description":""}'),
  u||jsonb_build_object('photo',pg_temp.shot(1)||'{"corners":[]}'),ch||jsonb_build_object('rows',jsonb_build_array(pg_temp.row(3))),ch-'takesOut',ch||'{"takesOut":-1}',ch||'{"takesOut":1201}',d||'{"expectedVersion":0}',d||'{"expectedVersion":1.5}',d||'{"expectedVersion":"1"}',d||'{"expectedVersion":9007199254740991}',
  d||'{"expectedVersion":99999999999999999999}',d||'{"unitId":null}',d||'{"moves":[]}',pg_temp.arrange(1,m)||'{"moves":[]}',pg_temp.arrange(1,m,m),pg_temp.arrange(1,m||'{"to":null}'),pg_temp.arrange(1,m||'{"more":1}'),pg_temp.arrange(1,m-'from'),pg_temp.arrange(1,'1'),
  pg_temp.arrange(1,m||'{"bottleId":"x"}'),pg_temp.arrange(1,pg_temp.move('b1','[1,1,1]','[1,1,1]')),pg_temp.arrange(1,m,pg_temp.move('b2',null,'[1,1,1]')),pg_temp.arrange(1,pg_temp.move('b1','[1,1,1]','[1,2,1]'),pg_temp.move('b2','[1,1,1]','[1,3,1]')),
  pg_temp.arrange(1,pg_temp.move('b1','[1,1,1]',null,'cellar')),pg_temp.arrange(1,pg_temp.move('b1',null,'[0,1,1]')),pg_temp.arrange(1,pg_temp.move('b1',null,'[1,41,1]')),pg_temp.arrange(1,pg_temp.move('b1',null,'[1,1,4]')),pg_temp.arrange(1,m||'{"to":{"row":1,"column":1}}'),
  pg_temp.arrange(1,m||'{"from":1}')]::jsonb[]) c;
select is(member_internal.storage_command_ok(c),true,'a good one: '||(c->>'kind')) from unnest(array[pg_temp.arrange(1,pg_temp.move('b1','[3,1,null]','[1,1,1]'),pg_temp.move('b2','[3,1,null]','[3,2,null]'),pg_temp.move('b3',null,'[3,2,null]')),
 pg_temp.arrange(1,pg_temp.move('b1','[1,1,1]','[1,1,1]','cellar')),pg_temp.unit(jsonb_build_array(pg_temp.row(3)),name=>repeat('x',80))]) c;
select is(pg_temp.said(format('select public.run_storage_command(%L,%L,%L)',t,k,pg_temp.unit(jsonb_build_array(pg_temp.row(3))))),'22023 STORAGE_REQUEST_INVALID','nor one without a cellar or a key') from (values(null::uuid,pg_temp.key(91)),(pg_temp.cellar(1),null)) v(t,k);
select is(pg_temp.said(format('update public.actors set disabled_at=now() where id=%L;select pg_temp.run(1,92,%L)',pg_temp.actor(1),pg_temp.unit(jsonb_build_array(pg_temp.row(3))))),'42501 SETUP_ACTOR_DISABLED','a disabled account');
select set_config('request.jwt.claims','{}',true);
select is(pg_temp.said(format('select public.run_storage_command(%L,%L,%L)',pg_temp.cellar(1),pg_temp.key(93),pg_temp.unit(jsonb_build_array(pg_temp.row(3))))),'42501 SETUP_AUTH_REQUIRED','signed out');

-- Going down stops while anything is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.storage_units) or exists(select 1 from public.slot_events) or exists(select 1 from member_internal.requests where kind='storage_map') then raise exception using errcode='55000',message='STORAGE_MAPS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','STORAGE_MAPS_DOWN_REQUIRES_NO_ROWS','the down file refuses');
delete from public.storage_units;
alter table public.slot_events disable trigger slot_events_immutable;
delete from public.slot_events;
select throws_ok($down$do $$begin
 if exists(select 1 from public.storage_units) or exists(select 1 from public.slot_events) or exists(select 1 from member_internal.requests where kind='storage_map') then raise exception using errcode='55000',message='STORAGE_MAPS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','STORAGE_MAPS_DOWN_REQUIRES_NO_ROWS','and while only an answer is kept');
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('storage_map')),1,'an answer is there');
delete from member_internal.requests where kind='storage_map';
select is((select count(*)::integer from member_internal.requests r where r.kind in ('storage_map')),0,'and none after the down file');
select * from finish();
