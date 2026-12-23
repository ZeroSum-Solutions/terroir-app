-- 0180 managing the wine list, as 0185 leaves it (wine_list_guards.test.sql has 0185's own checks). Run as postgres against the bootstrapped candidate; rollback-only.
-- Synthetic accounts and wines only. Two removals at the same moment are in the live suite
-- (src/adapters/pilot/list/wine-list-live.test.ts); this file checks that the business lock comes first.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.user_id(i integer) returns uuid language sql immutable as $$ select ('f1801000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f1802000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.user_id(i),'role','authenticated')::text,true) $$;

-- 1 owner, 2 manager, 3 server, 4 owner of another business, 5 a disabled owner, 6 an account with no access.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,email_confirmed_at)
select pg_temp.user_id(i),'authenticated','authenticated','list-'||i||'@example.test','{}','{}',now(),now(),now() from generate_series(1,6) i;

create temporary table s_ids(name text primary key,id uuid not null);
create temporary table s_results(name text primary key,r jsonb not null);
grant all on s_ids,s_results to authenticated;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select id from s_ids where name=p $$;
create function pg_temp.r(p text) returns jsonb language sql stable as $$ select r from s_results where name=p $$;
create function pg_temp.wine(p_wine text,p_year integer,p_ml integer) returns jsonb language sql immutable as $$
 select jsonb_build_object('producer','Domaine Synthétique','wine',p_wine,'vintageKind','year','vintageYear',p_year,'volumeMl',p_ml) $$;
create function pg_temp.remove(k integer,a uuid) returns jsonb language sql as $$ select public.pilot_list_remove(pg_temp.key(k),pg_temp.id('business'),pg_temp.id('venue'),a) $$;
create function pg_temp.put_back(k integer,a uuid) returns jsonb language sql as $$ select public.pilot_list_put_back(pg_temp.key(k),pg_temp.id('business'),pg_temp.id('venue'),a) $$;
create function pg_temp.replace_with(k integer,a uuid,w jsonb) returns jsonb language sql as $$ select public.pilot_list_replace(pg_temp.key(k),pg_temp.id('business'),pg_temp.id('venue'),a,w,'{"state":"new"}') $$;
create function pg_temp.page(p_view text,p_search text) returns jsonb language sql as $$ select public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('venue'),p_view,p_search,null,50) $$;
create function pg_temp.names(p jsonb) returns text[] language sql immutable as $$ select array(select w.value->>'wine' from jsonb_array_elements(p->'wines') with ordinality w order by w.ordinality) $$;
create function pg_temp.map_item(k integer,p_series integer,p_item text,p_head text,p_package uuid,p_from timestamptz) returns jsonb language sql as $$
 select public.pilot_commit_pos_mapping(pg_temp.id('business'),pg_temp.id('venue'),pg_temp.key(k),jsonb_build_object('version',1,'kind','mapping','sourceNamespace','synthetic_csv',
  'seriesId',pg_temp.key(p_series),'expectedHeadVersionId',p_head,'sourceItemId',p_item,'sourceUnit','glass',
  'effectiveFrom',to_char(p_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'packageId',p_package,'recipeNumeratorMl','150','recipeDenominatorUnits','1','evidence','Synthetic menu')) $$;
create function pg_temp.map(k integer,p_series integer,p_head text,p_package uuid,p_from timestamptz) returns jsonb language sql as $$
 select pg_temp.map_item(k,p_series,'glass-alpha',p_head,p_package,p_from) $$;

set local role authenticated;
select pg_temp.as_user(1);
insert into s_results select 'create',public.pilot_setup_create_restaurant(pg_temp.key(1),'List Bistro','Dining room','["Cellar"]');
insert into s_ids select 'business',(pg_temp.r('create')->>'businessId')::uuid;
insert into s_ids select 'venue',(pg_temp.r('create')->>'venueId')::uuid;
insert into s_ids select 'terrace',(public.pilot_setup_add_venue(pg_temp.key(2),pg_temp.id('business'),'Terrace',null)->>'venueId')::uuid;
insert into s_results select 'wines',public.pilot_setup_add_wines(pg_temp.key(3),pg_temp.id('business'),pg_temp.id('venue'),
 jsonb_build_array(pg_temp.wine('Alpha',2019,750),pg_temp.wine('Beta',2020,750),pg_temp.wine('Gamma',2021,1500),pg_temp.wine('Delta',2018,750)));
insert into s_ids select lower(w.value->>'wine'),(w.value->>'approvalId')::uuid from jsonb_array_elements(pg_temp.r('wines')->'wines') w;
insert into s_ids select lower(w.value->>'wine')||'-package',(w.value->>'packageId')::uuid from jsonb_array_elements(pg_temp.r('wines')->'wines') w;
select public.pilot_team_set_access(pg_temp.id('business'),pg_temp.id('venue'),'list-2@example.test','manager');
select public.pilot_team_set_access(pg_temp.id('business'),pg_temp.id('venue'),'list-3@example.test','server');
select public.pilot_team_set_access(pg_temp.id('business'),null,'list-5@example.test','owner');
select pg_temp.as_user(4);
insert into s_results select 'other',public.pilot_setup_create_restaurant(pg_temp.key(4),'Other Bistro','Dining room',null);
reset role;
update public.actors set disabled_at=now() where auth_user_id=pg_temp.user_id(5);
set local role authenticated;

-- Reading: every member of the venue, searched and paged. Nobody else.
select pg_temp.as_user(3);
select is(pg_temp.names(pg_temp.page('listed',null)),array['Alpha','Beta','Delta','Gamma'],'a server reads the list in order');
select is(pg_temp.page('listed',null)->>'canEdit','false','a server is told the list is read only');
select is(pg_temp.names(pg_temp.page('listed','synthetique 2019')),array['Alpha'],'a search ignores accents and matches the vintage');
select is(pg_temp.names(pg_temp.page('listed','SYNTHÉTIQUE alpha')),array['Alpha'],'an accent typed in the search matches too');
select is(pg_temp.names(pg_temp.page('listed','1500 gamma')),array['Gamma'],'a search matches the size in any order');
select is(pg_temp.page('listed','nothing here')->>'total','0','a search without a match is empty');
select is(pg_temp.names(pg_temp.page('listed','%')),array[]::text[],'a percent sign is only a character');
select is(pg_temp.names(pg_temp.page('listed',odd)),array[]::text[],'a search for '||odd||' finds nothing and runs nothing') from unnest(array['_','\','''; drop table public.pilot_wines; --','.*','{}']) odd;
select is((select array_agg(k order by k) from jsonb_object_keys(pg_temp.page('listed',null)#>'{wines,0}') k),
 array['approvalId','packageId','packageKind','producer','removedAt','replacedBy','replaces','vintageKind','vintageYear','volumeMl','wine'],'a row has exactly these fields and no cost');
insert into s_results select 'page1',public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('venue'),'listed','',null,3);
insert into s_results select 'page2',public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('venue'),'listed','',(pg_temp.r('page1')->>'nextCursor')::uuid,3);
select is(pg_temp.names(pg_temp.r('page1'))||pg_temp.names(pg_temp.r('page2')),array['Alpha','Beta','Delta','Gamma'],'two pages give every wine once');
select is(pg_temp.r('page1')->>'total','4','the first page says how many there are');
select is(pg_temp.r('page2')->'nextCursor','null'::jsonb,'the last page has no next one');
select throws_ok($$select pg_temp.page('removed',null)$$,'42501','SETUP_NOT_OWNER','only an owner reads removed wines');
select throws_ok($$select pg_temp.page('all',null)$$,'22023','SETUP_REQUEST_INVALID','an unknown view is refused');
select throws_ok($$select public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('terrace'),'listed',null,null,50)$$,'42501','LIST_DENIED','a server of one venue does not read another');
select pg_temp.as_user(4);
select throws_ok($$select pg_temp.page('listed',null)$$,'42501','LIST_DENIED','another business is refused');
select pg_temp.as_user(6);
select throws_ok($$select pg_temp.page('listed',null)$$,'42501','LIST_DENIED','an account with no access is refused');
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.page('listed',null)$$,'42501','LIST_DENIED','a disabled account is refused');
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select pg_temp.page('listed',null)$$,'42501','LIST_DENIED','no session is refused');

