-- 0209: links from people's own wines to wine pages. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Fixture 0154: 1 serves at venue A1 and has a cellar of their
-- own; 2, 3 and 4 only see the stock there; 5 has no grant. Packages 1 to 3 are one wine: vintage unknown, non-vintage, 2020.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0154_physical_stock.sql

create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f2092000',i) $$;
create function pg_temp.pack(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1537300',i) $$;
create function pg_temp.biz() returns uuid language sql immutable as $$ select pg_temp.uid('f1534000',1) $$;
create function pg_temp.a1() returns uuid language sql immutable as $$ select pg_temp.uid('f1535000',1) $$;
create function pg_temp.cellar(i integer) returns uuid language sql immutable as $$ select pg_temp.uid('f1544000',i) $$;
create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid('f1531000',i),'role','authenticated')::text,true) $$;
create function pg_temp.command(k text,tenant uuid,venue uuid,package uuid,wine uuid) returns jsonb language sql as $$
 select jsonb_build_object('kind',k,'owner',jsonb_build_object('tenantId',tenant,'venueId',venue),'packageId',package,'wineId',wine) $$;
create function pg_temp.link(who integer,k integer,tenant uuid,venue uuid,package uuid,wine uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.as_actor(who);return public.link_own_wine(pg_temp.key(k),pg_temp.command('link',tenant,venue,package,wine));end $$;
create function pg_temp.unlink(who integer,k integer,tenant uuid,venue uuid,package uuid,wine uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.as_actor(who);return public.unlink_own_wine(pg_temp.key(k),pg_temp.command('unlink',tenant,venue,package,wine));end $$;
create function pg_temp.mine(who integer,q jsonb default '{}') returns jsonb language plpgsql as $$
begin perform pg_temp.as_actor(who);return public.read_my_wines('{"view":"mine"}'::jsonb||q);end $$;
-- Each wine of an answer: its place, its name, its vintage, and + when it may be linked.
create function pg_temp.rows(p jsonb) returns text language sql as $$ select string_agg(coalesce(w->>'venueName','own')||' '||(w->>'name')||' '||coalesce(w->>'vintage','?')||case when (w->>'canLink')::boolean then '+' else '' end,', ' order by o)
 from jsonb_array_elements(p->'wines') with ordinality x(w,o) $$;
-- "ok" or the refusal.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;

-- 2 has a cellar too. 1 records a bottle in theirs, and 2 one in theirs.
insert into public.tenants(id,kind,name) values(pg_temp.cellar(2),'personal','Synthetic second cellar');
insert into public.personal_contexts(id,owner_actor_id) values(pg_temp.cellar(2),pg_temp.uid('f1532000',2));
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_manage_collection,granted_by_actor_id)
 values(pg_temp.uid('f1546000',2),pg_temp.uid('f1532000',2),pg_temp.cellar(2),'personal','personal','owner',true,pg_temp.uid('f1532000',2));
create function pg_temp.record(who integer,k integer,p_name text,p_year integer) returns uuid language plpgsql as $$
begin perform pg_temp.as_actor(who);return (public.pilot_commit_collection(pg_temp.cellar(who),null,pg_temp.key(k),jsonb_build_object('version',1,'kind','identity','producerName','Own producer','wineName',p_name,
 'vintageKind','year','vintageYear',p_year,'volumeMl',750,'sourceRef','Made up','rights','owner-created','consent',true,'consentVersion','collection-v1'))->>'packageId')::uuid;end $$;
create temporary table s_id(what text primary key,id uuid);
create function pg_temp.id(p_what text) returns uuid language sql as $$ select s.id from s_id s where s.what=p_what $$;
insert into s_id values('bottle',pg_temp.record(1,1,'Hill',2020)),('theirs',pg_temp.record(2,2,'Hill',2020));

-- Two pages as a member added them; Hill has 2020 and a non-vintage. Wine pages stay switched off: a link needs no switch.
insert into member_internal.accounts(account_id) values(pg_temp.uid('f1531000',5));
select pg_temp.as_actor(5);
insert into s_id select 'member',(public.join_terroir(pg_temp.key(3),'eva_0209','Eva',true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
insert into public.wine_pages(wine_id,added_by,producer,name) select pg_temp.uid('f2093000',i),pg_temp.id('member'),'Zz Suite Estate',n from (values(1,'Hill'),(2,'Valley'),(3,'Old Hill')) v(i,n);
insert into s_id values('hill',pg_temp.uid('f2093000',1)),('valley',pg_temp.uid('f2093000',2)),('old',pg_temp.uid('f2093000',3));
insert into public.wine_page_editions(edition_id,wine_id,year) values(pg_temp.uid('f2094000',1),pg_temp.id('hill'),2020),(pg_temp.uid('f2094000',2),pg_temp.id('hill'),null);

-- Rights.
select is((select string_agg(r||':'||p,' ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete']) p
 where has_table_privilege(r,'public.wine_page_links',p)),null,'nobody reads or writes the table');
select ok((select relrowsecurity from pg_class where oid='public.wine_page_links'::regclass),'row security is on');
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('link_own_wine','unlink_own_wine','read_my_wines') and has_function_privilege(r,p.oid,'execute')),'authenticated link_own_wine, authenticated read_my_wines, authenticated unlink_own_wine','only signed-in people');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and nobody the inner ones');

