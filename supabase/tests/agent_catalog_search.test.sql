-- 0173 agent catalog search in the database. Run as postgres against the bootstrapped candidate; rollback-only.
-- Actors (fixtures/0153): 1-4 view the catalog at venue A1 only; 5 has no grant. Venue A2 is business A, B1 is business B.
-- The function returns a superset of the rows the in-memory matcher could keep; here the set is fixed and checked exactly.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
\ir fixtures/0153_stock_ledger.sql

create function pg_temp.as_actor(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub','f1531000-0000-4000-8000-'||lpad(i::text,12,'0'),'role','authenticated')::text,true) $$;
create function pg_temp.uid(prefix text,i integer) returns uuid language sql immutable as $$ select (prefix||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.a1() returns uuid language sql immutable as $$ select 'f1535000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.biz_a() returns uuid language sql immutable as $$ select 'f1534000-0000-4000-8000-000000000001'::uuid $$;

-- Synthetic catalog: one package per row, approved where the row says.
create temporary table b3_rows(i integer primary key,producer text,wine text,business uuid,venue uuid,state text);
grant select on b3_rows to authenticated;
insert into b3_rows values
 (1,'Domaine Synthetique','Cuvée Rouge','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','active'),
 (2,'Bodega Ficticia','Reserva Especial','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','active'),
 (3,'Weingut Beispiel','Riesling Trocken','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','active'),
 (4,'試験','Blanc','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','active'),
 (5,'Plain Maker','-','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','active'),
 (6,'Bodega Ficticia','Reserva Lejana','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002','active'),
 (7,'Bodega Ficticia','Reserva Ajena','f1534000-0000-4000-8000-000000000002','f1535000-0000-4000-8000-000000000003','active'),
 (8,'Bodega Ficticia','Reserva Retirada','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','withdrawn'),
 (9,'Bodega Ficticia','Reserva Futura','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','future'),
 (10,'Château Exemple','Lot 28','f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001','active');
insert into public.pilot_producers(id,canonical_key,source_system,source_id,name)
select pg_temp.uid('f1730000',i),'b3/producer-'||i,'synthetic','b3/producer-'||i,producer from b3_rows;
insert into public.pilot_wines(id,producer_id,canonical_key,source_system,source_id,name)
select pg_temp.uid('f1731000',i),pg_temp.uid('f1730000',i),'b3/wine-'||i,'synthetic','b3/wine-'||i,wine from b3_rows;
insert into public.pilot_releases(id,wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year)
select pg_temp.uid('f1732000',i),pg_temp.uid('f1731000',i),'b3/release-'||i,'synthetic','b3/release-'||i,'year',2019 from b3_rows;
insert into public.pilot_packages(id,release_id,canonical_key,source_system,source_id,package_kind,volume_ml)
select pg_temp.uid('f1733000',i),pg_temp.uid('f1732000',i),'b3/package-'||i,'synthetic','b3/package-'||i,'bottle',750 from b3_rows;
insert into public.pilot_catalog_approvals(id,package_id,business_id,venue_id,source_system,source_ref,approved_by,effective_from,withdrawn_at,withdrawn_by)
select pg_temp.uid('f1734000',i),pg_temp.uid('f1733000',i),business,venue,'synthetic','Synthetic approval','f1531000-0000-4000-8000-000000000001',
 case when state='future' then current_date+10 else current_date end,
 case when state='withdrawn' then clock_timestamp()+interval '1 second' end,
 case when state='withdrawn' then 'f1531000-0000-4000-8000-000000000001'::uuid end
from b3_rows;

create function pg_temp.search(words text[],lim integer default 100) returns jsonb language sql as $$
 select public.pilot_agent_catalog_candidates(pg_temp.biz_a(),pg_temp.a1(),words,lim) $$;
-- The fixture rows (b3_rows.i) a search returns, in order; fixture approvals outside b3_rows are left out.
create function pg_temp.hits(words text[]) returns integer[] language sql as $$
 select coalesce(array_agg(r.i order by r.i),'{}') from jsonb_array_elements(pg_temp.search(words)->'rows') e
 join b3_rows r on pg_temp.uid('f1734000',r.i)=(e->>'approval_id')::uuid $$;

-- Grants: only authenticated may call the function; the internal schema is closed to every API role.
select ok(has_function_privilege('authenticated','public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer)','EXECUTE')
 and not has_function_privilege('anon','public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer)','EXECUTE'),
 'grants: authenticated can search; anon and service_role cannot');
select ok(not has_schema_privilege('anon','catalog_search_internal','USAGE') and not has_schema_privilege('authenticated','catalog_search_internal','USAGE')
 and not has_schema_privilege('service_role','catalog_search_internal','USAGE'),'grants: no API role can use catalog_search_internal');
select ok(exists(select 1 from pg_proc where oid='public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer)'::regprocedure and prosecdef and provolatile='s'),
 'the function is a stable security definer');
select ok(to_regclass('public.pilot_wines_catalog_search_keys_idx') is not null and to_regclass('public.pilot_producers_catalog_search_keys_idx') is not null
 and (select amname from pg_class c join pg_am m on m.oid=c.relam where c.oid='public.pilot_wines_catalog_search_keys_idx'::regclass)='gin',
 'GIN key indexes exist on wine and producer names');

-- Name folding and keys, as the in-memory matcher folds them.
select is(catalog_search_internal.name_words('Cuvée Rouge 2019ml'),array['2019','cuvee','ml','rouge'],'words: accents fold, digits split, sorted and unique');
select ok(catalog_search_internal.name_sure('Château Exemple') and not catalog_search_internal.name_sure('試験') and not catalog_search_internal.name_sure('-'),
 'sure: Latin names are sure; CJK names and names without words are not');
select ok(catalog_search_internal.name_keys('Lot 28') @> array['w:28','p:lot','d:lot'],'keys: a number is a whole-word key; a short word keys its start and its slips');
select ok(catalog_search_internal.query_keys(array['rezerva']) && catalog_search_internal.name_keys('Reserva Especial'),'keys: a one-letter slip shares a deletion key');

set local role authenticated;
select pg_temp.as_actor(4);
-- Scope: the approved count is the view's count for this actor and venue.
select is((pg_temp.search(array['rezerva'])->>'approved')::bigint,
 (select count(*) from public.pilot_v1_approved_catalog where venue_id=pg_temp.a1()),'approved: equals the approved-catalog view at the venue');
-- Superset on a fixed set: the typo finds the venue's active reserva row plus every unsure name, and nothing else of the fixture.
select is(pg_temp.hits(array['rezerva']),array[2,4,5],'search: a typo finds the active row at this venue and every unsure name');
select is(pg_temp.hits(array['ficticia']),array[2,4,5],'search: a producer word finds that producer''s wines at this venue only');
select is(pg_temp.hits(array['cuvee']),array[1,4,5],'search: a folded accent finds the accented name');
select is(pg_temp.hits(array['ries']),array[3,4,5],'search: a three-letter start finds the name');
select is(pg_temp.hits(array['28']),array[4,5,10],'search: a number finds the whole number word');
select is(pg_temp.hits(array['zzzzzz']),array[4,5],'search: an unknown word still returns every unsure name');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.search(array['reserva','lejana','ajena','retirada','futura'])->'rows') e
 where (e->>'approval_id')::uuid in (pg_temp.uid('f1734000',6),pg_temp.uid('f1734000',7),pg_temp.uid('f1734000',8),pg_temp.uid('f1734000',9))),
 'scope: other venue, other business, withdrawn and future approvals never appear');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.search(array['reserva'])->'rows') e
 where e->>'business_id'<>pg_temp.biz_a()::text or e->>'venue_id'<>pg_temp.a1()::text),'scope: every row is this business and venue');
