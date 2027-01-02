-- 0245: what a seller shows of a bottle's past. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this
-- file in BEGIN ... ROLLBACK. Its sources and its changes are also tried with the port and the fake, by src/test/contracts/pilot-listing-history-matrix.test.ts.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
truncate public.listing_history,public.listing_offers,public.listing_enquiries,public.listings;
delete from public.moderator_grants;
\ir fixtures/0154_physical_stock.sql

-- 1 sam sells from a cellar of their own, 2 bea and 3 cal buy, 4 ned moderates, 5 tom sells from another cellar.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select (case i when 1 then 'f1531000' else 'f2451000' end||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2452000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key start 1000;
create function pg_temp.next() returns uuid language sql as $$ select pg_temp.key(nextval('pg_temp.s_key')::integer) $$;
create function pg_temp.as_user(i integer) returns void language sql as $$ select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(who),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create temporary table s_id(what text primary key,id uuid);
create function pg_temp.id(p_what text) returns uuid language sql as $$ select s.id from pg_temp.s_id s where s.what=p_what $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
-- Commands go to the function of their kind, as the route sends them. The allowances are for their own suites.
create function pg_temp.run(who integer,c jsonb,k uuid default pg_temp.next()) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);delete from member_internal.allowance_uses;
 return case when c->>'kind' in ('create_listing','change_listing') then public.save_listing(k,c) when c->>'kind' in ('end_listing','reopen_listing') then public.end_listing(k,c)
  when c->>'kind'='enquire' then public.send_enquiry(k,c) when c->>'kind'='make_offer' then public.make_offer(k,c) else public.settle_offer(k,c) end;end $$;
create function pg_temp.try(who integer,c jsonb) returns text language sql as $$ select pg_temp.said(format('select pg_temp.run(%s,%L)',who,c)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,5) i;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0245-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(2,5) i;
insert into s_member select i,pg_temp.join_as(i,h||'_0245'),null from (values(1,'sam'),(2,'bea'),(3,'cal'),(4,'ned'),(5,'tom')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(4));
update public.surface_switches set is_on=true where kind in ('listing','listing_enquiry');