-- What waits for a link.
select is(pg_temp.rows(pg_temp.mine(1)),'own Hill 2020+, Stock A1 Synthetic wine ?+, Stock A1 Synthetic wine non_vintage+, Stock A1 Synthetic wine 2020+','one''s own cellar and the restaurant one serves at');
select is(pg_temp.rows(pg_temp.mine(2)),'own Hill 2020+','who only sees the stock may not link it, so it is not on their list');
select is(pg_temp.mine(5),'{"wines":[],"next":null}','nobody else has any');
select is(pg_temp.mine(1)#>'{wines,0}',jsonb_build_object('owner',jsonb_build_object('tenantId',pg_temp.cellar(1),'venueId',null),'packageId',pg_temp.id('bottle'),'venueName',null,'producer','Own producer','name','Hill',
 'vintage',2020,'volumeMl',750,'wine',null,'canLink',true),'one whole wine');

-- One page for a restaurant's wine and a private bottle.
create temporary table s_answer(what text primary key,j jsonb);
insert into s_answer values('restaurant',pg_temp.link(1,10,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('hill'))),('private',pg_temp.link(1,11,pg_temp.cellar(1),null,pg_temp.id('bottle'),pg_temp.id('hill')));
select is((select j from s_answer where what='restaurant'),jsonb_build_object('version',1,'operationKey',pg_temp.key(10),'replayed',false,'kind','link','outcome','linked','packageId',pg_temp.pack(3),
 'wine',jsonb_build_object('wineId',pg_temp.id('hill'),'editionId',pg_temp.uid('f2094000',1))),'the whole answer, with ids and no name');
select is((select j->'wine' from s_answer where what='private'),(select j->'wine' from s_answer where what='restaurant'),'the private bottle is the same wine and vintage');
select is(pg_temp.rows(pg_temp.mine(1,jsonb_build_object('id',pg_temp.id('hill')))),'own Hill 2020+, Stock A1 Synthetic wine 2020+','both are on that page for who has both');
select is(pg_temp.rows(pg_temp.mine(3,jsonb_build_object('id',pg_temp.id('hill')))),'Stock A1 Synthetic wine 2020','a colleague sees the restaurant''s, cannot change it, and sees no private bottle');
select is(pg_temp.rows(pg_temp.mine(5,q)),null,'another account sees no link: '||q::text) from unnest(array[jsonb_build_object('id',pg_temp.id('hill')),'{"linked":"yes"}'::jsonb,'{}'::jsonb]) q;
select is(pg_temp.rows(pg_temp.mine(1)),'Stock A1 Synthetic wine ?+, Stock A1 Synthetic wine non_vintage+','neither waits any more');
select is(pg_temp.link(1,10,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('hill')),(select j||'{"replayed":true}' from s_answer where what='restaurant'),'the same key answers the same');
select is(pg_temp.said($$select pg_temp.link(1,10,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('valley'))$$),'23505 WINES_KEY_CONFLICT','another command under it is refused');
select is(pg_temp.said($$select pg_temp.unlink(1,10,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('hill'))$$),'23505 WINES_KEY_CONFLICT','and so is taking it back under it');
select is(pg_temp.link(1,12,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('hill'))->>'outcome','unchanged','linking again changes nothing');
select is((select count(*)::integer from public.wine_page_links where linked_by=pg_temp.uid('f1532000',1) and stands),2,'a link keeps who made it');