select is(pg_temp.search(array['rezerva'])->'rows'->0->>'wine_name','Reserva Especial','rows: carry the wine name');
-- Bounded: more rows than the limit returns more=true and no rows.
select is(pg_temp.search(array['zzzzzz'],1),jsonb_build_object('approved',(pg_temp.search(array['zzzzzz'])->>'approved')::int,'more',true,'rows','[]'::jsonb),
 'limit: more candidates than the limit gives more=true and no rows');
select is(pg_temp.search(array['zzzzzz'],2)->>'more','false','limit: exactly the limit is not more');

-- Refusals.
select throws_ok($$select public.pilot_agent_catalog_candidates('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000002',array['reserva'],10)$$,
 '42501','AGENT_CATALOG_SEARCH_FORBIDDEN','scope: another venue of the same business is refused');
select throws_ok($$select public.pilot_agent_catalog_candidates('f1534000-0000-4000-8000-000000000002','f1535000-0000-4000-8000-000000000003',array['reserva'],10)$$,
 '42501','AGENT_CATALOG_SEARCH_FORBIDDEN','scope: another business is refused');
select throws_ok($$select public.pilot_agent_catalog_candidates('f1534000-0000-4000-8000-000000000002','f1535000-0000-4000-8000-000000000001',array['reserva'],10)$$,
 '42501','AGENT_CATALOG_SEARCH_FORBIDDEN','scope: a venue paired with the wrong business is refused');