-- Writing: owners only.
select throws_ok($$select pg_temp.remove(10,pg_temp.id('alpha'))$$,'42501','SETUP_AUTH_REQUIRED','no session cannot remove');
select pg_temp.as_user(2);
select throws_ok($$select pg_temp.remove(10,pg_temp.id('alpha'))$$,'42501','SETUP_NOT_OWNER','a manager cannot remove');
select throws_ok($$select pg_temp.put_back(10,pg_temp.id('alpha'))$$,'42501','SETUP_NOT_OWNER','a manager cannot put back');
select throws_ok($$select pg_temp.replace_with(10,pg_temp.id('alpha'),pg_temp.wine('Alpine',2019,750))$$,'42501','SETUP_NOT_OWNER','a manager cannot replace');
select pg_temp.as_user(3);
select throws_ok($$select pg_temp.remove(10,pg_temp.id('alpha'))$$,'42501','SETUP_NOT_OWNER','a server cannot remove');
select pg_temp.as_user(4);
select throws_ok($$select pg_temp.remove(10,pg_temp.id('alpha'))$$,'42501','SETUP_NOT_OWNER','another owner cannot remove');
select throws_ok($$select public.pilot_list_remove(pg_temp.key(10),(pg_temp.r('other')->>'businessId')::uuid,(pg_temp.r('other')->>'venueId')::uuid,pg_temp.id('alpha'))$$,
 'PT409','LIST_CHANGED','an owner cannot name another business''s approval in their own venue');