-- The vintage is looked up each time.
select is(pg_temp.link(1,13,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(2),pg_temp.id('hill'))#>>'{wine,editionId}',pg_temp.uid('f2094000',2)::text,'a non-vintage is the page''s non-vintage');
select is(pg_temp.link(1,14,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(1),pg_temp.id('hill'))#>'{wine,editionId}','null','a wine without a known vintage has none');
select is(pg_temp.link(1,15,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('valley'))->'wine',jsonb_build_object('wineId',pg_temp.id('valley'),'editionId',null),'another page takes over, and lacks that vintage');
insert into public.wine_page_editions(edition_id,wine_id,year) values(pg_temp.uid('f2094000',3),pg_temp.id('valley'),2020);
select is(pg_temp.mine(1,jsonb_build_object('id',pg_temp.id('valley')))#>'{wines,0,wine}',jsonb_build_object('wineId',pg_temp.id('valley'),'editionId',pg_temp.uid('f2094000',3)),'until somebody adds it');
select is((select count(*)::integer from public.wine_page_links where release_id=pg_temp.uid('f1537200',3)),1,'one link for each owner and wine');

-- Taking one back.
select is(pg_temp.unlink(1,20,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('hill')),jsonb_build_object('version',1,'operationKey',pg_temp.key(20),'replayed',false,'kind','unlink','outcome','unchanged',
 'packageId',pg_temp.pack(3)),'an old list does not take back a newer link');
select is(pg_temp.unlink(1,21,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('valley'))->>'outcome','unlinked','the link that stands goes');
select is(pg_temp.unlink(1,21,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('valley')),jsonb_build_object('version',1,'operationKey',pg_temp.key(21),'replayed',true,'kind','unlink','outcome','unlinked',
 'packageId',pg_temp.pack(3)),'a repeat says so again');
select is(pg_temp.unlink(1,22,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.key(999))->>'outcome','unchanged','an unknown page is no refusal');
select is((select stands::text||' '||(linked_by=pg_temp.uid('f1532000',1))::text from public.wine_page_links where release_id=pg_temp.uid('f1537200',3)),'false true','the row stays, and says that it does not stand');
select is(pg_temp.link(1,23,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('hill'))->>'outcome','linked','and can stand again');
select is(pg_temp.unlink(1,21,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('valley'))->>'replayed','true','the old answer again');
select is((select stands::text||' '||(wine_id=pg_temp.id('hill'))::text from public.wine_page_links where release_id=pg_temp.uid('f1537200',3)),'true true','and a repeat takes nothing back');

-- Whose wine it is. One answer for every no. The other venue sells the wine too, so only the grant says no there.
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by) values(pg_temp.uid('f1537400',9),pg_temp.pack(3),pg_temp.biz(),pg_temp.uid('f1535000',2),'synthetic','Made up',pg_temp.uid('f1531000',1));
select is(pg_temp.said(format('select pg_temp.%s(%s,%s,%L,%L,%L,%L)',f,who,30+n,tenant,venue,package,pg_temp.id('hill'))),'42501 WINES_OWN_NOT_FOUND',f||': '||why)
from unnest(array['link','unlink']) f,(values(1,2,pg_temp.cellar(1),null::uuid,pg_temp.id('bottle'),'somebody else''s cellar'),(2,1,pg_temp.cellar(1),null,pg_temp.id('theirs'),'somebody else''s bottle in one''s own'),
 (3,2,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),'the stock may be seen and not served'),(4,5,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),'no grant'),(5,1,pg_temp.biz(),pg_temp.uid('f1535000',2),pg_temp.pack(3),'another venue'),
 (6,1,pg_temp.biz(),null,pg_temp.pack(3),'a business without a venue'),(7,1,pg_temp.cellar(1),pg_temp.a1(),pg_temp.id('bottle'),'a cellar with a venue'),(8,1,pg_temp.biz(),pg_temp.a1(),pg_temp.id('bottle'),'a private bottle as the restaurant''s'),
 (9,1,pg_temp.biz(),pg_temp.a1(),pg_temp.key(999),'no such wine')) v(n,who,tenant,venue,package,why);