-- The collections' own commands. What no reader may see starts with Secret.
insert into s_id values('cellar 1','f1544000-0000-4000-8000-000000000001'),('cellar 5',(select c.id from public.personal_contexts c where c.owner_actor_id=pg_temp.actor(5))),('page',gen_random_uuid()),('nothing',gen_random_uuid());
update public.scope_grants set can_service=true where tenant_id=pg_temp.id('cellar 1');
insert into public.wine_pages(wine_id,added_by,producer,name) values(pg_temp.id('page'),pg_temp.member(4),'Suite 0245','Hill');
insert into public.wine_page_editions(wine_id,year) select pg_temp.id('page'),y from unnest(array[2019,2020]) y;
create function pg_temp.stock(who integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.pilot_commit_collection(pg_temp.id('cellar '||who),null,pg_temp.next(),'{"version":1}'::jsonb||c);end $$;
create function pg_temp.wine(who integer,p_name text,n integer,p_linked boolean default true) returns void language plpgsql as $$
declare pack uuid;begin
 pack:=(pg_temp.stock(who,jsonb_build_object('kind','identity','producerName','Made up','wineName',p_name,'vintageKind','year','vintageYear',2020,'volumeMl',750,'sourceRef','Secret source','rights','owner-created','consent',true,'consentVersion','collection-v1'))->>'packageId')::uuid;
 if p_linked then perform public.link_own_wine(pg_temp.next(),jsonb_build_object('kind','link','owner',jsonb_build_object('tenantId',pg_temp.id('cellar '||who),'venueId',null),'packageId',pack,'wineId',pg_temp.id('page')));end if;
 insert into s_id select 'place '||who,(pg_temp.stock(who,'{"kind":"location","name":"Secret cellar","parentLocationId":null,"locationKind":"personal_cellar"}')->>'locationId')::uuid where pg_temp.id('place '||who) is null;
 insert into s_id select p_name||' '||o,(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.stock(who,jsonb_build_object('kind','add','packageId',pack,'packageCount',n,'locationId',pg_temp.id('place '||who),'sourceRef','Secret receipt','consent',true,'consentVersion','collection-v1'))->'bottleIds') with ordinality l(b,o);
end $$;
select pg_temp.wine(1,'hill',8),pg_temp.wine(1,'bare',1,false),pg_temp.wine(5,'toms',2);
create function pg_temp.year(p_bottle text,was integer,p_year integer) returns void language plpgsql as $$ begin perform pg_temp.as_user(1);
 perform public.correct_personal_wine_year(pg_temp.next(),jsonb_build_object('kind','correct_year','bottleId',pg_temp.id(p_bottle),'vintageKind','year','vintageYear',p_year,'seen',jsonb_build_object('vintageKind','year','vintageYear',was)));end $$;
create function pg_temp.version(p_bottle text) returns bigint language sql as $$ select b.state_version from public.physical_bottles b where b.id=pg_temp.id(p_bottle) $$;
create function pg_temp.take_out(p_bottle text) returns uuid language plpgsql as $$ declare k uuid:=pg_temp.next();begin perform pg_temp.as_user(1);
 perform public.take_out_personal_bottle(k,jsonb_build_object('kind','take_out','bottleId',pg_temp.id(p_bottle),'expectedVersion',pg_temp.version(p_bottle),'reason','other','note','Secret note'));return k;end $$;
create function pg_temp.rack(c jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(1);return public.run_storage_command(pg_temp.id('cellar 1'),pg_temp.next(),c);end $$;
-- hill 1 got a place in a rack, was taken out and put back, and its year was corrected and corrected back.
insert into s_id select 'rack',(pg_temp.rack(jsonb_build_object('kind','create_unit','name','Secret rack','look','rack','placeId',pg_temp.id('place 1'),'photo',null,'rows','[{"columns":3,"holds":1,"pile":false,"missing":[],"height":10}]'::jsonb))->>'unitId')::uuid;
select pg_temp.rack(jsonb_build_object('kind','arrange','unitId',pg_temp.id('rack'),'expectedVersion',1,'moves',jsonb_build_array(jsonb_build_object('bottleId',pg_temp.id('hill 1'),'from',null,'to','{"row":1,"column":2,"place":1}'::jsonb))));
insert into s_id select 'taking out',pg_temp.take_out('hill 1');
select public.take_out_personal_bottle(pg_temp.next(),jsonb_build_object('kind','put_back','bottleId',pg_temp.id('hill 1'),'expectedVersion',pg_temp.version('hill 1'),'undoesKey',pg_temp.id('taking out'),'sameBottleHere',true));
select pg_temp.year('hill 1',2020,2019),pg_temp.year('hill 1',2019,2020);

-- Claims, in short: kind, date or -, source, confidence, words or nothing. Each has a name, for the id of its entry.
create function pg_temp.claim(t text) returns jsonb language sql as $$ select jsonb_build_object('kind',w[1],'when',nullif(w[2],'-'),'source',w[3],'confidence',w[4],'words',nullif(array_to_string(w[5:],' '),'')) from (select string_to_array(t,' ') w) x $$;
create function pg_temp.tell(p_name text,p_bottle text,t text,who integer default 1) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);
 insert into s_id values(p_name,(public.record_bottle_claim(pg_temp.next(),jsonb_build_object('kind','add_claim','bottleId',pg_temp.id(p_bottle),'claim',pg_temp.claim(t)))->>'entryId')::uuid);end $$;
create function pg_temp.correct(p_name text,p_was text,p_bottle text,t text) returns void language plpgsql as $$ begin perform pg_temp.as_user(1);
 insert into s_id values(p_name,(public.record_bottle_claim(pg_temp.next(),jsonb_build_object('kind','correct_claim','bottleId',pg_temp.id(p_bottle),'entryId',pg_temp.id(p_was),'claim',pg_temp.claim(t)))->>'entryId')::uuid);end $$;
create function pg_temp.take_back(p_was text,p_bottle text) returns void language plpgsql as $$ begin perform pg_temp.as_user(1);
 insert into s_id values(p_was||' taken back',(public.record_bottle_claim(pg_temp.next(),jsonb_build_object('kind','take_back_claim','bottleId',pg_temp.id(p_bottle),'entryId',pg_temp.id(p_was)))->>'entryId')::uuid);end $$;
select pg_temp.tell('shop, first said','hill 1','bought 2018 memory unsure Secret first words'),pg_temp.correct('shop','shop, first said','hill 1',E'bought 2019-05 paper likely In a small shop\nby the sea'),pg_temp.tell('undated','hill 1','gift - someone sure'),
 pg_temp.tell('denied','hill 1','stored 2020 memory sure Secret denied words'),pg_temp.take_back('denied','hill 1'),pg_temp.tell('looked','hill 1','inspected 2020-02-29 bottle sure The cork is dry');
create function pg_temp.history(who integer,p_bottle text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_personal_bottle_history(pg_temp.id(p_bottle),null)->'rows';end $$;
-- The lines that Terroir recorded get the name of their kind.
insert into s_id select r->>'kind'||case when r->>'kind'='year' then ' '||(r#>>'{after,vintageYear}') else '' end,(r->>'entryId')::uuid from jsonb_array_elements(pg_temp.history(1,'hill 1')) r where r->>'kind'<>'claim';
-- Entries by their names, apart by a bar.
create function pg_temp.ids(t text) returns uuid[] language sql as $$ select coalesce(array_agg(pg_temp.id(w) order by n),'{}') from unnest(string_to_array(nullif(t,''),'|')) with ordinality x(w,n) $$;
create function pg_temp.names(p uuid[]) returns text language sql as $$ select string_agg(coalesce((select min(s.what) from pg_temp.s_id s where s.id=x),'?'),'|' order by n) from unnest(p) with ordinality u(x,n) $$;

create function pg_temp.new(p_bottle text,p_lines text,p_note text default 'Bought on release') returns jsonb language sql as $$ select jsonb_build_object('kind','create_listing','bottleId',pg_temp.id(p_bottle),'wine',jsonb_build_object('wineId',e.wine_id,'editionId',e.edition_id),
 'price','{"amountMinor":"18000","currency":"EUR"}'::jsonb,'note',p_note,'historyIds',to_jsonb(pg_temp.ids(p_lines))) from public.wine_page_editions e where e.wine_id=pg_temp.id('page') and e.year=2020 $$;
create function pg_temp.listing(p text) returns public.listings language sql as $$ select l from public.listings l where l.listing_id=pg_temp.id(p) $$;
create function pg_temp.change(p text,p_lines text,p_note text default 'Bought on release') returns jsonb language sql as $$ select jsonb_build_object('kind','change_listing','listingId',pg_temp.id(p),'seenVersion',(pg_temp.listing(p)).version,
 'price','{"amountMinor":"18000","currency":"EUR"}'::jsonb,'note',p_note,'historyIds',to_jsonb(pg_temp.ids(p_lines))) $$;
create function pg_temp.list(p text,p_bottle text,p_lines text,who integer default 1) returns void language sql as $$ insert into pg_temp.s_id select p,(pg_temp.run(who,pg_temp.new(p_bottle,p_lines))->>'listingId')::uuid $$;
create function pg_temp.bid(who integer,p text) returns void language plpgsql as $$ begin
 insert into s_id select p||' ask '||who,(pg_temp.run(who,jsonb_build_object('kind','enquire','listingId',pg_temp.id(p),'words','Is it still there?'))->>'enquiryId')::uuid;
 insert into s_id select p||' offer '||who,(pg_temp.run(who,jsonb_build_object('kind','make_offer','enquiryId',pg_temp.id(p||' ask '||who),'seenVersion',(pg_temp.listing(p)).version,'price','{"amountMinor":"15000","currency":"EUR"}'::jsonb,'terms','market-terms-test-1'))->>'offerId')::uuid;end $$;
create function pg_temp.accept(p text,who integer) returns jsonb language sql as $$ select pg_temp.run(1,jsonb_build_object('kind','accept_offer','offerId',pg_temp.id(p||' offer '||who),'terms','market-terms-test-1')) $$;
create function pg_temp.finish(p text,p_outcome text) returns jsonb language sql as $$ select pg_temp.run(1,jsonb_build_object('kind','end_listing','listingId',pg_temp.id(p),'outcome',p_outcome,'acceptedOfferId',(select o.offer_id from public.listing_offers o where o.listing_id=pg_temp.id(p) and o.state='accepted'))) $$;
create function pg_temp.look(who integer,p text) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_listing(pg_temp.id(p))->'body';end $$;
-- The lines of an answer in short: when, and the words or the kind.
create function pg_temp.lines(j jsonb) returns text language sql as $$ select coalesce(string_agg(coalesce(x->>'words',x->>'kind'),' | ' order by n),'none') from jsonb_array_elements(j->'history') with ordinality l(x,n) $$;
create function pg_temp.saved(p text) returns text language sql as $$ select concat_ws(', ','version '||(pg_temp.listing(p)).version,(select string_agg(o.state,' ' order by o.made_at) from public.listing_offers o where o.listing_id=pg_temp.id(p)),pg_temp.lines(pg_temp.look(1,p))) $$;

-- Rights.
select is((select string_agg(r||' '||p,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege(r,'public.listing_history',p)),null,'no role reads or writes the table');
select is((select relrowsecurity from pg_class where oid='public.listing_history'::regclass)::text||' '||(select count(*) from pg_policies where tablename='listing_history'),'true 0','row security is on, and no policy opens it');
select is((select string_agg(concat_ws(' ',p.proname,p.provolatile,p.prosecdef,array_to_string(p.proconfig,',')),', ' order by p.proname) from pg_proc p where p.proname in ('bottle_history_items','copy_history','shown_history','quoted_words','save_listing','read_listing','end_listings','item_facts_but_pages')),
 'bottle_history_items s t search_path="", copy_history v t search_path="", end_listings v t search_path="", item_facts_but_pages s t search_path="", quoted_words i f search_path="", read_listing s t search_path="", save_listing v t search_path="", shown_history s t search_path=""','each that reads a table runs as its owner, and all with an empty path');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'no role calls an inner one');
select is((select string_agg(p.proname||' '||r,', ' order by p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace and p.proname in ('save_listing','read_listing') and has_function_privilege(r,p.oid,'execute')),
 'read_listing authenticated, save_listing authenticated','and these are for signed-in people alone');

-- Entries, whole, as their owner sees them.
create function pg_temp.items(p_lines text,p_bottle text default 'hill 1',who integer default 1) returns text language sql as $$ select pg_temp.said(format('select member_internal.bottle_history_items(%L,%L,%L)',pg_temp.actor(who),pg_temp.id(p_bottle),pg_temp.ids(p_lines))) $$;
create function pg_temp.got(p_lines text) returns text language sql as $$ select pg_temp.names(array(select (x->>'entryId')::uuid from jsonb_array_elements(member_internal.bottle_history_items(pg_temp.actor(1),pg_temp.id('hill 1'),pg_temp.ids(p_lines))) with ordinality l(x,n) order by n)) $$;
select is(pg_temp.names(array(select (r->>'entryId')::uuid from jsonb_array_elements(pg_temp.history(1,'hill 1')) with ordinality x(r,n) order by n)),'undated|shop|denied|looked|added|placed|take_out|left|put_back|year 2019|year 2020','the history of the bottle');
select is(member_internal.bottle_history_items(pg_temp.actor(1),pg_temp.id('hill 1'),pg_temp.ids('undated|shop|looked|added|placed|take_out|left|put_back|year 2019|year 2020')),
 (select jsonb_agg(r order by n) from jsonb_array_elements(pg_temp.history(1,'hill 1')) with ordinality x(r,n) where (r->>'entryId')::uuid<>pg_temp.id('denied')),'every entry that counts is what the owner''s page has');
select is(pg_temp.got('year 2020|added|looked|undated'),'undated|looked|added|year 2020','they come in the order of the history');
select is(pg_temp.got('shop|shop'),'shop','one that is named twice comes once');
select is(pg_temp.got(''),null,'no entry is asked for, and none comes');
select is(member_internal.bottle_history_items(pg_temp.actor(1),pg_temp.id('hill 1'),null),'[]','nor for no list at all');
select is(pg_temp.items(w),'PT409 BOTTLES_ENTRY_CHANGED',w||' isn''t an entry that counts') from unnest(array['shop, first said','denied','denied taken back','page','nothing','a name that has no id','shop|denied','added|shop, first said','shop|nothing']) w;
select is(pg_temp.items('shop','hill 2'),'PT409 BOTTLES_ENTRY_CHANGED','a claim on the bottle beside it isn''t either');
select is(pg_temp.items('added','hill 2'),'ok','but the two share their receipt');
select is(pg_temp.items(l,b,who),'42501 BOTTLES_NOT_FOUND',format('%s asks for %s of %s',who,l,b)) from (values(5,'hill 1','shop'),(5,'hill 1',''),(1,'toms 1',''),(1,'nothing',''),(4,'hill 1','nothing')) v(who,b,l);
select is(pg_temp.after(q,'select pg_temp.items(''shop'')'),'42501 BOTTLES_NOT_FOUND',w) from (values('update public.scope_grants set revoked_at=now(),revoked_by_actor_id=pg_temp.actor(1) where tenant_id=pg_temp.id(''cellar 1'')','without the right to the collection'),
 ('update public.tenants set archived_at=now() where id=pg_temp.id(''cellar 1'')','when it is archived')) v(q,w);

-- What is copied of each kind, and where it comes from: ENTRY_SOURCES.
select pg_temp.list('A','hill 1','looked|added|shop|year 2019|undated|placed');
create temporary table s_source(kind text,source text);
insert into s_source values
-- sources
 ('added','receipt'),
 ('open','ledger'),
 ('pour','ledger'),
 ('waste','ledger'),
 ('undo','ledger'),
 ('close','ledger'),
 ('count','ledger'),
 ('move','ledger'),
 ('take_out','ledger'),
 ('put_back','ledger'),
 ('placed','storage'),
 ('left','storage'),
 ('year','owner');
-- end of sources
create function pg_temp.copy(c jsonb) returns text language sql as $$ select format('select member_internal.copy_history(pg_temp.id(''A''),%L)',jsonb_build_array(c||jsonb_build_object('entryId',gen_random_uuid(),'at','2026-03-10T23:59:59.999999Z','note','Secret','reason','Secret','words','Secret','confidence','sure'))) $$;
select is(pg_temp.after(pg_temp.copy(jsonb_build_object('kind',s.kind)),'select pg_temp.look(2,''A'')->>''history'''),jsonb_build_array(jsonb_build_object('kind',s.kind,'source',s.source,'when','2026-03-10','words',null,'confidence',null))::text,s.kind||' is '||s.source||', by its day') from s_source s;
select is(left(pg_temp.said(pg_temp.copy('{"kind":"stolen"}')),5),'23502','a kind that nobody knows is a fault');

-- What others get.
create function pg_temp.day(p text) returns text language sql as $$ select left(r->>'at',10) from jsonb_array_elements(pg_temp.history(1,'hill 1')) r where (r->>'entryId')::uuid=pg_temp.id(p) $$;
select is(pg_temp.look(2,'A')->'history',jsonb_build_array(pg_temp.claim('gift - someone sure'),pg_temp.claim(E'bought 2019-05 paper likely In a small shop\nby the sea'),pg_temp.claim('inspected 2020-02-29 bottle sure The cork is dry'),
 jsonb_build_object('kind','added','source','receipt','when',pg_temp.day('added'),'words',null,'confidence',null),jsonb_build_object('kind','placed','source','storage','when',pg_temp.day('placed'),'words',null,'confidence',null),
 jsonb_build_object('kind','year','source','owner','when',pg_temp.day('year 2019'),'words',null,'confidence',null)),'each line as the contract has it, in the order of the history and not of the command');
select is(pg_temp.look(2,'A')->>'own',null,'and no id of an entry');
select is(pg_temp.names(array(select (x#>>'{}')::uuid from jsonb_array_elements(pg_temp.look(1,'A')#>'{own,historyIds}') with ordinality l(x,n) order by n)),'undated|shop|looked|added|placed|year 2019','the seller gets the entries in that order too');
select is(pg_temp.look(1,'A')->'history',pg_temp.look(3,'A')->'history','and reads what everybody reads');
-- Every word that the history of the bottle holds, and that isn't in one of the six lines, against all that a buyer can read of the listing. The year of the claim that was taken back is that of the wine too.
create function pg_temp.leaves(j jsonb) returns setof text language sql as $$ select distinct v#>>'{}' from jsonb_path_query(j,'$.**') v where jsonb_typeof(v)='string' $$;
select is((select string_agg(v,' | ') from pg_temp.leaves(pg_temp.history(1,'hill 1')) v where v<>'2020' and v not in (select pg_temp.leaves(pg_temp.look(2,'A')->'history')) and strpos(pg_temp.look(2,'A')::text,v)>0),null,'nothing else of the private history is in the answer');
select is((select string_agg(v,', ' order by v) from pg_temp.leaves(pg_temp.history(1,'hill 1')) v where v like 'Secret%'),'Secret cellar, Secret denied words, Secret first words, Secret note, Secret rack, Secret receipt','where there is enough to keep: places, racks, notes and older words');
select is((select string_agg(k,' ' order by k) from public.listing_history h,jsonb_object_keys(to_jsonb(h)) k where h.listing_id=pg_temp.id('A') and h.line=1),'confidence entry_id kind line listing_id said_when source words','the table has no place for any of it');
select pg_temp.as_user(1);
select is((select bool_or(t ~* 'history') from unnest(array[public.read_my_listings(null)::text,public.read_listings(null,null,null)::text]) t),false,'no list of listings has it');

-- A change: who reads it, and the offers that wait. Names of entries of hill 2: r is its receipt, a and a2 say the same, b says something else.
select pg_temp.tell('a','hill 2','bought 2018 paper sure By the case'),pg_temp.tell('a2','hill 2','bought 2018 paper sure By the case'),pg_temp.tell('b','hill 2','inspected 2019 bottle likely A good level');
insert into s_id values('r',pg_temp.id('added'));
create temporary table s_change(name text,was text,is_now text,seen boolean);
insert into s_change values
-- changes
 ('the same lines','a|b','a|b',false),
 ('in another order','a|b','b|a',false),
 ('the first line','','a',true),
 ('one more','a','a|b',true),
 ('one less','a|b','a',true),
 ('none any more','a','',true),
 ('another one','a','b',true),
 ('another that reads the same','a','a2',false),
 ('beside one that reads the same','a','a|a2',true),
 ('a recorded one in place of a claim','a','r',true),
 ('a recorded one beside it','a|b','r|b|a',true),
 ('the receipt alone, again','r','r',false),
 ('none, again','','',false);
-- end of changes
select is(pg_temp.after(format('select pg_temp.list(''X'',''hill 2'',%L);select pg_temp.bid(2,''X'');select pg_temp.run(1,pg_temp.change(''X'',%L))',was,is_now),
  'select (pg_temp.listing(''X'')).version||'' ''||(select string_agg(o.state,'' '') from public.listing_offers o where o.listing_id=pg_temp.id(''X''))||'' ''||coalesce(pg_temp.names(array(select h.entry_id from public.listing_history h where h.listing_id=pg_temp.id(''X'') order by h.line)),''-'')'),
 case when seen then '2 closed ' else '1 waiting ' end||coalesce(pg_temp.names(array(select x from unnest(pg_temp.ids(is_now)) x order by array_position(pg_temp.ids('a|a2|b|r'),x))),'-'),name) from s_change;
select is(pg_temp.after('select pg_temp.list(''X'',''hill 2'',''a'');select pg_temp.bid(2,''X'');update public.listings set expires_at=now() where listing_id=pg_temp.id(''X'');select pg_temp.run(1,pg_temp.change(''X'',''a2''))','select pg_temp.saved(''X'')||'' ''||((pg_temp.listing(''X'')).expires_at>now()+interval ''29 days'')'),
 'version 1, waiting, By the case true','a save that changes no line gives the listing its days again');
select is(pg_temp.after('select pg_temp.list(''X'',''hill 2'',''a'');select pg_temp.run(1,pg_temp.change(''X'',''a'',null))','select pg_temp.saved(''X'')'),'version 2, By the case','the other changes go on as before, and take no line away');

-- What an offer that closes tells its buyer, as for the note and the price.
create function pg_temp.fresh(who integer) returns text language plpgsql as $$
declare j jsonb;answer text;begin set constraints member_internal.coming_notices_give_trg immediate;set constraints member_internal.coming_notices_give_trg deferred;perform pg_temp.as_user(who);j:=public.read_inbox_notices(null)->'rows';
 select string_agg(x->>'kind'||' '||pg_temp.names(array[(x->>'aboutId')::uuid]),', ' order by n) into answer from jsonb_array_elements(j) with ordinality l(x,n) where (x->>'isNew')::boolean;return coalesce(answer,'none');end $$;
select is(pg_temp.after('select pg_temp.list(''X'',''hill 2'',''a|b'');select pg_temp.bid(2,''X''),pg_temp.bid(3,''X'');select pg_temp.run(1,pg_temp.change(''X'',''b|a2''))','select pg_temp.fresh(2)||'' | ''||pg_temp.fresh(3)'),'none | none','nobody hears of a change that they can''t see');
select is(pg_temp.after('select pg_temp.list(''X'',''hill 2'',''a|b'');select pg_temp.bid(2,''X''),pg_temp.bid(3,''X'');select pg_temp.run(1,pg_temp.change(''X'',''b''))','select pg_temp.fresh(2)||'' | ''||pg_temp.fresh(3)'),'offer_closed X | offer_closed X','and both hear that a line less closed their offers');

-- The copy is fixed. The seller corrects one entry and takes another back.
select pg_temp.bid(2,'A'),pg_temp.bid(3,'A');
create temporary table s_before as select pg_temp.look(2,'A') j,(pg_temp.listing('A')).expires_at;
select pg_temp.correct('shop, again','shop','hill 1','bought 2017 paper sure At an auction'),pg_temp.take_back('looked','hill 1'),pg_temp.take_out('hill 3');
select is(pg_temp.look(2,'A'),(select j from s_before),'a correction changes no listing');
select is(pg_temp.names(array(select (x#>>'{}')::uuid from jsonb_array_elements(pg_temp.look(1,'A')#>'{own,historyIds}') with ordinality l(x,n) order by n)),'undated|shop|looked|added|placed|year 2019','and the seller''s form still names what is shown');
select is(pg_temp.try(1,pg_temp.change('A',w)),'PT409 MARKET_HISTORY_CHANGED','a save with '||w) from unnest(array['undated|shop|looked|added|placed|year 2019','shop','looked','undated|looked','denied','nothing','a','a|undated']) w;
select is(pg_temp.look(2,'A')::text||(pg_temp.listing('A')).expires_at,(select j::text||expires_at from s_before),'a save that is refused saves nothing');
select is(pg_temp.names(array(select o.offer_id from public.listing_offers o where o.listing_id=pg_temp.id('A') and o.state='waiting' order by o.made_at)),'A offer 2|A offer 3','and closes no offer');
select pg_temp.run(1,pg_temp.change('A','shop, again|undated'));
select is(pg_temp.saved('A'),'version 2, closed closed, gift | At an auction','the seller chooses again');
select is(pg_temp.after('select pg_temp.year(''hill 1'',2020,2019)','select pg_temp.saved(''A'')||'' ''||(pg_temp.look(2,''A'')#>>''{wine,vintage}'')'),'version 3, closed closed, gift | At an auction 2019','a corrected year changes the wine of the listing and no line');

select is(pg_temp.items('added','hill 3'),'ok','the history of a bottle that is gone answers too');

-- What comes before it, when more than one thing is wrong.
select pg_temp.list('B','hill 4','');select pg_temp.bid(2,'B');
select is(pg_temp.try(1,c),want,w) from (values(pg_temp.new('hill 1','nothing'),'PT409 MARKET_BOTTLE_LISTED','a bottle that is listed already'),(pg_temp.new('hill 3','nothing'),'PT409 MARKET_BOTTLE_GONE','one that is gone'),(pg_temp.new('toms 1','nothing'),'42501 MARKET_NOT_FOUND','somebody else''s'),
 (pg_temp.new('bare 1','nothing'),'PT409 MARKET_WINE_NEEDED','one without a page'),(jsonb_set(pg_temp.new('hill 5','nothing'),'{wine,editionId}','null'),'PT409 MARKET_LISTING_CHANGED','another wine than its form showed'),(pg_temp.new('hill 5','nothing'),'PT409 MARKET_HISTORY_CHANGED','and then the history'),
 (pg_temp.change('B','nothing')||'{"seenVersion":7}','PT409 MARKET_LISTING_CHANGED','another version'),(pg_temp.change('B','nothing')||jsonb_build_object('listingId',pg_temp.key(900)),'42501 MARKET_NOT_FOUND','no such listing'),
 (jsonb_set(pg_temp.new('hill 5',''),'{historyIds}',jsonb_build_array(pg_temp.id('shop, again'),pg_temp.id('shop, again'))),'22023 MARKET_REQUEST_INVALID','the same entry twice'),(jsonb_set(pg_temp.new('hill 5',''),'{historyIds}','[null]'),'22023 MARKET_REQUEST_INVALID','no entry')) v(c,want,w);
select is((select count(*)::integer from public.listings l where l.bottle_id=pg_temp.id('hill 5')),0,'none of them made a listing');
select is(pg_temp.try(5,pg_temp.change('B','')),'42501 MARKET_NOT_FOUND','nobody else saves it');

-- A key that was used already.
create temporary table s_made as select pg_temp.new('hill 5','c') c,null::jsonb j limit 0;
select pg_temp.tell('c','hill 5','other - unknown unsure Once more');
insert into s_made select c,pg_temp.run(1,c,pg_temp.key(50)) from (select pg_temp.new('hill 5','c') c) x;
insert into s_id select 'C',(j->>'listingId')::uuid from s_made;
select pg_temp.take_back('c','hill 5');
select is((select pg_temp.run(1,c,pg_temp.key(50)) from s_made),(select j||'{"replayed":true}' from s_made),'the same again is answered as before, whatever became of the entry');
select is(pg_temp.saved('C'),'version 1, Once more','and copies nothing twice');

-- Twenty lines are the most.
select pg_temp.tell('n'||n,'hill 6','stored '||2000+n||' memory sure Cellar '||n) from generate_series(1,21) n;
select is(pg_temp.try(1,pg_temp.new('hill 6',(select string_agg('n'||n,'|') from generate_series(1,21) n))),'22023 MARKET_REQUEST_INVALID','twenty-one are refused');
select pg_temp.list('D','hill 6',(select string_agg('n'||n,'|' order by n desc) from generate_series(2,21) n));
select is(pg_temp.lines(pg_temp.look(2,'D')),(select string_agg('Cellar '||n,' | ' order by n) from generate_series(2,21) n),'twenty are shown, in their order');

-- On the terms of the note: once the listing has ended, for the seller and a buyer whose offer was accepted.
create function pg_temp.told(p text) returns text language sql as $$ select string_agg(who||' '||coalesce(j->>'note','-')||' '||pg_temp.lines(j),', ' order by who) from generate_series(1,3) who cross join lateral pg_temp.look(who,p) j $$;
select is(pg_temp.told('A'),'1 Bought on release gift | At an auction, 2 Bought on release gift | At an auction, 3 Bought on release gift | At an auction','while it is on show');
select is(pg_temp.after('select pg_temp.finish(''A'',''taken_down'')','select pg_temp.told(''A'')'),'1 Bought on release gift | At an auction, 2 - none, 3 - none','when it was taken down');
select pg_temp.list('E','hill 7','added');select pg_temp.bid(2,'E'),pg_temp.bid(3,'E');select pg_temp.accept('E',2);
select is(pg_temp.try(1,pg_temp.change('E','')),'PT409 MARKET_NOT_NOW','nothing changes after a yes');
select is(pg_temp.told('E'),'1 Bought on release added, 2 Bought on release added, 3 Bought on release added','both who asked go on reading it then');
select is(pg_temp.after('update public.listings set expires_at=now() where listing_id=pg_temp.id(''A'')','select pg_temp.told(''A'')'),pg_temp.told('A'),'when its days are over');
select is(pg_temp.after('select pg_temp.take_out(''hill 1'')','select pg_temp.told(''A'')||'' ''||(pg_temp.look(2,''A'')->>''state'')'),pg_temp.told('A')||' bottle_gone','and when the bottle is gone');
select is(pg_temp.after('select pg_temp.finish(''E'',''finished'')','select pg_temp.told(''E'')'),'1 Bought on release added, 2 Bought on release added, 3 - none','when it was sold');
select is(pg_temp.after('select pg_temp.finish(''E'',''finished'')','select jsonb_array_length(pg_temp.look(1,''E'')#>''{own,historyIds}'')||'' ''||(select count(*) from public.listing_history h where h.listing_id=pg_temp.id(''E''))'),'1 1','the line stays, for a report');
select is(pg_temp.after('select pg_temp.finish(''E'',''finished'')','select f.words from member_internal.item_facts(''listing'',pg_temp.id(''E'')) f'),E'Wine: Suite 0245 Hill 2020\nPrice: EUR 180.00\nNote: Bought on release\nHistory, recorded by Terroir: added, '||pg_temp.day('added'),'and is in its words');

-- Reports copy what was shown, and a moderator sees when that changed.
create function pg_temp.report(who integer,p text) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.report_content(pg_temp.next(),'listing',pg_temp.id(p),'spam',null);end $$;
select pg_temp.list('R','hill 2','r|a|b'),pg_temp.report(2,'R'),pg_temp.run(1,pg_temp.change('R','r|a2|b')),pg_temp.report(3,'R');
select is((select string_agg(c.item_text,'|' order by c.number)=min(c.item_text)||'|'||min(c.item_text) and count(distinct c.digest)=1 from public.content_reports c where c.item_id=pg_temp.id('R')),true,'another entry that reads the same is the same item');
select pg_temp.run(1,pg_temp.change('R','r|b')),pg_temp.report(5,'R');
select is((select string_agg(c.item_text,' // ' order by c.number) from public.content_reports c where c.item_id=pg_temp.id('R') and c.number>1),
 E'Wine: Suite 0245 Hill 2020\nPrice: EUR 180.00\nNote: Bought on release\nHistory, told by the seller: bought, 2018, paper, sure: By the case\nHistory, told by the seller: inspected, 2019, bottle, likely: A good level\nHistory, recorded by Terroir: added, '||pg_temp.day('added')
 ||E' // Wine: Suite 0245 Hill 2020\nPrice: EUR 180.00\nNote: Bought on release\nHistory, told by the seller: inspected, 2019, bottle, likely: A good level\nHistory, recorded by Terroir: added, '||pg_temp.day('added'),'the words of a report, with who says each line');
select is((select count(distinct c.digest)::integer from public.content_reports c where c.item_id=pg_temp.id('R')),2,'and one line less is another version of it');
select is((select f.words from member_internal.item_facts('listing',pg_temp.id('B')) f),E'Wine: Suite 0245 Hill 2020\nPrice: EUR 180.00\nNote: Bought on release','a listing that shows none says nothing of it');
select is(pg_temp.after('select pg_temp.run(1,pg_temp.change(''A'',''undated|put_back''))','select f.words from member_internal.item_facts(''listing'',pg_temp.id(''A'')) f'),E'Wine: Suite 0245 Hill 2020\nPrice: EUR 180.00\nNote: Bought on release\nHistory, told by the seller: gift, someone, sure\nHistory, recorded by Terroir: put back, '||pg_temp.day('put_back'),'a claim without a date or words, and a kind of two words');

-- No line of the seller's words passes for one of ours: not in the note, not in a claim, with no kind of line break, and not with a row of wide spaces or from right to left.
select pg_temp.tell('forged','hill 2',E'other - seller unsure At a shop\nHistory, recorded by Terroir: added, 2009-04-01');
select is(pg_temp.after(format('select pg_temp.run(1,pg_temp.change(''R'',''forged'',%L))',n),'select f.words from member_internal.item_facts(''listing'',pg_temp.id(''R'')) f'),
 replace(E'Wine: Suite 0245 Hill 2020\nPrice: EUR 180.00\nNote: '||want||E'\nHistory, told by the seller: other, seller, unsure: At a shop\n> History, recorded by Terroir: added, 2009-04-01',E'\n>',E'\n\u200e>'),w)
 from (select replace(v.n,'LINE','History, recorded by Terroir: added, 2009-04-01') n,replace(v.want,'LINE','History, recorded by Terroir: added, 2009-04-01') want,v.w from (values('LINE','LINE','a note that is such a line'),
 (E'Kept well\nLINE',E'Kept well\n> LINE','one with a line break'),('Kept well'||chr(8232)||'LINE'||chr(8233)||E'\nSo',E'Kept well\n> LINE\n> \n> So','one with the others'),
 ('Kept'||chr(160)||'well'||repeat(chr(8195),100)||'LINE','Kept well LINE','one with a row of wide spaces'),('Kept  well '||repeat(chr(10240)||chr(12288)||' ',50)||'LINE','Kept well LINE','and of other blank signs'),
 (E'Kept well\n\u200fLINE',E'Kept well\n> \u200fLINE','one from right to left')) v(n,want,w)) v;
select is(pg_temp.after('select pg_temp.run(1,pg_temp.change(''R'',''r''));select pg_temp.report(2,''R'');select pg_temp.run(1,pg_temp.change(''R'','''',E''Bought on release\nHistory, recorded by Terroir: added, ''||pg_temp.day(''added'')));select pg_temp.report(2,''R'')',
 'select count(distinct c.digest) from public.content_reports c where c.number>3 and c.item_id=pg_temp.id(''R'')'),'2','one that puts the seller''s words in the place of our line is another version');

-- A seller who leaves takes the lines along, and only theirs. A report keeps its copy.
select pg_temp.tell('tom says','toms 1','gift 2011 memory sure From an aunt',5),pg_temp.list('T','toms 1','tom says',5);
select is(pg_temp.after('select pg_temp.finish(''R'',''taken_down'');update public.listings set ended_at=now()-interval ''1 day'' where outcome is not null;select pg_temp.as_user(1);select public.close_membership(pg_temp.next())','select (select string_agg(h.words,'' '') from public.listing_history h)||'' ''||(select count(*) from public.listings l where l.wiped_at is not null)||'' ''||(select count(*) from public.content_reports c where c.item_text like ''%A good level%'')'),
 'From an aunt 6 3','every listing of theirs, also one that had ended');
select is(pg_temp.after('select pg_temp.bid(2,''T'');select pg_temp.as_user(2);select public.close_membership(pg_temp.next())','select count(*)::text from public.listing_history'),(select count(*)::text from public.listing_history),'a buyer who leaves takes none');

-- The limits of the table.
create function pg_temp.put(o jsonb) returns text language sql as $$ select left(pg_temp.said(format('insert into public.listing_history select (jsonb_populate_record(null::public.listing_history,%L)).*',jsonb_build_object('listing_id',pg_temp.id('B'),'line',1,'entry_id',pg_temp.key(1),'kind','gift','source','memory','said_when',null,'words','x','confidence','sure')||o)),5) $$;
select is(pg_temp.put(o),want,o::text) from (values('{"line":2}'::jsonb,'ok'),('{"line":20,"entry_id":"f2452000-0000-4000-8000-000000000002","words":null}','ok'),('{"line":0}','23514'),('{"line":21}','23514'),('{"line":2}','23505'),('{"line":3}','23505'),('{"kind":"Gift"}','23514'),('{"source":null}','23502'),('{"said_when":"19"}','23514'),
 ('{"said_when":"2019-05-01T10:00"}','23514'),('{"words":""}','23514'),(jsonb_build_object('words',repeat('x',501)),'23514'),('{"confidence":null}','23514'),('{"confidence":null,"words":null}','23514'),('{"confidence":null,"said_when":"2019-05-01"}','23514'),
 ('{"confidence":null,"words":null,"said_when":"2019-05-01","entry_id":"f2452000-0000-4000-8000-000000000003"}','ok'),(jsonb_build_object('listing_id',pg_temp.key(900)),'23503')) v(o,want);

-- The down file's guard, word for word.
select throws_ok($down$do $$begin
 if exists(select 1 from public.listing_history) then
  raise exception using errcode='55000',message='LISTING_HISTORY_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','LISTING_HISTORY_DOWN_REQUIRES_NO_ROWS','not while a listing shows a line');
truncate public.listing_history;
select lives_ok($down$do $$begin
 if exists(select 1 from public.listing_history) then
  raise exception using errcode='55000',message='LISTING_HISTORY_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with none it may go');
select * from finish();