select pg_temp.as_user(5);
select throws_ok($$select pg_temp.remove(10,pg_temp.id('alpha'))$$,'42501','SETUP_ACTOR_DISABLED','a disabled owner cannot remove');
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.remove(null,pg_temp.id('alpha'))$$,'22023','SETUP_REQUEST_INVALID','a missing key is refused');
select throws_ok($$select pg_temp.remove(10,null)$$,'22023','SETUP_REQUEST_INVALID','a missing approval is refused');
select throws_ok($$select public.pilot_list_remove(pg_temp.key(10),pg_temp.id('business'),pg_temp.id('terrace'),pg_temp.id('alpha'))$$,'PT409','LIST_CHANGED','an approval of another venue is refused');

-- Stock on hand, so the next steps can prove that it never moves.
insert into s_results select 'delivery',public.pilot_commit_receipt(pg_temp.id('business'),pg_temp.id('venue'),pg_temp.key(20),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic delivery','approval_id',pg_temp.id('alpha'),'package_id',pg_temp.id('alpha-package'),'package_count','6','cost',null));
select public.pilot_commit_receipt(pg_temp.id('business'),pg_temp.id('venue'),pg_temp.key(21),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic delivery','approval_id',pg_temp.id('beta'),'package_id',pg_temp.id('beta-package'),'package_count','2','cost',null));
reset role;
create function pg_temp.stock() returns text language sql as $$
 select md5(coalesce(string_agg(x.t,'|' order by x.t),'')) from (
  select to_jsonb(b)::text t from public.stock_balances b where b.owner_tenant_id=pg_temp.id('business')
  union all select to_jsonb(l)::text from public.stock_lots l where l.owner_tenant_id=pg_temp.id('business')
  union all select to_jsonb(m)::text from public.stock_movements m where m.owner_tenant_id=pg_temp.id('business')
  union all select to_jsonb(i)::text from public.receipt_lines i where i.owner_tenant_id=pg_temp.id('business')) x $$;
create temporary table s_stock as select pg_temp.stock() before,
 (select count(*) from public.pilot_wines) wines;
select isnt((select before from s_stock),md5(''),'there is stock to compare');

-- Every unfinished thing that needs the approval gets its own refusal; nothing is withdrawn.
set local role authenticated;
select pg_temp.as_user(1);
insert into s_results select 'map1',pg_temp.map(30,900,null,pg_temp.id('alpha-package'),now()-interval '2 hours');
select throws_ok($$select pg_temp.remove(11,pg_temp.id('alpha'))$$,'55000','LIST_TILL_ITEM','a wine a till item points to stays');
select throws_ok($$select pg_temp.replace_with(11,pg_temp.id('alpha'),pg_temp.wine('Alpine',2019,750))$$,'55000','LIST_TILL_ITEM','and is not replaced');
insert into s_results select 'map2',pg_temp.map(31,900,pg_temp.r('map1')->>'versionId',pg_temp.id('delta-package'),now()+interval '1 day');
select throws_ok($$select pg_temp.remove(11,pg_temp.id('alpha'))$$,'55000','LIST_TILL_ITEM','a change of till item that starts tomorrow does not free the wine today');
select throws_ok($$select pg_temp.remove(11,pg_temp.id('delta'))$$,'55000','LIST_TILL_ITEM','the wine the till item moves to is held as well');
reset role;
insert into public.pilot_receiving_cost_drafts(id,owner_tenant_id,venue_id,actor_id,revision,state,draft,submission,created_at,updated_at)
 select pg_temp.key(40),pg_temp.id('business'),pg_temp.id('venue'),a.id,1,'draft',
  jsonb_build_object('attempt',jsonb_build_object('candidate',jsonb_build_object('approvalId',pg_temp.id('beta')))),null,now(),now()
 from public.actors a where a.auth_user_id=pg_temp.user_id(2);
insert into public.agent_proposals(id,scope_kind,owner_tenant_id,tenant_kind,venue_id,kind,proposer,agent_role,created_by_actor_id,created_by_auth_user_id,operation_key,binding,basis,digest,created_at)
 select pg_temp.key(41),'venue',pg_temp.id('business'),'business',pg_temp.id('venue'),'receive.commit','agent','receiving_agent',a.id,a.auth_user_id,pg_temp.key(42),
  jsonb_build_object('approval_id',pg_temp.id('gamma')),'{}',repeat('a',64),now() from public.actors a where a.auth_user_id=pg_temp.user_id(2);
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.remove(11,pg_temp.id('beta'))$$,'55000','LIST_DELIVERY_OPEN','an unfinished delivery holds the wine');
select throws_ok($$select pg_temp.remove(11,pg_temp.id('gamma'))$$,'55000','LIST_DELIVERY_WAITING','a proposed delivery holds the wine');
select is(pg_temp.page('listed',null)->>'total','4','refused removals leave the list as it was');
reset role;
update public.pilot_receiving_cost_drafts set state='abandoned' where id=pg_temp.key(40);
update public.agent_proposals set status='rejected',decided_at=now() where id=pg_temp.key(41);
set local role authenticated;
select pg_temp.as_user(1);

-- Remove, replay and a stale page.
insert into s_results select 'remove',pg_temp.remove(12,pg_temp.id('beta'));
select is(pg_temp.r('remove')#>>'{wine,wine}','Beta','removing answers with the wine');
select is(pg_temp.remove(12,pg_temp.id('beta')),pg_temp.r('remove')||'{"replayed":true}'::jsonb,'the same request gives the same answer');
select throws_ok($$select pg_temp.remove(12,pg_temp.id('gamma'))$$,'23505','SETUP_KEY_CONFLICT','a used key with another wine is refused');
select throws_ok($$select pg_temp.remove(13,pg_temp.id('beta'))$$,'PT409','LIST_CHANGED','a second removal is refused');
select is(pg_temp.names(pg_temp.page('listed',null)),array['Alpha','Delta','Gamma'],'a removed wine leaves the list');
select is(pg_temp.names(pg_temp.page('removed',null)),array['Beta'],'and is in the removed view');
select ok(pg_temp.page('removed',null)#>>'{wines,0,removedAt}' is not null,'with the time it was removed');
select throws_ok($$select public.pilot_commit_receipt(pg_temp.id('business'),pg_temp.id('venue'),pg_temp.key(22),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic delivery','approval_id',pg_temp.id('beta'),'package_id',pg_temp.id('beta-package'),'package_count','1','cost',null))$$,'22023','STOCK_APPROVAL_UNAVAILABLE','a removed wine cannot be received');
reset role;
select is(pg_temp.stock(),(select before from s_stock),'removing moves no stock');
select is((select count(*)::integer from public.pilot_catalog_approvals where package_id=pg_temp.id('beta-package') and withdrawn_at is not null and withdrawn_by=pg_temp.user_id(1)),1,'one withdrawal, by the owner');
set local role authenticated;
select pg_temp.as_user(1);

-- Put back: a new approval of the same package, receivable again.
select throws_ok($$select pg_temp.put_back(14,pg_temp.id('alpha'))$$,'PT409','LIST_CHANGED','a wine on the list cannot be put back');
insert into s_results select 'back',pg_temp.put_back(15,pg_temp.id('beta'));
select isnt(pg_temp.r('back')->>'approvalId',pg_temp.id('beta')::text,'putting back makes a new approval');
select is(pg_temp.r('back')#>>'{wine,packageId}',pg_temp.id('beta-package')::text,'of the same bottle');
select is((pg_temp.put_back(15,pg_temp.id('beta'))->>'replayed')::boolean,true,'putting back replays');
select throws_ok($$select pg_temp.put_back(16,pg_temp.id('beta'))$$,'PT409','LIST_CHANGED','an older approval cannot be put back');
select lives_ok($$select public.pilot_commit_receipt(pg_temp.id('business'),pg_temp.id('venue'),pg_temp.key(23),jsonb_build_object('version',1,'kind','receive',
 'source_ref','Synthetic delivery','approval_id',(pg_temp.r('back')->>'approvalId')::uuid,'package_id',pg_temp.id('beta-package'),'package_count','1','cost',null))$$,'a wine put back can be received');
reset role;
update s_stock set before=pg_temp.stock();
set local role authenticated;
select pg_temp.as_user(1);

-- Replace: the old one off, the corrected one on, and the link kept.
select throws_ok($$select pg_temp.replace_with(17,(pg_temp.r('back')->>'approvalId')::uuid,'{"producer":"domaine  SYNTHÉTIQUE","wine":"BETA","vintageKind":"year","vintageYear":2020,"volumeMl":750}')$$,
 '22023','LIST_SAME_WINE','capitals and spaces are not another wine');
select throws_ok($$select pg_temp.replace_with(17,(pg_temp.r('back')->>'approvalId')::uuid,'{"producer":"P"}')$$,'22023','SETUP_REQUEST_INVALID','an incomplete wine is refused');
select throws_ok($$select pg_temp.replace_with(17,pg_temp.id('beta'),pg_temp.wine('Better',2020,750))$$,'PT409','LIST_CHANGED','a stale approval cannot be replaced');
insert into s_results select 'replace',pg_temp.replace_with(18,(pg_temp.r('back')->>'approvalId')::uuid,pg_temp.wine('Better',2020,750));
select is(pg_temp.r('replace')#>>'{replaced,wine}','Beta','the answer names the old wine');
select is(pg_temp.r('replace')->>'outcome','added','and says the new one was added');
select is((pg_temp.replace_with(18,(pg_temp.r('back')->>'approvalId')::uuid,pg_temp.wine('Better',2020,750))->>'replayed')::boolean,true,'replacing replays');
select is(pg_temp.names(pg_temp.page('listed',null)),array['Alpha','Better','Delta','Gamma'],'the corrected wine is on the list');
select is(pg_temp.page('listed','better')#>>'{wines,0,replaces,wine}','Beta','an owner sees what it replaced');
select is(pg_temp.page('removed',null)#>>'{wines,0,replacedBy,wine}','Better','and what the old one became');
-- What was replaced is for owners: another reader gets the same row without it.
select pg_temp.as_user(3);
select is(pg_temp.names(pg_temp.page('listed','better')),array['Better'],'a server reads the corrected wine');
select is(pg_temp.page('listed','better')#>'{wines,0,replaces}','null'::jsonb,'but not what it replaced');
select pg_temp.as_user(1);
-- Replacing with a wine already on the list is refused and changes nothing.
select throws_ok($$select pg_temp.replace_with(19,(pg_temp.r('replace')->>'approvalId')::uuid,pg_temp.wine('Gamma',2021,1500))$$,'PT409','LIST_TARGET_EXISTS','a wine already listed is not replaced into');
select is(pg_temp.names(pg_temp.page('listed',null)),array['Alpha','Better','Delta','Gamma'],'and both stay as they were');
reset role;
select is(pg_temp.stock(),(select before from s_stock),'replacing moves no stock and changes no name on a receipt');
select is((select count(*) from public.pilot_wines),(select wines+1 from s_stock),'one wine row was added and none was renamed away');
select is((select count(*)::integer from public.pilot_wines w join public.pilot_releases r on r.wine_id=w.id join public.pilot_packages k on k.release_id=r.id
 where k.id=pg_temp.id('beta-package') and w.name='Beta'),1,'the old wine keeps its name');
select throws_ok($$update public.pilot_list_replacements set created_at=now()$$,'23514','STOCK_HISTORY_IMMUTABLE','the record of a replacement cannot be changed');
select throws_ok($$delete from public.pilot_list_replacements$$,'23514','STOCK_HISTORY_IMMUTABLE','or deleted');

-- One order for wines with one name: vintage, then size. A page of one row crosses every tie.
set local role authenticated;
select pg_temp.as_user(1);
insert into s_results select 'more',public.pilot_setup_add_wines(pg_temp.key(50),pg_temp.id('business'),pg_temp.id('venue'),
 jsonb_build_array(pg_temp.wine('Epsilon',2021,750),pg_temp.wine('Epsilon',2019,1500),pg_temp.wine('Epsilon',2019,750)));
insert into s_ids select 'epsilon',(pg_temp.r('more')#>>'{wines,0,approvalId}')::uuid;
insert into s_results select 'tie1',public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('venue'),'listed','epsilon',null,1);
insert into s_results select 'tie2',public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('venue'),'listed','epsilon',(pg_temp.r('tie1')->>'nextCursor')::uuid,1);
insert into s_results select 'tie3',public.pilot_read_wine_list(pg_temp.id('business'),pg_temp.id('venue'),'listed','epsilon',(pg_temp.r('tie2')->>'nextCursor')::uuid,1);
select is((select array_agg((pg_temp.r(n)#>>'{wines,0,vintageYear}')||'/'||(pg_temp.r(n)#>>'{wines,0,volumeMl}') order by n) from unnest(array['tie1','tie2','tie3']) n),
 array['2019/750','2019/1500','2021/750'],'wines with one name are ordered by vintage and size, one page after another');
select is(pg_temp.r('tie3')->'nextCursor','null'::jsonb,'and the last of them ends the list');

-- A till item that has pointed to another wine for an hour no longer holds its first one.
insert into s_results select 'other1',pg_temp.map_item(51,910,'glass-gamma',null,pg_temp.id('gamma-package'),now()-interval '2 hours');
select throws_ok($$select pg_temp.remove(53,pg_temp.id('gamma'))$$,'55000','LIST_TILL_ITEM','the till item holds the wine');
insert into s_results select 'other2',pg_temp.map_item(52,910,'glass-gamma',pg_temp.r('other1')->>'versionId',pg_temp.id('alpha-package'),now()-interval '1 hour');
select is(pg_temp.remove(53,pg_temp.id('gamma'))#>>'{wine,wine}','Gamma','an earlier version of a till item holds nothing');

-- A delivery ready to be recorded, and the proposal to record it, name the approval in the frozen submission. Capitals do not hide it.
reset role;
insert into public.pilot_receiving_cost_drafts(id,owner_tenant_id,venue_id,actor_id,revision,state,draft,submission,created_at,updated_at)
 select pg_temp.key(54),pg_temp.id('business'),pg_temp.id('venue'),a.id,1,'prepared','{}',jsonb_build_object('approvalId',upper(pg_temp.id('epsilon')::text)),now(),now()
 from public.actors a where a.auth_user_id=pg_temp.user_id(2);
set local role authenticated;
select throws_ok($$select pg_temp.remove(55,pg_temp.id('epsilon'))$$,'55000','LIST_DELIVERY_OPEN','a delivery ready to be recorded holds the wine');
reset role;
insert into public.agent_proposals(id,scope_kind,owner_tenant_id,tenant_kind,venue_id,kind,proposer,agent_role,created_by_actor_id,created_by_auth_user_id,operation_key,binding,basis,digest,cost_draft_id,cost_draft_revision,created_at)
 select pg_temp.key(56),'venue',pg_temp.id('business'),'business',pg_temp.id('venue'),'receive.commit_prepared_cost','agent','receiving_agent',a.id,a.auth_user_id,pg_temp.key(57),
  jsonb_build_object('submission',jsonb_build_object('approvalId',upper(pg_temp.id('epsilon')::text))),'{}',repeat('b',64),pg_temp.key(54),1,now()
 from public.actors a where a.auth_user_id=pg_temp.user_id(2);
set local role authenticated;
select throws_ok($$select pg_temp.remove(55,pg_temp.id('epsilon'))$$,'55000','LIST_DELIVERY_WAITING','a proposal to record it holds the wine as well');
reset role;
update public.agent_proposals set status='rejected',decided_at=now() where id=pg_temp.key(56);
update public.pilot_receiving_cost_drafts set state='abandoned',submission=null where id=pg_temp.key(54);
set local role authenticated;
select lives_ok($$select pg_temp.remove(55,pg_temp.id('epsilon'))$$,'once both are closed the wine can be removed');
reset role;

-- Tables and helpers are out of reach.
select ok((select c.relrowsecurity from pg_class c where c.oid=t::regclass) and not exists(select 1 from pg_policy where polrelid=t::regclass),t||' has row security and no policy')
 from unnest(array['public.pilot_list_requests','public.pilot_list_replacements']) t;
select ok(not has_table_privilege(who,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),who||' has no access to '||t)
 from unnest(array['anon','authenticated','service_role']) who,unnest(array['public.pilot_list_requests','public.pilot_list_replacements']) t;
select ok(not has_schema_privilege(who,'list_internal','USAGE,CREATE'),who||' does not reach the helpers') from unnest(array['anon','authenticated','service_role']) who;
select cmp_ok((select count(*) from pg_proc p where p.pronamespace='list_internal'::regnamespace),'>=',8::bigint,'the helpers are there to be checked');
select is((select array_agg(p.oid::regprocedure::text) from pg_proc p where p.pronamespace='list_internal'::regnamespace
 and (not coalesce(p.proconfig,'{}')@>array['search_path=""'] or pg_get_userbyid(p.proowner)<>current_user
  or has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE') or has_function_privilege('service_role',p.oid,'EXECUTE'))),
 null::text[],'every helper has an empty search path, one owner and no caller from outside');
select ok(p.prosecdef and coalesce(p.proconfig,'{}')@>array['search_path=""'] and pg_get_userbyid(p.proowner)=current_user
  and has_function_privilege('authenticated',p.oid,'EXECUTE') and not has_function_privilege('anon',p.oid,'EXECUTE') and not has_function_privilege('service_role',p.oid,'EXECUTE'),
 f||' runs as its owner with an empty search path, for signed-in people only')
 from unnest(array['public.pilot_list_remove(uuid,uuid,uuid,uuid)','public.pilot_list_put_back(uuid,uuid,uuid,uuid)','public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb,jsonb)',
  'public.pilot_read_wine_list(uuid,uuid,text,text,uuid,integer)']) f join pg_proc p on p.oid=f::regprocedure;

-- The lock order is the one receiving uses. Comments are taken out first, and a step that is missing fails.
create function pg_temp.source(f text) returns text language sql stable as $$ select regexp_replace(prosrc,'[-]{2}[^\n]*','','g') from pg_proc where oid=f::regprocedure $$;
select ok(pg_temp.source('list_internal.begin_write(text,uuid,uuid,uuid,jsonb)')
 ~ 'setup_internal\.serialize_caller\(.*scope_internal\.grant_membership_gate\(false\).*setup_internal\.owner_actor\(.*list_internal\.replay\(.*setup_internal\.lock_business\(.*public\.venues .*for share',
 'the caller, the grant gate, the owner, the replay, the business and then the venue');
select ok(pg_temp.source(f) ~ ('list_internal\.begin_write\(.*list_internal\.'||helper||'\(.*list_internal\.refuse_open_use\(.*set withdrawn_at='),f||' locks the approval and checks its use before it withdraws it')
 from (values ('public.pilot_list_remove(uuid,uuid,uuid,uuid)','lock_listed'),('public.pilot_list_replace(uuid,uuid,uuid,uuid,jsonb,jsonb)','lock_listed_on')) c(f,helper);

-- The guards of supabase/migrations/down/0180_wine_list_management.down.sql, word for word: a check that needs no
-- database (scripts/db/sql-suites.test.mjs) compares them with the file.
select throws_ok($down$
do $$begin
 if to_regclass('public.pilot_wine_prices') is not null then
 raise exception using errcode='55000',message='WINE_LIST_DOWN_REQUIRES_DOWN_0181';end if;
end $$;
$down$,'55000','WINE_LIST_DOWN_REQUIRES_DOWN_0181','the list does not go while prices use it');
select throws_ok($down$
do $$begin
 if exists(select 1 from public.pilot_list_replacements) or exists(select 1 from public.pilot_list_requests) then
 raise exception using errcode='55000',message='WINE_LIST_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
$down$,'55000','WINE_LIST_DOWN_REQUIRES_NO_ROWS','the down migration never deletes the record of a replacement or a stored answer');

-- Each half of a row guard on its own. The changes and the guard run in one inner step that is always undone, so
-- nothing is deleted; NOT_REFUSED means the guard let the down file go on.
create function pg_temp.guard_after(p_setup text,p_guard text) returns text language plpgsql as $$
begin
 begin execute p_setup;execute p_guard;raise exception 'NOT_REFUSED';
 exception when others then return sqlerrm;end;
end $$;
select is(pg_temp.guard_after(c.setup,$guard$do $$begin
 if exists(select 1 from public.pilot_list_replacements) or exists(select 1 from public.pilot_list_requests) then
 raise exception using errcode='55000',message='WINE_LIST_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$guard$),c.answer,c.label) from (values
 ('alter table public.pilot_list_replacements disable trigger user;delete from public.pilot_list_replacements;delete from public.pilot_list_requests where kind<>''remove''','WINE_LIST_DOWN_REQUIRES_NO_ROWS','a stored removal alone is enough to refuse'),
 ('delete from public.pilot_list_requests','WINE_LIST_DOWN_REQUIRES_NO_ROWS','and so is the record of a replacement'),
 ('alter table public.pilot_list_replacements disable trigger user;delete from public.pilot_list_replacements;delete from public.pilot_list_requests','NOT_REFUSED','without both the way back is open')) c(setup,answer,label);

select * from finish();