delete from public.pilot_catalog_approvals where id=pg_temp.uid('f1537400',9);
select is(pg_temp.said($$select pg_temp.link(1,39,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.key(999))$$),'42501 WINES_NOT_FOUND','no such page');
select is(pg_temp.said(format('update public.scope_grants set %s where id=%L;select pg_temp.link(1,40,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id(''hill''));',c,pg_temp.uid('f1536000',1))),'42501 WINES_OWN_NOT_FOUND','needs both rights: '||c)
from unnest(array['can_service=false','can_view_catalog=false,view_cost=false','revoked_at=now(),revoked_by_actor_id=actor_id']) c;
select is(pg_temp.said(format('update public.pilot_catalog_approvals set %s where id=%L;select pg_temp.link(1,41,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id(''hill''));',c,pg_temp.uid('f1537400',3))),'42501 WINES_OWN_NOT_FOUND','needs an approval in force: '||c)
from unnest(array['effective_from=current_date+1','effective_from=current_date-2,effective_to=current_date-1','withdrawn_at=now(),withdrawn_by=approved_by']) c;
select is((select count(*)::integer from member_internal.requests where request_key in (select pg_temp.key(i) from generate_series(31,42) i)),0,'a refusal keeps no answer');
select is((select count(*)::integer from public.wine_page_links where release_id::text like 'f1537200-%' and (not stands or wine_id<>pg_temp.id('hill'))),0,'and changes no link');

-- Service and sight can come from two grants.
insert into public.scope_grants(id,actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,granted_by_actor_id)
 values(pg_temp.uid('f1546000',9),pg_temp.uid('f1532000',4),pg_temp.biz(),'business','business_all','staff',true,pg_temp.uid('f1532000',1));
select is(pg_temp.link(4,43,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('hill'))->>'outcome','unchanged','one grant to see and one to serve are enough');
select is(pg_temp.rows(pg_temp.mine(4,jsonb_build_object('id',pg_temp.id('hill')))),'Stock A1 Synthetic wine ?+, Stock A1 Synthetic wine non_vintage+, Stock A1 Synthetic wine 2020+','and the list says the same');

-- An approval that ends takes the wine off the list; the link waits.
update public.pilot_catalog_approvals set effective_from=current_date-2,effective_to=current_date-1 where id=pg_temp.uid('f1537400',1);
select is(pg_temp.rows(pg_temp.mine(1,'{"linked":"yes"}')),'own Hill 2020+, Stock A1 Synthetic wine non_vintage+, Stock A1 Synthetic wine 2020+','a wine that the restaurant no longer sells is not shown');
select is((select count(*)::integer from member_internal.linked_releases(pg_temp.biz(),pg_temp.id('hill'))),3,'its link is kept');

