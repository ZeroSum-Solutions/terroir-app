-- 0219: listings of sealed bottles, enquiries and offers. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix" are read by
-- src/test/contracts/pilot-listing-matrix.test.ts too, which holds them against the fake of the port.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
truncate public.listing_history,public.listing_offers,public.listing_enquiries,public.listings;
delete from public.moderator_grants;
\ir fixtures/0154_physical_stock.sql

-- 1 sam sells from a cellar of their own, 2 bea and 3 cal buy, 4 ned moderates, 5 ada has an old age answer, 6 sue is suspended, 7 has not
-- joined, 8 ben is blocked by sam, 9 wes withdrew his consent, 10 lea leaves.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select (case i when 1 then 'f1531000' else 'f2191000' end||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2192000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.cellar() returns uuid language sql immutable as $$ select 'f1544000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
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
create function pg_temp.keys(j jsonb) returns text language sql as $$ select string_agg(k,' ' order by k) from jsonb_object_keys(j) k $$;
-- Commands go to the function of their kind, as the route sends them.
create function pg_temp.run(who integer,k integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);
 return case when c->>'kind' in ('create_listing','change_listing') then public.save_listing(pg_temp.key(k),c) when c->>'kind' in ('end_listing','reopen_listing') then public.end_listing(pg_temp.key(k),c)
  when c->>'kind'='enquire' then public.send_enquiry(pg_temp.key(k),c) when c->>'kind'='answer_enquiry' then public.answer_enquiry(pg_temp.key(k),c)
  when c->>'kind'='make_offer' then public.make_offer(pg_temp.key(k),c) else public.settle_offer(pg_temp.key(k),c) end;end $$;
create function pg_temp.try(who integer,k integer,c jsonb) returns text language sql as $$ select pg_temp.said(format('select pg_temp.run(%s,%s,%L)',coalesce(who::text,'null'),k,c)) $$;
create function pg_temp.price(p_amount text,p_currency text default 'EUR') returns jsonb language sql as $$ select jsonb_build_object('amountMinor',p_amount,'currency',p_currency) $$;
create function pg_temp.new(p_bottle text,p_price jsonb default pg_temp.price('18000'),p_note text default 'Bought on release') returns jsonb language sql as $$
 select jsonb_build_object('kind','create_listing','bottleId',pg_temp.id(p_bottle),'wine',(select jsonb_build_object('wineId',e.wine_id,'editionId',e.edition_id) from public.wine_page_editions e where e.wine_id=pg_temp.id('hill')),'price',p_price,'note',p_note,'historyIds','[]'::jsonb) $$;
create function pg_temp.change(p_listing uuid,v integer,p_price jsonb,p_note text) returns jsonb language sql as $$
 select jsonb_build_object('kind','change_listing','listingId',p_listing,'seenVersion',v,'price',p_price,'note',p_note,'historyIds','[]'::jsonb) $$;
-- Both name the accepted offer that the seller's page shows: unless a test says another, the one that is accepted now.
create function pg_temp.yes(p_listing uuid) returns uuid language sql as $$ select o.offer_id from public.listing_offers o where o.listing_id=p_listing and o.state='accepted' $$;
create function pg_temp.finish(p_listing uuid,p_outcome text default 'taken_down') returns jsonb language sql as $$ select jsonb_build_object('kind','end_listing','listingId',p_listing,'outcome',p_outcome,'acceptedOfferId',pg_temp.yes(p_listing)) $$;
create function pg_temp.reopen(p_listing uuid) returns jsonb language sql as $$ select jsonb_build_object('kind','reopen_listing','listingId',p_listing,'acceptedOfferId',coalesce(pg_temp.yes(p_listing),pg_temp.key(900))) $$;
create function pg_temp.ask(p_listing uuid,p_words text default 'Is it still there?') returns jsonb language sql as $$ select jsonb_build_object('kind','enquire','listingId',p_listing,'words',p_words) $$;
create function pg_temp.reply(p_enquiry uuid) returns jsonb language sql as $$ select jsonb_build_object('kind','answer_enquiry','enquiryId',p_enquiry) $$;
create function pg_temp.offer(p_enquiry uuid,p_price jsonb,v integer default 1,p_terms text default 'market-terms-test-1') returns jsonb language sql as $$
 select jsonb_build_object('kind','make_offer','enquiryId',p_enquiry,'seenVersion',v,'price',p_price,'terms',p_terms) $$;
create function pg_temp.accept(p_offer uuid,p_terms text default 'market-terms-test-1') returns jsonb language sql as $$ select jsonb_build_object('kind','accept_offer','offerId',p_offer,'terms',p_terms) $$;
create function pg_temp.settle(p_kind text,p_offer uuid) returns jsonb language sql as $$ select jsonb_build_object('kind',p_kind,'offerId',p_offer) $$;
create function pg_temp.browse(who integer,p_wine uuid default null,p_seller uuid default null,p_after text default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_listings(p_wine,p_seller,p_after)->'body';end $$;
create function pg_temp.look(who integer,p_listing uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_listing(p_listing)->'body';end $$;
create function pg_temp.mine(who integer) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_my_listings(null)->'body';end $$;
create function pg_temp.asked(who integer,p_side text,p_listing uuid default null) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_enquiries(p_side,p_listing,null)->'body';end $$;
create function pg_temp.enquiry(who integer,p_enquiry uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_enquiry(p_enquiry)->'body';end $$;
create function pg_temp.bottle(who integer,p_bottle uuid) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_bottle_to_list(p_bottle)->'body';end $$;
-- The state of a listing for one reader, or the refusal without its number.
create function pg_temp.sees(who integer,p_listing uuid) returns text language plpgsql as $$
begin return pg_temp.look(who,p_listing)->>'state';exception when others then return sqlerrm;end $$;
create function pg_temp.offers(p_listing uuid) returns text language sql as $$ select string_agg(o.state,' ' order by o.made_at,o.offer_id) from public.listing_offers o where o.listing_id=p_listing $$;
create function pg_temp.hide(p_kind text,p_item uuid,p_number integer default 1,p_action text default 'hide') returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values(p_kind,p_item,p_number,p_action,case when p_action='hide' then 'spam' end,'x',1,pg_temp.actor(4),pg_temp.member(4)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,10) i where i<>7;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0219-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(2,10) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null from (values(1,'sam_0219'),(2,'bea_0219'),(3,'cal_0219'),(4,'ned_0219'),(5,'ada_0219'),(6,'sue_0219'),(8,'ben_0219'),(9,'wes_0219'),(10,'lea_0219')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(4));
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(8));
select pg_temp.as_user(9);select public.set_member_consent(pg_temp.key(21),false,'membership-test-1');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(5),'age-0','US','local-synthetic');
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values('member_profile',pg_temp.member(6),1,'suspend','spam','x',1,pg_temp.actor(4),pg_temp.member(4),pg_temp.actor(6));

-- The collection's own commands: a wine with a page, one without, one place and their bottles.
create function pg_temp.stock(k integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(1);return public.pilot_commit_collection(pg_temp.cellar(),null,pg_temp.key(k),'{"version":1}'::jsonb||c);end $$;
create function pg_temp.wine(k integer,n text) returns uuid language sql as $$ select (pg_temp.stock(k,jsonb_build_object('kind','identity','producerName','Made up','wineName',n,'vintageKind','year','vintageYear',2020,
 'volumeMl',750,'sourceRef','Secret source','rights','owner-created','consent',true,'consentVersion','collection-v1'))->>'packageId')::uuid $$;
insert into s_id values('hill pack',pg_temp.wine(30,'Hill')),('bare pack',pg_temp.wine(31,'Bare'));
insert into s_id values('cellar',(pg_temp.stock(32,'{"kind":"location","name":"Secret cellar","parentLocationId":null,"locationKind":"personal_cellar"}')->>'locationId')::uuid);
create function pg_temp.add(k integer,package text,n integer) returns jsonb language sql as $$ select pg_temp.stock(k,jsonb_build_object('kind','add','packageId',pg_temp.id(package),'packageCount',n,'locationId',pg_temp.id('cellar'),
 'sourceRef','Secret source','consent',true,'consentVersion','collection-v1'))->'bottleIds' $$;
insert into s_id select 'b'||n,(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(33,'hill pack',12)) with ordinality l(b,n);
insert into s_id select 'bare',(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.add(34,'bare pack',1)) l(b);
insert into s_id values('hill',gen_random_uuid());
insert into public.wine_pages(wine_id,added_by,producer,name) values(pg_temp.id('hill'),pg_temp.member(2),'Suite 0219','Hill');
insert into public.wine_page_editions(wine_id,year) values(pg_temp.id('hill'),2020);
select pg_temp.as_user(1);
select isnt(public.link_own_wine(pg_temp.key(35),jsonb_build_object('kind','link','owner',jsonb_build_object('tenantId',pg_temp.cellar(),'venueId',null),'packageId',pg_temp.id('hill pack'),'wineId',pg_temp.id('hill'))),null,'the wine gets its page');
update public.scope_grants set can_service=true where tenant_id=pg_temp.cellar();
-- The real way to open a bottle.
create function pg_temp.open(k integer,p_bottle text) returns text language plpgsql as $$ declare b public.physical_bottles%rowtype;j jsonb;begin
 perform pg_temp.as_user(1);select * into b from public.physical_bottles where id=pg_temp.id(p_bottle);
 j:=public.pilot_commit_physical_service(pg_temp.cellar(),null,pg_temp.key(k),jsonb_build_object('version',1,'operationKey',pg_temp.key(k),'actorId',pg_temp.actor(1),'tenantId',pg_temp.cellar(),'venueId',null,'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,
  'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,'kind','open','preservationMethod','argon'));
 set constraints all immediate;set constraints all deferred;
 return j#>>'{postState,status}';end $$;
-- Every stock row that a listing could have touched.
create function pg_temp.stock_now() returns text language sql as $$ select md5(coalesce((select string_agg(b::text,'|' order by b.id) from public.physical_bottles b),'')||coalesce((select string_agg(s::text,'|' order by s.id) from public.stock_lots s),'')) $$;
create temporary table s_stock as select pg_temp.stock_now() was;

-- Off until somebody turns it on.
select is((select string_agg(kind||' '||is_on,', ' order by kind) from public.surface_switches where kind like 'listing%'),'listing false, listing_enquiry false','both kinds land switched off');
select is(pg_temp.try(1,40,pg_temp.new('b1')),'42501 SAFETY_NOT_OPEN','so nothing is listed');
select is(pg_temp.said(format('select pg_temp.bottle(1,%L)',b)),'42501 SAFETY_NOT_OPEN',w) from (values(pg_temp.id('b1'),'and the page of a bottle says so before anybody types'),(pg_temp.key(900),'also of one that is not there')) v(b,w);
update public.surface_switches set is_on=true where kind='listing';

-- Rights.
select is((select string_agg(t||' '||r||':'||p,' ') from unnest(array['listings','listing_enquiries','listing_offers']) t,unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete']) p
 where has_table_privilege(r,'public.'||t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class where relnamespace='public'::regnamespace and relname in ('listings','listing_enquiries','listing_offers') and relrowsecurity),3,'row security is on');
create temporary view s_functions as select p.oid,p.proname,p.prosecdef,p.proconfig from pg_proc p where p.pronamespace='public'::regnamespace
 and p.proname in ('save_listing','end_listing','send_enquiry','answer_enquiry','make_offer','settle_offer','read_listings','read_listing','read_my_listings','read_enquiries','read_enquiry','read_bottle_to_list');
select is((select count(*)::text||' '||string_agg(distinct r,',') from s_functions p,unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,p.oid,'execute')),'12 authenticated','twelve functions, for signed-in people');
select is((select count(*)::integer from s_functions where prosecdef and proconfig=array['search_path=""']),12,'each as its owner, with an empty search path');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and nobody the inner ones');
select is((select string_agg(table_name||'.'||column_name,' ') from information_schema.columns where table_schema='public' and table_name in ('listings','listing_enquiries','listing_offers')
 and column_name ~ 'pay|paid|ship|order|sold|escrow|fee|cost|value|deliver'),null,'no column speaks of payment, shipping, cost or value');

-- A bottle, listed.
select is(pg_temp.keys(pg_temp.bottle(1,pg_temp.id('b1'))),'bottleId listingId sizeMl state vintageMissing wine','what the form gets');
select is(pg_temp.bottle(1,pg_temp.id('b1'))-'wine',jsonb_build_object('bottleId',pg_temp.id('b1'),'sizeMl',750,'vintageMissing',false,'state','ready','listingId',null),'it can be listed');
select is(pg_temp.bottle(1,pg_temp.id('bare'))->>'state','wine_needed','one without a page can not yet');
select is(pg_temp.said(format('select pg_temp.bottle(2,%L)',pg_temp.id('b1'))),'42501 MARKET_NOT_FOUND','and it is nobody else''s to list');
create temporary table s_made as select pg_temp.run(1,41,pg_temp.new('b1')) j;
insert into s_id select 'l1',(j->>'listingId')::uuid from s_made;
select is((select j-'expiresAt'-'listingId' from s_made),jsonb_build_object('version',1,'operationKey',pg_temp.key(41),'replayed',false,'kind','create_listing','bottleId',pg_temp.id('b1'),'listingVersion',1),'what the seller is told');
select is(pg_temp.run(1,41,pg_temp.new('b1')),(select j||'{"replayed":true}' from s_made),'the same key says the same, once');
select is(pg_temp.try(1,41,pg_temp.new('b2')),'23505 MARKET_KEY_CONFLICT','and not for another bottle');
select is(pg_temp.bottle(1,pg_temp.id('b1'))->>'state','listed','the form knows');
select is(pg_temp.try(1,42,c),want,w) from (values
 (pg_temp.new('b1'),'PT409 MARKET_BOTTLE_LISTED','it is listed once'),(pg_temp.new('bare'),'PT409 MARKET_WINE_NEEDED','a bottle without a page'),
 (pg_temp.new('b2')||jsonb_build_object('bottleId',pg_temp.key(900)),'42501 MARKET_NOT_FOUND','no such bottle'),(pg_temp.new('b2')||jsonb_build_object('historyIds',jsonb_build_array(pg_temp.key(1))),'PT409 MARKET_HISTORY_CHANGED','an entry that isn''t in the history of the bottle'),
 (pg_temp.new('b2','{"amountMinor":"180.5","currency":"EUR"}'),'22023 MARKET_REQUEST_INVALID','a price in parts'),(pg_temp.new('b2','{"amountMinor":"x","currency":"EUR"}'),'22023 MARKET_REQUEST_INVALID','a price in letters'),
 (pg_temp.new('b2','{"amountMinor":18000,"currency":"EUR"}'),'22023 MARKET_REQUEST_INVALID','a price as a number'),(pg_temp.new('b2',pg_temp.price('0')),'22023 MARKET_REQUEST_INVALID','nothing as a price'),
 (pg_temp.new('b2',pg_temp.price('1','XXX')),'22023 MARKET_REQUEST_INVALID','a currency we do not know'),(pg_temp.new('b2',null,' x'),'22023 MARKET_REQUEST_INVALID','a note with a space before it'),
 (pg_temp.new('b2',null,repeat('x',1001)),'22023 MARKET_REQUEST_INVALID','a long note'),(pg_temp.new('b2')||'{"more":1}','22023 MARKET_REQUEST_INVALID','one key more'),(pg_temp.new('b2')-'note','22023 MARKET_REQUEST_INVALID','one key less'),
 (pg_temp.new('b2')-'wine','22023 MARKET_REQUEST_INVALID','no wine named'),(jsonb_set(pg_temp.new('b2'),'{wine,wineId}',to_jsonb(pg_temp.key(900))),'PT409 MARKET_LISTING_CHANGED','another wine than the bottle is linked to now'),
 (jsonb_set(pg_temp.new('b2'),'{wine,editionId}','null'),'PT409 MARKET_LISTING_CHANGED','the same wine, but another vintage than the seller saw'),
 ('null','22023 MARKET_REQUEST_INVALID','nothing')) v(c,want,w);
select is(pg_temp.try(2,42,pg_temp.new('b2')),'42501 MARKET_NOT_FOUND','somebody else''s bottle');
select is(pg_temp.after('select pg_temp.open(43,''b2'')','select pg_temp.try(1,42,pg_temp.new(''b2''))||'' ''||(pg_temp.bottle(1,pg_temp.id(''b2''))->>''state'')'),'PT409 MARKET_BOTTLE_GONE bottle_gone','one that was opened');
select is(pg_temp.try(who,42,pg_temp.new('b2')),want,w) from (values(5,'42501 PEOPLE_AGE_NEEDED','an old age answer'),(6,'42501 SAFETY_SUSPENDED','a suspended member'),(7,'42501 PEOPLE_NOT_JOINED','whoever has not joined'),(null,'42501 SETUP_AUTH_REQUIRED','nobody')) v(who,want,w);
select is(pg_temp.said(format('select %s',c)),want,w) from (values
 ('pg_temp.browse(5)','42501 PEOPLE_AGE_NEEDED','an old age answer reads nothing'),('pg_temp.browse(7)','42501 PEOPLE_NOT_JOINED','nor whoever has not joined'),('pg_temp.browse(null)','42501 SETUP_AUTH_REQUIRED','nor a visitor'),
 ('pg_temp.look(2,null)','22023 MARKET_REQUEST_INVALID','no listing named'),('pg_temp.browse(2,null,null,''x'')','22023 MARKET_REQUEST_INVALID','a mark that is none'),('pg_temp.asked(2,''both'')','22023 MARKET_REQUEST_INVALID','no such side')) v(c,want,w);

-- A cellar that is no longer the seller's own.
select is(pg_temp.after(q,'select pg_temp.try(1,42,pg_temp.new(''b2''))'),'42501 MARKET_NOT_FOUND',w) from (values
 (format('update public.scope_grants set revoked_at=clock_timestamp(),revoked_by_actor_id=actor_id where tenant_id=%L',pg_temp.cellar()),'a grant that was taken back'),(format('update public.tenants set archived_at=clock_timestamp() where id=%L',pg_temp.cellar()),'a cellar that was closed')) v(q,w);

-- What another member gets: these keys and no more.
select is(jsonb_array_length(pg_temp.browse(2)->'rows'),1,'another member finds it');
select is(pg_temp.keys(pg_temp.browse(2)),'next rows','a page');
select is(pg_temp.keys(pg_temp.browse(2)->'rows'->0),'bottleGone expiresAt listedAt listingId price seller sizeMl state wine','a card');
select is(pg_temp.keys(pg_temp.look(2,pg_temp.id('l1'))),'bottleGone enquiryId expiresAt history listedAt listingId listingVersion note own price seller sizeMl state wine','the listing');
select is(pg_temp.look(2,pg_temp.id('l1'))->'own','null','without what is the seller''s');
select is(position('Secret' in pg_temp.look(2,pg_temp.id('l1'))::text||pg_temp.browse(2)::text)+position(pg_temp.id('b1')::text in pg_temp.look(2,pg_temp.id('l1'))::text||pg_temp.browse(2)::text),0,'no place, no source and not even the bottle''s id');
select is(pg_temp.look(1,pg_temp.id('l1'))->'own',jsonb_build_object('bottleId',pg_temp.id('b1'),'hidden',false,'outcome',null,'enquiries',0,'waitingOffers',0,'historyIds','[]'::jsonb,'acceptedOfferId',null),'the seller''s part');
select is(jsonb_array_length(pg_temp.browse(2,pg_temp.id('hill'))->'rows')||' '||jsonb_array_length(pg_temp.browse(2,pg_temp.key(900))->'rows')||' '||jsonb_array_length(pg_temp.browse(2,null,pg_temp.member(1))->'rows')||' '||jsonb_array_length(pg_temp.browse(2,null,pg_temp.member(2))->'rows'),
 '1 0 1 0','by wine and by seller');
select is(jsonb_array_length(pg_temp.browse(8)->'rows')||' '||pg_temp.sees(8,pg_temp.id('l1')),'0 MARKET_NOT_FOUND','a blocked person finds nothing');

-- A question. Its own switch.
select is(pg_temp.try(2,50,pg_temp.ask(pg_temp.id('l1'))),'42501 SAFETY_NOT_OPEN','enquiries are off by themselves');
update public.surface_switches set is_on=true where kind='listing_enquiry';
insert into s_id select 'q2',(pg_temp.run(2,50,pg_temp.ask(pg_temp.id('l1'),'Can I see the label?'))->>'enquiryId')::uuid;
insert into s_id select 'q3',(pg_temp.run(3,51,pg_temp.ask(pg_temp.id('l1')))->>'enquiryId')::uuid;
select is(pg_temp.try(who,52,pg_temp.ask(pg_temp.id('l1'))),want,w) from (values(2,'PT409 MARKET_ENQUIRED','once each'),(1,'22023 MARKET_SELF','not the seller'),(8,'42501 MARKET_NOT_FOUND','not whom the seller blocked')) v(who,want,w);
select is(pg_temp.try(9,52,pg_temp.ask(pg_temp.id('l1'))) like '42501 %',true,'nor who took their consent back');
select is(jsonb_array_length(pg_temp.asked(1,'selling')->'rows')||' '||jsonb_array_length(pg_temp.asked(2,'buying')->'rows')||' '||jsonb_array_length(pg_temp.asked(2,'selling')->'rows'),'2 1 0','both lists');
select is(pg_temp.keys(pg_temp.enquiry(1,pg_temp.id('q2'))),'askedAt buyer chatId enquiryId hidden listing listingId offer side words','an enquiry');
select is(pg_temp.enquiry(1,pg_temp.id('q2'))->>'words','Can I see the label?','the seller reads it');
select is(pg_temp.said(format('select pg_temp.enquiry(3,%L)',pg_temp.id('q2'))),'42501 MARKET_NOT_FOUND','another buyer does not');
select is(pg_temp.said(format('select pg_temp.enquiry(4,%L)',pg_temp.id('q2'))),'42501 MARKET_NOT_FOUND','nor a moderator');

-- The seller answers: one chat, with both in it.
insert into s_id select 'chat2',(pg_temp.run(1,53,pg_temp.reply(pg_temp.id('q2')))->>'chatId')::uuid;
select is((select string_agg(joined::text,' ')||' '||count(*) from public.conversation_members where chat_id=pg_temp.id('chat2')),'true true 2','a chat for the two');
select is(pg_temp.run(1,54,pg_temp.reply(pg_temp.id('q2')))->>'chatId',pg_temp.id('chat2')::text,'answered again, it is the same one');
select is(pg_temp.try(2,55,pg_temp.reply(pg_temp.id('q2'))),'42501 MARKET_NOT_FOUND','the buyer can not answer for the seller');
update public.surface_switches set is_on=true where kind='message';
create function pg_temp.chats(who integer) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return jsonb_build_object('list',public.read_my_chats(null),'chat',public.read_chat(pg_temp.id('chat2'),null));end $$;
select is(jsonb_array_length(pg_temp.chats(1)#>'{list,rows}')||' '||jsonb_array_length(pg_temp.chats(2)#>'{chat,messages}')||' '||(pg_temp.chats(2)#>>'{chat,chat,state}'),'1 0 open','each opens it, empty, in Inbox');
create function pg_temp.send(who integer,k integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return public.send_message(pg_temp.key(k),jsonb_build_object('kind','send','to',jsonb_build_object('kind','chat','chatId',pg_temp.id('chat2')),'text','Hello','wine',null,'photos','[]'::jsonb))->>'chatId';end $$;
select is(pg_temp.send(2,56)||' '||pg_temp.send(1,57),pg_temp.id('chat2')||' '||pg_temp.id('chat2'),'and both write in it');

-- A yes in a chat that is there already, as a request or as one that was open: no message came, so it keeps its place in Inbox.
create function pg_temp.old_chat(who integer,p_joined boolean,c jsonb) returns text language plpgsql as $$ declare chat uuid;answered uuid;begin
 delete from public.messages;update public.listing_enquiries set chat_id=null;delete from public.conversation_members;delete from public.room_marks;delete from public.club_rooms;delete from public.conversations;
 insert into public.conversations(at) values('2026-01-02T03:04:05Z') returning chat_id into chat;
 insert into public.conversation_members(chat_id,member_id,other_id,joined) values(chat,pg_temp.member(who),pg_temp.member(1),true),(chat,pg_temp.member(1),pg_temp.member(who),p_joined);
 answered:=(pg_temp.run(1,157,c)->>'chatId')::uuid;
 return (answered=chat)||' '||(select (k.at='2026-01-02T03:04:05Z')||' '||(select bool_and(m.joined) from public.conversation_members m where m.chat_id=chat) from public.conversations k where k.chat_id=chat);end $$;
select is(pg_temp.after('select 1',format('select pg_temp.old_chat(2,%L,%L)',joined,pg_temp.reply(pg_temp.id('q2')))),'true true true',w) from (values(false,'an answer to who had written a request keeps the time of the chat'),(true,'and to who had an open one')) v(joined,w);

-- Offers.
select is(pg_temp.try(who,157,c),want,w) from (values
 (2,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15000'),2),'PT409 MARKET_LISTING_CHANGED','a listing they have not seen'),(2,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15000'),1,'old'),'PT409 MARKET_TERMS_CHANGED','old terms'),
 (2,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15000','USD')),'22023 MARKET_REQUEST_INVALID','another currency'),(3,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15000')),'42501 MARKET_NOT_FOUND','on somebody else''s enquiry'),
 (1,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15000')),'42501 MARKET_NOT_FOUND','the seller''s own')) v(who,c,want,w);
insert into s_id select 'o0',(pg_temp.run(2,58,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('14000')))->>'offerId')::uuid;
insert into s_id select 'o2',(pg_temp.run(2,59,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15000')))->>'offerId')::uuid;
insert into s_id select 'o3',(pg_temp.run(3,60,pg_temp.offer(pg_temp.id('q3'),pg_temp.price('16000')))->>'offerId')::uuid;
select is(pg_temp.offers(pg_temp.id('l1')),'withdrawn waiting waiting','a new offer takes the place of one''s last');
select is(pg_temp.keys(pg_temp.enquiry(1,pg_temp.id('q3'))->'offer'),'madeAt offerId price settledAt state wineChanged','an offer');
select is(pg_temp.enquiry(1,pg_temp.id('q3'))#>'{offer,price}',pg_temp.price('16000'),'at its price');
select is(pg_temp.mine(1)#>'{rows,0,own}',jsonb_build_object('bottleId',pg_temp.id('b1'),'hidden',false,'outcome',null,'enquiries',2,'waitingOffers',2,'acceptedOfferId',null),'counted for the seller');
select is(pg_temp.try(who,61,c),want,w) from (values(2,pg_temp.accept(pg_temp.id('o2')),'42501 MARKET_NOT_FOUND','the buyer can not accept'),(3,pg_temp.settle('withdraw_offer',pg_temp.id('o2')),'42501 MARKET_NOT_FOUND','nor another withdraw it'),
 (1,pg_temp.accept(pg_temp.id('o0')),'PT409 MARKET_OFFER_GONE','one that was withdrawn'),(1,pg_temp.accept(pg_temp.id('o2'),'old'),'PT409 MARKET_TERMS_CHANGED','old terms')) v(who,c,want,w);

-- What undoes each of them, and is then undone here.
select is(pg_temp.after(format('select pg_temp.run(1,62,%L)',pg_temp.settle('decline_offer',pg_temp.id('o2'))),'select pg_temp.offers(pg_temp.id(''l1''))'),'withdrawn declined waiting','the seller says no to one');
select is(pg_temp.after(format('select pg_temp.run(1,62,%L)',pg_temp.change(pg_temp.id('l1'),1,pg_temp.price('17000'),'Bought on release')),'select pg_temp.offers(pg_temp.id(''l1''))||'' ''||(pg_temp.look(2,pg_temp.id(''l1''))->>''listingVersion'')'),
 'withdrawn closed closed 2','another price closes what waits');
select is(pg_temp.after(format('select pg_temp.run(1,62,%L)',pg_temp.change(pg_temp.id('l1'),1,pg_temp.price('18000'),'Bought on release')),'select pg_temp.offers(pg_temp.id(''l1''))||'' ''||(pg_temp.look(2,pg_temp.id(''l1''))->>''listingVersion'')'),
 'withdrawn waiting waiting 1','saved as it was, nothing closes');
select is(pg_temp.after(format('select pg_temp.run(1,62,%L)',pg_temp.finish(pg_temp.id('l1'))),'select pg_temp.offers(pg_temp.id(''l1''))||'' ''||pg_temp.sees(4,pg_temp.id(''l1''))||'' ''||pg_temp.sees(2,pg_temp.id(''l1''))||'' ''||(pg_temp.bottle(1,pg_temp.id(''b1''))->>''state'')'),
 'withdrawn closed closed MARKET_NOT_FOUND ended ready','taken down: gone for others, and the bottle may be listed again');
select is(pg_temp.try(1,62,pg_temp.finish(pg_temp.id('l1'),'finished')),'PT409 MARKET_NOT_NOW','nothing is finished that was not agreed');
select is(pg_temp.try(1,62,pg_temp.reopen(pg_temp.id('l1'))),'PT409 MARKET_NOT_NOW','nor open again that is open');
select is(pg_temp.after('update public.listings set expires_at=clock_timestamp()','select pg_temp.sees(2,pg_temp.id(''l1''))||'' ''||pg_temp.sees(4,pg_temp.id(''l1''))||'' ''||jsonb_array_length(pg_temp.browse(4)->''rows'')||'' ''||pg_temp.try(1,62,pg_temp.accept(pg_temp.id(''o2'')))||'' ''||pg_temp.try(1,63,pg_temp.change(pg_temp.id(''l1''),1,pg_temp.price(''18000''),''Bought on release''))'),
 'expired MARKET_NOT_FOUND 0 PT409 MARKET_NOT_NOW ok','its days are over, until the seller saves it again');

select is(pg_temp.after('select 1',format('select pg_temp.old_chat(2,false,%L)',pg_temp.accept(pg_temp.id('o2')))),'true true true','a yes to an offer keeps the time of a request that was there');
-- A block during an offer.
select is(pg_temp.after('select pg_temp.as_user(2);select public.set_member_contact(pg_temp.key(64),''block'',pg_temp.member(1))',
 'select pg_temp.offers(pg_temp.id(''l1''))||'' ''||pg_temp.sees(2,pg_temp.id(''l1''))||'' ''||pg_temp.try(1,65,pg_temp.accept(pg_temp.id(''o2'')))||'' ''||jsonb_array_length(pg_temp.asked(1,''selling'')->''rows'')||'' ''||pg_temp.try(1,66,pg_temp.accept(pg_temp.id(''o3'')))'),
 'withdrawn closed waiting MARKET_NOT_FOUND 42501 MARKET_NOT_FOUND 1 ok','it ends that offer alone, and the two are gone for each other');
select is(pg_temp.after(format('select pg_temp.run(1,64,%L);select public.set_member_contact(pg_temp.key(65),''block'',pg_temp.member(2))',pg_temp.accept(pg_temp.id('o2'))),'select pg_temp.offers(pg_temp.id(''l1''))||'' ''||pg_temp.sees(3,pg_temp.id(''l1''))'),
 'withdrawn closed closed open','an accepted one too, and it is on show again');

-- Whoever may not reach the other person waits on none of their rows, so how long a no takes says nothing. A row lock leaves its
-- mark in xmax, also when it is undone. The rows are written anew first, because the marks of what came before stay on them.
create function pg_temp.waits_on(who integer,other integer,c jsonb) returns text language plpgsql as $$ declare answer text;person public.member_profiles;listing public.listings;begin
 set local session_replication_role=replica;
 delete from public.member_profiles p where p.member_id=pg_temp.member(other) returning * into person;insert into public.member_profiles values(person.*);
 delete from public.listings l where l.listing_id=pg_temp.id('l1') returning * into listing;insert into public.listings values(listing.*);
 set local session_replication_role=origin;answer:=pg_temp.try(who,67,c);
 return answer||(select ' '||(p.xmax<>'0'::xid)||' '||(l.xmax<>'0'::xid) from public.member_profiles p,public.listings l where p.member_id=person.member_id and l.listing_id=listing.listing_id);end $$;
select is(pg_temp.after(first,format('select pg_temp.waits_on(%s,%s,%L)',who,other,c)),want,w) from (values
 ('select 1',8,1,pg_temp.ask(pg_temp.id('l1')),'42501 MARKET_NOT_FOUND false false','whom the seller blocked asks'),
 ('select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(64),''block'',pg_temp.member(2))',2,1,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15500')),'42501 MARKET_NOT_FOUND false false','or offers on what they asked before'),
 ('select pg_temp.as_user(2);select public.set_member_contact(pg_temp.key(64),''block'',pg_temp.member(1))',1,2,pg_temp.accept(pg_temp.id('o2')),'42501 MARKET_NOT_FOUND false false','a seller says yes to who blocked them'),
 ('select pg_temp.as_user(2);select public.set_member_contact(pg_temp.key(64),''block'',pg_temp.member(1))',1,2,pg_temp.reply(pg_temp.id('q2')),'42501 MARKET_NOT_FOUND false false','or answers them'),
 ('select 1',4,1,pg_temp.ask(pg_temp.id('l1')),'ok true true','who may ask does take both')) v(first,who,other,c,want,w);

-- Nor does whoever may not act now. Their own standing and the switch are asked before any wait.
create function pg_temp.suspend(who integer) returns text language sql as $$ select format('insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values(''member_profile'',%L,1,''suspend'',''spam'',''x'',1,%L,%L,%L)',pg_temp.member(who),pg_temp.actor(4),pg_temp.member(4),pg_temp.actor(who)) $$;
create function pg_temp.old_age(who integer) returns text language sql as $$ select format('set local session_replication_role=replica;update public.age_confirmations set rule_version=''age-0'' where member_id=%L;set local session_replication_role=origin',pg_temp.member(who)) $$;
select is(pg_temp.after(stop.first,format('select pg_temp.waits_on(%s,%s,%L)',v.who,v.other,v.c)),'42501 '||stop.want||' false false',v.w||', '||stop.w) from (values
 (3,1,pg_temp.ask(pg_temp.id('l1')),'asks'),(2,1,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15500')),'offers'),(1,2,pg_temp.reply(pg_temp.id('q2')),'answers'),(1,2,pg_temp.accept(pg_temp.id('o2')),'says yes')) v(who,other,c,w)
 cross join lateral (values(pg_temp.suspend(v.who),'SAFETY_SUSPENDED','while suspended'),(pg_temp.old_age(v.who),'PEOPLE_AGE_NEEDED','with an old age answer'),
 ('update public.surface_switches set is_on=false where kind=''listing_enquiry''','SAFETY_NOT_OPEN','while questions are off')) stop(first,want,w);

-- The same mark says what a command holds until it is done, so nobody changes it between the check and the save.
create function pg_temp.holds(t text,k text,v uuid,q text) returns text language plpgsql as $$ declare answer text;kept jsonb;begin
 set local session_replication_role=replica;execute format('delete from public.%I x where %I=%L returning to_jsonb(x)',t,k,v) into kept;
 execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I,%L)',t,t,kept);set local session_replication_role=origin;
 execute q;execute format('select (xmax<>''0''::xid)::text from public.%I where %I=%L',t,k,v) into answer;return answer;end $$;
select is(pg_temp.after('select 1',format('select pg_temp.holds(%L,%L,%L,%L)',t,k,v,q)),'true',w) from (values
 ('member_profiles','member_id',pg_temp.member(3),'select pg_temp.as_user(3);select public.set_member_consent(pg_temp.key(78),false,''membership-test-1'')','taking consent back waits for whoever holds the person, such as a yes to their offer'),
 ('scope_grants','tenant_id',pg_temp.cellar(),format('select pg_temp.run(1,78,%L)',pg_temp.new('b2')),'listing a bottle holds the seller''s right to the cellar'),
 ('tenants','id',pg_temp.cellar(),format('select pg_temp.run(1,78,%L)',pg_temp.new('b2')),'and the cellar')) v(t,k,v,q,w);

-- The bottle is opened, the real way. Nothing in its way, and the listing is marked.
select is(pg_temp.after('select pg_temp.open(66,''b1'')','select pg_temp.offers(pg_temp.id(''l1''))||'' ''||pg_temp.sees(2,pg_temp.id(''l1''))||'' ''||(pg_temp.look(1,pg_temp.id(''l1''))->>''bottleGone'')||'' ''||pg_temp.try(1,67,pg_temp.accept(pg_temp.id(''o2'')))
 ||'' ''||pg_temp.try(3,68,pg_temp.offer(pg_temp.id(''q3''),pg_temp.price(''1'')))||'' ''||jsonb_array_length(pg_temp.browse(4)->''rows'')||'' ''||(select status from public.physical_bottles where id=pg_temp.id(''b1''))'),
 'withdrawn closed closed bottle_gone true PT409 MARKET_OFFER_GONE PT409 MARKET_NOT_NOW 0 open','an opened bottle flags its listing and takes no offers');
select is(pg_temp.after(format('select pg_temp.run(1,69,%L);select pg_temp.open(66,''b1'')',pg_temp.accept(pg_temp.id('o2'))),'select pg_temp.offers(pg_temp.id(''l1''))||'' ''||(pg_temp.look(2,pg_temp.id(''l1''))->>''state'')||'' ''||(pg_temp.look(2,pg_temp.id(''l1''))->>''bottleGone'')||'' ''||pg_temp.try(1,70,pg_temp.reopen(pg_temp.id(''l1'')))'),
 'withdrawn accepted closed agreed true PT409 MARKET_NOT_NOW','what was agreed stays, says so, and is not listed again');

-- A profile that closes.
select is(pg_temp.after('select pg_temp.as_user(2);select public.close_membership(pg_temp.key(71))','select pg_temp.offers(pg_temp.id(''l1''))||'' ''||jsonb_array_length(pg_temp.asked(1,''selling'')->''rows'')||'' ''||(select (words is null)::text from public.listing_enquiries where enquiry_id=pg_temp.id(''q2''))'),
 'withdrawn closed waiting 1 true','a buyer who leaves takes their words and their offer');
select is(pg_temp.after('select pg_temp.as_user(1);select public.close_membership(pg_temp.key(71))','select pg_temp.offers(pg_temp.id(''l1''))||'' ''||pg_temp.sees(2,pg_temp.id(''l1''))||'' ''||(select concat_ws(''/'',outcome,(note is null)::text,(amount_minor is null)::text) from public.listings where listing_id=pg_temp.id(''l1''))'),
 'withdrawn closed closed MARKET_NOT_FOUND taken_down/true/true','a seller who leaves takes the listing');

-- Reports and hiding.
create function pg_temp.report(who integer,k integer,p_kind text,p_item uuid) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.report_content(pg_temp.key(k),p_kind,p_item,'spam',null);return 'reported';exception when others then return sqlerrm;end $$;
select is(pg_temp.report(who,k,kind,item),want,w) from (values(3,72,'listing',pg_temp.id('l1'),'reported','a member reports a listing'),(1,73,'listing_enquiry',pg_temp.id('q2'),'reported','the seller reports an enquiry'),
 (3,74,'listing_enquiry',pg_temp.id('q2'),'SAFETY_NOT_FOUND','nobody else can'),(8,75,'listing',pg_temp.id('l1'),'reported','whom the seller blocked still may')) v(who,k,kind,item,want,w);
select is((select item_text from public.content_reports where kind='listing' order by number limit 1),E'Wine: Suite 0219 Hill 2020\nPrice: EUR 180.00\nNote: Bought on release','the desk gets the words and the price');
select is((select 'a member '||bool_or(member_internal.is_party(pg_temp.actor(2),'listing',pg_temp.id('l1')))||', another '||bool_or(member_internal.is_party(pg_temp.actor(4),'listing',pg_temp.id('l1')))||', the seller '||bool_or(member_internal.is_party(pg_temp.actor(1),'listing_enquiry',pg_temp.id('q2')))),'a member true, another false, the seller true','who asked can not judge it');
select is(pg_temp.after('select pg_temp.hide(''listing'',pg_temp.id(''l1''))','select pg_temp.sees(2,pg_temp.id(''l1''))||'' ''||pg_temp.sees(1,pg_temp.id(''l1''))||'' ''||(pg_temp.mine(1)#>>''{rows,0,own,hidden}'')||'' ''||pg_temp.try(1,76,pg_temp.accept(pg_temp.id(''o2'')))||'' ''||pg_temp.try(1,77,pg_temp.finish(pg_temp.id(''l1'')))'),
 'MARKET_NOT_FOUND MARKET_NOT_FOUND true 42501 MARKET_NOT_FOUND ok','a hidden one is gone, says so to its seller, and can only be taken down');
select is(pg_temp.after('select pg_temp.hide(''listing_enquiry'',pg_temp.id(''q2''))','select jsonb_array_length(pg_temp.asked(1,''selling'')->''rows'')||'' ''||(pg_temp.asked(2,''buying'')#>>''{rows,0,hidden}'')||'' ''||coalesce(pg_temp.asked(2,''buying'')#>>''{rows,0,words}'',''-'')'),'1 true -','a hidden enquiry');
select is(pg_temp.after('select pg_temp.hide(''wine_page'',pg_temp.id(''hill''))','select jsonb_array_length(pg_temp.browse(2)->''rows'')||'' ''||coalesce(pg_temp.look(2,pg_temp.id(''l1''))#>>''{wine}'',''-'')'),'0 -','a hidden wine page names nothing');

-- A wine whose page is hidden: nobody asks, offers or says yes about a bottle without a name.
select is(pg_temp.after('select pg_temp.hide(''wine_page'',pg_temp.id(''hill''))',format('select pg_temp.try(%s,78,%L)',who,c)),want,w) from (values
 (4,pg_temp.ask(pg_temp.id('l1')),'PT409 MARKET_NOT_NOW','no question about a wine that is hidden'),(2,pg_temp.offer(pg_temp.id('q2'),pg_temp.price('15500')),'PT409 MARKET_NOT_NOW','no offer on it'),
 (1,pg_temp.accept(pg_temp.id('o2')),'PT409 MARKET_NOT_NOW','and no yes to one'),(1,pg_temp.settle('decline_offer',pg_temp.id('o2')),'ok','but a no'),(2,pg_temp.settle('withdraw_offer',pg_temp.id('o2')),'ok','and the buyer takes theirs back')) v(who,c,want,w);

-- Consent that a buyer took back stops the seller's yes and answer.
select is(pg_temp.after('select pg_temp.as_user(3);select public.set_member_consent(pg_temp.key(78),false,''membership-test-1'')',format('select pg_temp.try(1,79,%L)',c)) like '42501 %',true,w) from (values
 (pg_temp.accept(pg_temp.id('o3')),'no yes to who took their consent back'),(pg_temp.reply(pg_temp.id('q3')),'nor a chat')) v(c,w);

-- An account that was turned off: its listing and its question are gone for the others in every state, and a report still reaches them.
create function pg_temp.off(who integer) returns text language sql as $$ select format('update public.actors set disabled_at=clock_timestamp() where id=%L;',pg_temp.actor(who)) $$;
select is(pg_temp.after(first||pg_temp.off(1),'select pg_temp.sees(2,pg_temp.id(''l1''))||'' ''||jsonb_array_length(pg_temp.browse(4)->''rows'')||'' ''||(pg_temp.asked(2,''buying'')#>>''{rows,0,listing}'' is null)||'' ''||pg_temp.report(2,78,''listing'',pg_temp.id(''l1''))'),'MARKET_NOT_FOUND 0 true reported',w) from (values
 ('','a seller whose account was turned off'),(format('select pg_temp.run(1,79,%L);',pg_temp.accept(pg_temp.id('o2'))),'also after a yes'),('select pg_temp.open(79,''b1'');','also when the bottle is gone')) v(first,w);
select is(pg_temp.after(pg_temp.off(2),'select jsonb_array_length(pg_temp.asked(1,''selling'')->''rows'')||'' ''||pg_temp.try(1,79,pg_temp.accept(pg_temp.id(''o2'')))||'' ''||pg_temp.try(1,79,pg_temp.reply(pg_temp.id(''q2'')))'),'1 42501 MARKET_NOT_FOUND 42501 MARKET_NOT_FOUND','a buyer whose account was turned off');

-- An old tab. The seller said yes to bea, bea took it back, and the seller said yes to cal's new offer on another page.
create function pg_temp.old_tab(c text) returns text language plpgsql as $$ declare answer text;fresh uuid;begin
 begin perform pg_temp.run(1,85,pg_temp.accept(pg_temp.id('o2')));perform pg_temp.run(2,86,pg_temp.settle('withdraw_offer',pg_temp.id('o2')));
  fresh:=(pg_temp.run(3,87,pg_temp.offer(pg_temp.id('q3'),pg_temp.price('16500')))->>'offerId')::uuid;perform pg_temp.run(1,88,pg_temp.accept(fresh));
  answer:=pg_temp.try(1,89,replace(c,'THEN',pg_temp.id('o2')::text)::jsonb)||' '||(pg_temp.yes(pg_temp.id('l1'))=fresh)||' '||(pg_temp.look(1,pg_temp.id('l1'))#>>'{own,acceptedOfferId}'=fresh::text);
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;return answer;end $$;
select is(pg_temp.old_tab((jsonb_build_object('kind',k,'listingId',pg_temp.id('l1'),'acceptedOfferId',seen)||coalesce(more,'{}'))::text),'PT409 MARKET_NOT_NOW true true',w) from (values
 ('end_listing','THEN','{"outcome":"finished"}'::jsonb,'an old tab does not finish the newer sale'),('end_listing','THEN','{"outcome":"taken_down"}','nor take it down'),('end_listing',null,'{"outcome":"taken_down"}','nor one that saw no yes at all'),('reopen_listing','THEN',null,'nor call it off')) v(k,seen,more,w);

-- One is accepted, and the others close.
create temporary table s_yes as select pg_temp.run(1,80,pg_temp.accept(pg_temp.id('o2'))) j;
select is((select pg_temp.keys(j)||' '||(j->>'chatId') from s_yes),'chatId kind offerId operationKey replayed version '||pg_temp.id('chat2'),'the seller says yes, in the chat they have');
select is(pg_temp.offers(pg_temp.id('l1')),'withdrawn accepted closed','the other one closes');
select is(pg_temp.try(1,81,pg_temp.accept(pg_temp.id('o3'))),'PT409 MARKET_OFFER_GONE','a second yes is too late');
select is(pg_temp.try(3,81,pg_temp.offer(pg_temp.id('q3'),pg_temp.price('99000'))),'PT409 MARKET_NOT_NOW','and so is another offer');
select is(pg_temp.said(format('update public.listing_offers set state=''accepted'',seller_terms=''x'' where offer_id=%L',pg_temp.id('o3'))) like '23505 %',true,'the table itself holds one accepted offer');
select is(pg_temp.sees(1,pg_temp.id('l1'))||' '||pg_temp.sees(2,pg_temp.id('l1'))||' '||pg_temp.sees(3,pg_temp.id('l1'))||' '||pg_temp.sees(4,pg_temp.id('l1')),'agreed agreed agreed MARKET_NOT_FOUND','it is off show, for the people who asked it is agreed');
select is(pg_temp.after(format('select pg_temp.run(2,82,%L)',pg_temp.settle('withdraw_offer',pg_temp.id('o2'))),'select pg_temp.offers(pg_temp.id(''l1''))||'' ''||pg_temp.sees(4,pg_temp.id(''l1''))'),'withdrawn withdrawn closed open','the buyer takes it back, and it is on show again');
select is(pg_temp.after(format('select pg_temp.run(1,82,%L)',pg_temp.reopen(pg_temp.id('l1'))),'select pg_temp.offers(pg_temp.id(''l1''))||'' ''||pg_temp.sees(4,pg_temp.id(''l1''))'),'withdrawn closed closed open','or the seller lists it again');
select is(pg_temp.run(1,83,pg_temp.finish(pg_temp.id('l1'),'finished'))-'operationKey',jsonb_build_object('version',1,'replayed',false,'kind','end_listing','listingId',pg_temp.id('l1')),'the two are done');
select is(pg_temp.offers(pg_temp.id('l1')),'withdrawn accepted closed','what was agreed stays');
select is(coalesce(pg_temp.look(2,pg_temp.id('l1'))->>'note','-')||' '||coalesce(pg_temp.look(3,pg_temp.id('l1'))->>'note','-'),'Bought on release -','whose offer it was still reads the note');
select is(pg_temp.stock_now(),(select was from s_stock),'and no stock row has changed since before the first listing');

-- Who sees a listing in each of its states, and what asking about it answers.
insert into public.write_allowances(action,hourly) values('listing',500),('enquiry',500),('offer',500) on conflict(action) do update set hourly=excluded.hourly;
create function pg_temp.matrix(p_reader text,p_state text) returns text language plpgsql as $$
declare l uuid;q uuid;o uuid;who integer:=case p_reader when 'seller' then 1 when 'enquirer' then 2 when 'member' then 3 when 'blocked' then 8 when 'old_age' then 5 when 'suspended' then 6 when 'not_joined' then 7 end;answer text;
begin
 begin
  l:=(pg_temp.run(1,200,pg_temp.new('b3'))->>'listingId')::uuid;
  q:=(pg_temp.run(2,201,pg_temp.ask(l))->>'enquiryId')::uuid;
  if p_state='agreed' then o:=(pg_temp.run(2,202,pg_temp.offer(q,pg_temp.price('1')))->>'offerId')::uuid;perform pg_temp.run(1,203,pg_temp.accept(o));end if;
  if p_state='bottle_gone' then perform pg_temp.open(204,'b3');end if;
  if p_state='ended' then perform pg_temp.run(1,205,pg_temp.finish(l));end if;
  if p_state='expired' then update public.listings set expires_at=clock_timestamp() where listing_id=l;end if;
  if p_state='hidden' then perform pg_temp.hide('listing',l);end if;
  if p_state='paused' then insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
   values('member_profile',pg_temp.member(1),1,'suspend','spam','x',1,pg_temp.actor(4),pg_temp.member(4),pg_temp.actor(1));end if;
  answer:=pg_temp.sees(who,l)||' '||split_part(replace(pg_temp.try(who,206,pg_temp.ask(l)),'ok','x done'),' ',2);
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;end $$;
select is(pg_temp.matrix(reader,state),opens||' '||asks,reader||', '||state) from (values
-- matrix
 ('seller','open','open','MARKET_SELF'),
 ('seller','agreed','agreed','MARKET_SELF'),
 ('seller','bottle_gone','bottle_gone','MARKET_SELF'),
 ('seller','expired','expired','MARKET_SELF'),
 ('seller','ended','ended','MARKET_SELF'),
 ('seller','hidden','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('seller','paused','paused','SAFETY_SUSPENDED'),
 ('enquirer','open','open','MARKET_ENQUIRED'),
 ('enquirer','agreed','agreed','MARKET_ENQUIRED'),
 ('enquirer','bottle_gone','bottle_gone','MARKET_ENQUIRED'),
 ('enquirer','expired','expired','MARKET_ENQUIRED'),
 ('enquirer','ended','ended','MARKET_ENQUIRED'),
 ('enquirer','hidden','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('enquirer','paused','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('member','open','open','done'),
 ('member','agreed','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('member','bottle_gone','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('member','expired','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('member','ended','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('member','hidden','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('member','paused','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('blocked','open','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('blocked','agreed','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('blocked','bottle_gone','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('blocked','expired','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('blocked','ended','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('blocked','hidden','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('blocked','paused','MARKET_NOT_FOUND','MARKET_NOT_FOUND'),
 ('old_age','open','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','agreed','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','bottle_gone','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','expired','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','ended','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','hidden','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','paused','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('suspended','open','open','SAFETY_SUSPENDED'),
 ('suspended','agreed','MARKET_NOT_FOUND','SAFETY_SUSPENDED'),
 ('suspended','bottle_gone','MARKET_NOT_FOUND','SAFETY_SUSPENDED'),
 ('suspended','expired','MARKET_NOT_FOUND','SAFETY_SUSPENDED'),
 ('suspended','ended','MARKET_NOT_FOUND','SAFETY_SUSPENDED'),
 ('suspended','hidden','MARKET_NOT_FOUND','SAFETY_SUSPENDED'),
 ('suspended','paused','MARKET_NOT_FOUND','SAFETY_SUSPENDED'),
 ('not_joined','open','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','agreed','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','bottle_gone','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','expired','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','ended','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','hidden','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','paused','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED')
-- end of matrix
) m(reader,state,opens,asks);

-- The down file. First nothing is there, then each reason alone.
set local session_replication_role=replica;
delete from public.moderation_actions where kind like 'listing%';delete from public.content_reports where kind like 'listing%';
delete from public.listing_offers;delete from public.listing_enquiries;delete from public.listings;
select lives_ok($down$do $$begin
 if exists(select 1 from public.listings) or exists(select 1 from public.content_reports where kind like 'listing%') or exists(select 1 from public.moderation_actions where kind like 'listing%') then
  raise exception using errcode='55000',message='MARKET_LISTINGS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with nothing left it may go');
select pg_temp.hide('listing_enquiry',pg_temp.key(998));
select throws_ok($down$do $$begin
 if exists(select 1 from public.listings) or exists(select 1 from public.content_reports where kind like 'listing%') or exists(select 1 from public.moderation_actions where kind like 'listing%') then
  raise exception using errcode='55000',message='MARKET_LISTINGS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MARKET_LISTINGS_DOWN_REQUIRES_NO_ROWS','not over a decision');
set local session_replication_role=origin;
-- Most tries above were rolled back. So each kind of command keeps one answer here, through the function that they all end with.
select member_internal.market_done(p,gen_random_uuid(),jsonb_build_object('kind',k),'{}') from public.member_profiles p,unnest(array['create_listing','change_listing','end_listing','reopen_listing','enquire','answer_enquiry','make_offer','withdraw_offer','accept_offer','decline_offer']) k where p.member_id=pg_temp.member(1);
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('market_create_listing','market_change_listing','market_end_listing','market_reopen_listing','market_enquire','market_answer_enquiry','market_make_offer','market_withdraw_offer','market_accept_offer','market_decline_offer')),10,'an answer of each kind is there');
delete from member_internal.requests where kind in ('market_create_listing','market_change_listing','market_end_listing','market_reopen_listing','market_enquire','market_answer_enquiry','market_make_offer','market_withdraw_offer','market_accept_offer','market_decline_offer');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('market_create_listing','market_change_listing','market_end_listing','market_reopen_listing','market_enquire','market_answer_enquiry','market_make_offer','market_withdraw_offer','market_accept_offer','market_decline_offer')),0,'and none after the down file');
select * from finish();