select pg_temp.as_actor(5);
select throws_ok($$select pg_temp.search(array['reserva'])$$,'42501','AGENT_CATALOG_SEARCH_FORBIDDEN','scope: an actor without a grant is refused');
select pg_temp.as_actor(4);
select throws_ok($$select pg_temp.search(array[]::text[])$$,'22023','AGENT_CATALOG_SEARCH_INVALID','input: no words is refused');
select throws_ok($$select pg_temp.search(array['a',null])$$,'22023','AGENT_CATALOG_SEARCH_INVALID','input: a null word is refused');
select throws_ok($$select pg_temp.search(array[''])$$,'22023','AGENT_CATALOG_SEARCH_INVALID','input: an empty word is refused');
select throws_ok($$select pg_temp.search(array['a'],0)$$,'22023','AGENT_CATALOG_SEARCH_INVALID','input: a zero limit is refused');
select throws_ok($$select pg_temp.search(array['a'],5001)$$,'22023','AGENT_CATALOG_SEARCH_INVALID','input: a limit over 5000 is refused');
select throws_ok($$select pg_temp.search(array[['a','b'],['c','d']])$$,'22023','AGENT_CATALOG_SEARCH_INVALID','input: a two-dimensional array is refused');
select throws_ok($$select pg_temp.search(array_fill('a'::text,array[65]))$$,'22023','AGENT_CATALOG_SEARCH_INVALID','input: more than 64 words is refused');
reset role;
set local role anon;
select throws_ok($$select public.pilot_agent_catalog_candidates('f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',array['reserva'],10)$$,
 '42501',null,'grants: anon cannot call the function');
reset role;

-- Down migration: the statements of down/0173 run inside a block that always unwinds, and leave no 0173 object behind
-- while the catalog tables and the view stay. The text below must match supabase/migrations/down/0173_agent_catalog_search.down.sql.
create function pg_temp.down_leaves() returns text language plpgsql as $$
declare v_result text;
begin
 drop function public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer);
 drop index public.pilot_producers_catalog_search_unsure_idx;
 drop index public.pilot_wines_catalog_search_unsure_idx;
 drop index public.pilot_producers_catalog_search_keys_idx;
 drop index public.pilot_wines_catalog_search_keys_idx;
 drop function catalog_search_internal.query_keys(text[]);
 drop function catalog_search_internal.name_keys(text);
 drop function catalog_search_internal.word_keys(text);
 drop function catalog_search_internal.deletions(text,integer);
 drop function catalog_search_internal.name_sure(text);
 drop function catalog_search_internal.name_words(text);
 drop schema catalog_search_internal;
 v_result := concat_ws(',',
  to_regprocedure('public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer)') is null,
  to_regnamespace('catalog_search_internal') is null,
  not exists(select 1 from pg_class where relname like '%catalog_search%'),
  to_regclass('public.pilot_v1_approved_catalog') is not null,
  (select count(*) from public.pilot_wines where id=pg_temp.uid('f1731000',1))=1);
 raise exception using errcode='P0001',message='B3_DOWN_UNWIND',detail=v_result;
exception when sqlstate 'P0001' then
 get stacked diagnostics v_result = pg_exception_detail;
 if sqlerrm <> 'B3_DOWN_UNWIND' then raise; end if;
 return v_result;
end $$;
select is(pg_temp.down_leaves(),'true,true,true,true,true','down: removes the function, the indexes and the schema; keeps the catalog and the view');
select ok(to_regprocedure('public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer)') is not null,'down: the check unwinds and 0173 is still in place');
select * from finish();