-- Merged and hidden pages.
select is(pg_temp.link(2,50,pg_temp.cellar(2),null,pg_temp.id('theirs'),pg_temp.id('old'))->>'outcome','linked','a link to a page');
update public.wine_pages set merged_into=pg_temp.id('hill') where wine_id=pg_temp.id('old');
select is(pg_temp.mine(2,jsonb_build_object('id',pg_temp.id(w)))#>'{wines,0,wine}',jsonb_build_object('wineId',pg_temp.id('hill'),'editionId',pg_temp.uid('f2094000',1)),'it follows a merge: '||w) from unnest(array['hill','old']) w;
select is(pg_temp.link(2,51,pg_temp.cellar(2),null,pg_temp.id('theirs'),pg_temp.id('hill'))->>'outcome','unchanged','which is the same link');
select is((select l::text from member_internal.linked_wine(pg_temp.cellar(2),(select release_id from public.pilot_packages where id=pg_temp.id('theirs'))) l),format('(%s,%s)',pg_temp.id('hill'),pg_temp.uid('f2094000',1)),'other lanes get the same');
create function pg_temp.hide() returns void language plpgsql as $$ begin
 insert into public.moderator_grants(actor_id) values(pg_temp.uid('f1532000',3));update public.surface_switches set is_on=true where kind in ('wine_page','report');
 insert into member_internal.accounts(account_id) values(pg_temp.uid('f1531000',3)),(pg_temp.uid('f1531000',4));
 perform pg_temp.as_actor(3);perform public.join_terroir(pg_temp.key(60),'mia_0209','Mia',true,'age-1','US',true,'membership-test-1');
 perform pg_temp.as_actor(4);perform public.join_terroir(pg_temp.key(61),'ben_0209','Ben',true,'age-1','US',true,'membership-test-1');
 perform public.report_content(pg_temp.key(62),'wine_page',pg_temp.id('hill'),'false_wine',null);
 perform pg_temp.as_actor(3);perform public.decide_case(pg_temp.key(63),'wine_page',pg_temp.id('hill'),'hide','false_wine',null,'Made up',1,0,0);
end $$;
select pg_temp.hide();
select is(pg_temp.mine(2,jsonb_build_object('id',pg_temp.id('hill'))),'{"wines":[],"next":null}','a hidden page has no list');
select is(pg_temp.rows(pg_temp.mine(2,'{"linked":"yes"}')),null,'and no link to it is shown');
select is(pg_temp.rows(pg_temp.mine(2)),'own Hill 2020+','so the wine waits for another');
select is((select count(*)::integer from member_internal.linked_releases(pg_temp.biz(),pg_temp.id('hill'))),0,'other lanes get none either');
select is(pg_temp.said($$select pg_temp.link(2,52,pg_temp.cellar(2),null,pg_temp.id('theirs'),pg_temp.id('old'))$$),'42501 WINES_NOT_FOUND','nobody links to it');
select is(pg_temp.unlink(2,53,pg_temp.cellar(2),null,pg_temp.id('theirs'),pg_temp.id('hill'))->>'outcome','unlinked','one''s own link to it can be taken back');

-- Who leaves and keeps the account keeps the links and their keys.
select pg_temp.as_actor(4);
select is(public.close_membership(pg_temp.key(70))->>'deleteAccount','false','4 leaves and keeps the account');
select is(pg_temp.link(4,43,pg_temp.biz(),pg_temp.a1(),pg_temp.pack(3),pg_temp.id('hill'))->>'replayed','true','a repeat still answers what was said first');
select is((select count(*)::integer from public.wine_page_links where owner_tenant_id=pg_temp.biz() and stands),3,'and the restaurant''s links stand');

-- A long list, in parts.
select count(pg_temp.record(1,1000+i,'Row '||lpad(((i+1)/2)::text,3,'0'),2000)) from generate_series(1,104) i;
create temporary table s_page(n integer,j jsonb);
do $$declare q jsonb:='{}';a jsonb;begin for i in 1..5 loop a:=pg_temp.mine(1,q);insert into s_page values(i,a);exit when a->>'next' is null;q:=jsonb_build_object('cursor',a->>'next');end loop;end $$;
select is((select string_agg(jsonb_array_length(j->'wines')::text,' ' order by n) from s_page),'50 50 7','fifty at a time');
select is((select a.j#>>'{wines,-1,name}'=b.j#>>'{wines,0,name}' from s_page a join s_page b on b.n=a.n+1 where a.n=1),true,'two wines of one name can stand on either side of a cut');
select is((select count(distinct w->>'packageId')||' '||count(*) from s_page,jsonb_array_elements(j->'wines') w),'107 107','each once');
select is(pg_temp.said(format('select pg_temp.mine(2,jsonb_build_object(''cursor'',%L))',(select j->>'next' from s_page where n=1))),'22023 WINES_REQUEST_INVALID','a place in somebody else''s list tells nothing');
select is(pg_temp.said(format('update public.pilot_catalog_approvals set %s where id=%L;select pg_temp.mine(3,jsonb_build_object(''linked'',''yes'',''cursor'',%L))',c,pg_temp.uid('f1537400',2),concat_ws('.',pg_temp.biz(),pg_temp.a1(),pg_temp.pack(2)))),want,'nor does a wine outside its dates: '||c)
from (values('source_ref=source_ref','ok'),('effective_from=current_date+1','22023 WINES_REQUEST_INVALID'),('effective_from=current_date-2,effective_to=current_date-1','22023 WINES_REQUEST_INVALID'),('withdrawn_at=now(),withdrawn_by=approved_by','22023 WINES_REQUEST_INVALID')) v(c,want);

-- What is not a request.
select is(pg_temp.said(format('select public.read_my_wines(%L)',q)),'22023 WINES_REQUEST_INVALID','not a query: '||coalesce(q,'nothing')) from unnest(array[null,'[]','1','{}','{"view":"find"}','{"view":"mine","text":"hill"}',
 '{"view":"mine","id":"x"}','{"view":"mine","id":null}','{"view":"mine","linked":"no"}','{"view":"mine","cursor":"x"}','{"view":"mine","linked":"yes","id":"f2093000-0000-4000-8000-000000000001"}']) q;
select is(pg_temp.said(format('select public.%s(%L,%L)',f,pg_temp.key(90),c)),'22023 WINES_REQUEST_INVALID',f||' refuses '||c::text) from unnest(array['link_own_wine','unlink_own_wine']) f,
 lateral (select pg_temp.command(case f when 'link_own_wine' then 'link' else 'unlink' end,pg_temp.cellar(1),null,pg_temp.id('bottle'),pg_temp.id('valley')) g) g,
 unnest(array['[]','1','{}',g||'{"kind":"add"}',g||'{"more":1}',g-'wineId',g||'{"wineId":null}',g||'{"packageId":"x"}',g||'{"owner":null}',g#-'{owner,venueId}',jsonb_set(g,'{owner,tenantId}','null'),jsonb_set(g,'{owner,more}','1')]) c;
select is(pg_temp.said(format('select public.link_own_wine(null,%L)',pg_temp.command('link',pg_temp.cellar(1),null,pg_temp.id('bottle'),pg_temp.id('valley')))),'22023 WINES_REQUEST_INVALID','nor one without a key');
select is(pg_temp.said(format('update public.actors set disabled_at=now() where id=%L;%s',pg_temp.uid('f1532000',1),q)),'42501 SETUP_ACTOR_DISABLED','a disabled account')
from unnest(array['select pg_temp.mine(1)','select pg_temp.link(1,92,pg_temp.cellar(1),null,pg_temp.id(''bottle''),pg_temp.id(''valley''))','select pg_temp.unlink(1,93,pg_temp.cellar(1),null,pg_temp.id(''bottle''),pg_temp.id(''hill''))']) q;
select set_config('request.jwt.claims','{}',true);
select is(pg_temp.said(q),'42501 SETUP_AUTH_REQUIRED','signed out') from unnest(array[$$select public.read_my_wines('{"view":"mine"}')$$,format('select public.link_own_wine(%L,%L)',pg_temp.key(91),pg_temp.command('link',pg_temp.cellar(1),null,pg_temp.id('bottle'),pg_temp.id('valley')))]) q;

-- Going down stops while a link is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.wine_page_links) or exists(select 1 from member_internal.requests where kind='link_wine') or exists(select 1 from member_internal.requests where kind='unlink_wine') then
  raise exception using errcode='55000',message='WINE_PAGE_LINKS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','WINE_PAGE_LINKS_DOWN_REQUIRES_NO_ROWS','the down file refuses');
delete from public.wine_page_links;
select throws_ok($down$do $$begin
 if exists(select 1 from public.wine_page_links) or exists(select 1 from member_internal.requests where kind='link_wine') or exists(select 1 from member_internal.requests where kind='unlink_wine') then
  raise exception using errcode='55000',message='WINE_PAGE_LINKS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','WINE_PAGE_LINKS_DOWN_REQUIRES_NO_ROWS','and while only an answer is kept');
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('link_wine','unlink_wine')),2,'an answer of each kind is there');
delete from member_internal.requests where kind in ('link_wine','unlink_wine');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('link_wine','unlink_wine')),0,'and none after the down file');
select * from finish();
