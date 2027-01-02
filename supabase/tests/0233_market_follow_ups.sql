-- 0233: Market's notices, a listing that follows a corrected year, and the order of the locks. Run as postgres; rollback-only, synthetic rows only.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
truncate public.listing_history,public.listing_offers,public.listing_enquiries,public.listings;
delete from public.moderator_grants;
\ir fixtures/0154_physical_stock.sql

-- 1 sam sells from a cellar of their own, 2 bea and 3 cal buy, 4 ned moderates, 5 lea buys and leaves, 6 tom has a cellar too.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select (case i when 1 then 'f1531000' else 'f2331000' end||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2332000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key start 1000;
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
-- Commands go to the function of their kind, as the route sends them. The allowances are for their own suites.
create function pg_temp.run(who integer,c jsonb,k integer default nextval('pg_temp.s_key')::integer) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);delete from member_internal.allowance_uses;
 return case when c->>'kind' in ('create_listing','change_listing') then public.save_listing(pg_temp.key(k),c) when c->>'kind' in ('end_listing','reopen_listing') then public.end_listing(pg_temp.key(k),c)
  when c->>'kind'='enquire' then public.send_enquiry(pg_temp.key(k),c) when c->>'kind'='answer_enquiry' then public.answer_enquiry(pg_temp.key(k),c)
  when c->>'kind'='make_offer' then public.make_offer(pg_temp.key(k),c) else public.settle_offer(pg_temp.key(k),c) end;end $$;
create function pg_temp.listing(p text) returns public.listings language sql as $$ select l from public.listings l where l.listing_id=pg_temp.id(p) $$;
create function pg_temp.price(p_amount integer) returns jsonb language sql as $$ select jsonb_build_object('amountMinor',p_amount::text,'currency','EUR') $$;
create function pg_temp.pair(p_wine uuid,p_edition uuid) returns jsonb language sql as $$ select jsonb_build_object('wineId',p_wine,'editionId',p_edition) $$;
create function pg_temp.edition(p_page text,p_year integer) returns uuid language sql as $$ select e.edition_id from public.wine_page_editions e where e.wine_id=pg_temp.id(p_page) and e.year is not distinct from p_year $$;
-- sam lists a bottle. bea and cal ask about it and offer, and everybody has seen their notices.
create function pg_temp.list(p_name text,p_bottle text) returns void language plpgsql as $$
declare w record;begin select * into w from member_internal.own_bottle(pg_temp.actor(1),pg_temp.id(p_bottle));
 insert into s_id select p_name,(pg_temp.run(1,jsonb_build_object('kind','create_listing','bottleId',pg_temp.id(p_bottle),'wine',pg_temp.pair(w.wine_id,w.edition_id),'price',pg_temp.price(18000),'note','Bought on release','historyIds','[]'::jsonb))->>'listingId')::uuid;end $$;
create function pg_temp.ask(who integer,p_listing text) returns void language sql as $$
 insert into pg_temp.s_id select p_listing||' ask '||who,(pg_temp.run(who,jsonb_build_object('kind','enquire','listingId',pg_temp.id(p_listing),'words','Is it still there?'))->>'enquiryId')::uuid $$;
create function pg_temp.offer(who integer,p_listing text,p_amount integer default 15000) returns void language sql as $$
 insert into pg_temp.s_id select p_listing||' offer '||who,(pg_temp.run(who,jsonb_build_object('kind','make_offer','enquiryId',pg_temp.id(p_listing||' ask '||who),'seenVersion',(pg_temp.listing(p_listing)).version,'price',pg_temp.price(p_amount),
  'terms','market-terms-test-1'))->>'offerId')::uuid on conflict(what) do update set id=excluded.id $$;
create function pg_temp.settle(who integer,p_kind text,p_listing text,p_buyer integer) returns jsonb language sql as $$
 select pg_temp.run(who,jsonb_build_object('kind',p_kind,'offerId',pg_temp.id(p_listing||' offer '||p_buyer))||case p_kind when 'accept_offer' then '{"terms":"market-terms-test-1"}'::jsonb else '{}' end) $$;
create function pg_temp.yes(p_listing text) returns uuid language sql as $$ select o.offer_id from public.listing_offers o where o.listing_id=pg_temp.id(p_listing) and o.state='accepted' $$;
create function pg_temp.finish(p_listing text,p_outcome text) returns jsonb language sql as $$ select pg_temp.run(1,jsonb_build_object('kind','end_listing','listingId',pg_temp.id(p_listing),'outcome',p_outcome,'acceptedOfferId',pg_temp.yes(p_listing))) $$;
create function pg_temp.change(p_listing text,p_amount integer) returns jsonb language sql as $$
 select pg_temp.run(1,jsonb_build_object('kind','change_listing','listingId',pg_temp.id(p_listing),'seenVersion',(pg_temp.listing(p_listing)).version,'price',pg_temp.price(p_amount),'note','Bought on release','historyIds','[]'::jsonb)) $$;
-- The state of the newest offer of bea and of cal.
create function pg_temp.offers(p_listing text) returns text language sql as $$
 select string_agg((select o.state||case when o.wine_changed then ' changed' else '' end from public.listing_offers o where o.enquiry_id=q.enquiry_id order by o.made_at desc limit 1),', ' order by q.asked_at) from public.listing_enquiries q where q.listing_id=pg_temp.id(p_listing) $$;
-- What a commit does for the notices. The stock has its own checks there, and some of the rows below would not pass them.
create function pg_temp.commit() returns void language plpgsql as $$ begin set constraints member_internal.coming_notices_give_trg immediate;set constraints member_internal.coming_notices_give_trg deferred;end $$;
create function pg_temp.inbox(who integer) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_inbox_notices(null)->'rows';end $$;
-- What is new to somebody, the newest first, as the app reads it. Then they have seen it.
create function pg_temp.fresh(who integer) returns text language plpgsql as $$
declare rows jsonb;answer text;
begin perform pg_temp.commit();rows:=pg_temp.inbox(who);
 select string_agg(r->>'kind'||' '||coalesce((select s.what from pg_temp.s_id s where s.id=(r->>'aboutId')::uuid),'?')||case when r->'by'<>'null' then ' by somebody' else '' end,', ' order by o) into answer
  from jsonb_array_elements(rows) with ordinality x(r,o) where (r->>'isNew')::boolean;
 if answer is not null then perform public.mark_notices_seen(pg_temp.key(1),jsonb_build_object('kind','notices_seen','until',rows#>>'{0,at}'));end if;
 return coalesce(answer,'none');
end $$;
create function pg_temp.all_fresh() returns text language sql as $$ select pg_temp.fresh(1)||' | '||pg_temp.fresh(2)||' | '||pg_temp.fresh(3) $$;
create function pg_temp.bidding(p_listing text,p_bottle text) returns void language plpgsql as $$
begin perform pg_temp.list(p_listing,p_bottle);perform pg_temp.ask(2,p_listing);perform pg_temp.ask(3,p_listing);perform pg_temp.offer(2,p_listing);perform pg_temp.offer(3,p_listing);perform pg_temp.all_fresh();end $$;
create function pg_temp.hide(p_item uuid,p_number integer,p_action text) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values('wine_page',p_item,p_number,p_action,case when p_action='hide' then 'spam' end,'x',1,pg_temp.actor(4),pg_temp.member(4)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,6) i;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0233-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(2,6) i;
insert into s_member select i,pg_temp.join_as(i,i,h||'_0233'),null from (values(1,'sam'),(2,'bea'),(3,'cal'),(4,'ned'),(5,'lea'),(6,'tom')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(4));
update public.surface_switches set is_on=true where kind in ('listing','listing_enquiry');

-- The collections' own commands: wines with a page and their bottles.
insert into s_id values('cellar 1','f1544000-0000-4000-8000-000000000001'),('cellar 6',(select c.id from public.personal_contexts c where c.owner_actor_id=pg_temp.actor(6)));
update public.scope_grants set can_service=true where tenant_id=pg_temp.id('cellar 1');
create function pg_temp.stock(who integer,c jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.pilot_commit_collection(pg_temp.id('cellar '||who),null,pg_temp.key(nextval('pg_temp.s_key')::integer),'{"version":1}'::jsonb||c);end $$;
create function pg_temp.wine(who integer,p_name text,p_page text,n integer) returns void language plpgsql as $$
declare pack uuid;begin
 pack:=(pg_temp.stock(who,jsonb_build_object('kind','identity','producerName','Made up','wineName',p_name,'vintageKind','year','vintageYear',2020,'volumeMl',750,'sourceRef','Secret source','rights','owner-created','consent',true,'consentVersion','collection-v1'))->>'packageId')::uuid;
 perform public.link_own_wine(pg_temp.key(nextval('pg_temp.s_key')::integer),jsonb_build_object('kind','link','owner',jsonb_build_object('tenantId',pg_temp.id('cellar '||who),'venueId',null),'packageId',pack,'wineId',pg_temp.id(p_page)));
 insert into s_id select 'place '||who,(pg_temp.stock(who,'{"kind":"location","name":"Secret cellar","parentLocationId":null,"locationKind":"personal_cellar"}')->>'locationId')::uuid where pg_temp.id('place '||who) is null;
 insert into s_id select p_name||' '||o,(b#>>'{}')::uuid from jsonb_array_elements(pg_temp.stock(who,jsonb_build_object('kind','add','packageId',pack,'packageCount',n,'locationId',pg_temp.id('place '||who),'sourceRef','Secret source','consent',true,'consentVersion','collection-v1'))->'bottleIds') with ordinality l(b,o);
 insert into s_id values(p_name,pack);end $$;
insert into s_id values('page',gen_random_uuid()),('other page',gen_random_uuid());
insert into public.wine_pages(wine_id,added_by,producer,name) values(pg_temp.id('page'),pg_temp.member(4),'Suite 0233','Hill'),(pg_temp.id('other page'),pg_temp.member(4),'Suite 0233','Dale');
insert into public.wine_page_editions(wine_id,year) select pg_temp.id('page'),y from unnest(array[2018,2019,2020]) y;
insert into public.wine_page_editions(wine_id,year) values(pg_temp.id('other page'),2020),(pg_temp.id('other page'),2018);
select pg_temp.wine(1,'hill','page',12),pg_temp.wine(1,'dale','other page',6),pg_temp.wine(1,'lane','page',4),pg_temp.wine(6,'toms','page',1);
create function pg_temp.version(p_bottle text) returns bigint language sql as $$ select b.state_version from public.physical_bottles b where b.id=pg_temp.id(p_bottle) $$;
-- The real ways to open a bottle, to take one out and to correct a year.
create function pg_temp.open(p_bottle text) returns void language plpgsql as $$ declare b public.physical_bottles%rowtype;k uuid:=pg_temp.key(nextval('pg_temp.s_key')::integer);begin
 perform pg_temp.as_user(1);select * into b from public.physical_bottles where id=pg_temp.id(p_bottle);
 perform public.pilot_commit_physical_service(b.owner_tenant_id,null,k,jsonb_build_object('version',1,'operationKey',k,'actorId',pg_temp.actor(1),'tenantId',b.owner_tenant_id,'venueId',null,'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,
  'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,'kind','open','preservationMethod','argon'));end $$;
create function pg_temp.take_out(p_bottle text) returns void language plpgsql as $$ begin perform pg_temp.as_user(1);
 perform public.take_out_personal_bottle(pg_temp.key(nextval('pg_temp.s_key')::integer),jsonb_build_object('kind','take_out','bottleId',pg_temp.id(p_bottle),'expectedVersion',pg_temp.version(p_bottle),'reason','sold','note',null));end $$;
create function pg_temp.year(p_bottle text,p_year integer,who integer default 1) returns void language plpgsql as $$
declare was jsonb;begin perform pg_temp.as_user(who);
 select jsonb_build_object('vintageKind',r.vintage_kind,'vintageYear',r.vintage_year) into was from public.physical_bottles b join public.stock_lots s on s.id=b.lot_id join public.pilot_packages k on k.id=s.package_id join public.pilot_releases r on r.id=k.release_id where b.id=pg_temp.id(p_bottle);
 perform public.correct_personal_wine_year(pg_temp.key(nextval('pg_temp.s_key')::integer),jsonb_build_object('kind','correct_year','bottleId',pg_temp.id(p_bottle),'vintageKind',case when p_year is null then 'unknown' else 'year' end,'vintageYear',p_year,'seen',was));end $$;
-- The wine of a listing as everybody reads it: its page, its vintage, and the version of the listing.
create function pg_temp.wine_of(p_listing text,who integer default 2) returns text language plpgsql as $$
declare j jsonb;begin perform pg_temp.as_user(who);j:=public.read_listing(pg_temp.id(p_listing))->'body';
 return coalesce((select s.what from pg_temp.s_id s where s.id=(j#>>'{wine,wineId}')::uuid),'no page')||' '||coalesce(j#>>'{wine,vintage}','no vintage')||', version '||(j->>'listingVersion');end $$;
create function pg_temp.changed(who integer,p_listing text,p_buyer integer) returns text language plpgsql as $$
declare j jsonb;begin perform pg_temp.as_user(who);j:=public.read_enquiry(pg_temp.id(p_listing||' ask '||p_buyer))->'body'->'offer';return (j->>'state')||' '||(j->>'wineChanged');end $$;
select pg_temp.commit();

-- Rights.
select is((select string_agg(r||' '||p,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege(r,'member_internal.coming_notices',p)),null,'nobody reads or writes the notices on their way');
select is((select string_agg(r,', ') from unnest(array['anon','authenticated','service_role']) r where has_sequence_privilege(r,'member_internal.coming_notices_n_seq','usage,select,update')),null,'nor their numbers');
select is((select relrowsecurity from pg_class where oid='member_internal.coming_notices'::regclass)::text||' '||(select count(*) from pg_policies where tablename='coming_notices'),'true 0','row security is on, and no policy opens it');
select is((select string_agg(p.proname||' '||p.prosecdef||' '||array_to_string(p.proconfig,','),', ' order by p.proname) from pg_proc p where p.pronamespace='member_internal'::regnamespace and p.proname in ('tell','give_notices','close_and_tell','follow_year')),
 'close_and_tell true search_path="", follow_year true search_path="", give_notices true search_path="", tell true search_path=""','each function runs as its owner, with an empty path');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and no role calls one');
select is((select string_agg(p.proname||' '||r,', ' order by p.proname,r) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace and p.proname in ('save_listing','end_listing','send_enquiry','make_offer','settle_offer') and has_function_privilege(r,p.oid,'execute')),
 'end_listing authenticated, make_offer authenticated, save_listing authenticated, send_enquiry authenticated, settle_offer authenticated','the commands are still for signed-in people alone');

-- Asking and offering. Nothing is given before the commit, and then the table is empty again.
select pg_temp.list('A','hill 1');
select is(pg_temp.all_fresh(),'none | none | none','listing a bottle tells nobody');
select pg_temp.ask(2,'A');
select is((select string_agg(c.kind||' '||(c.to_id=pg_temp.member(1))||' '||(c.by_id=pg_temp.member(2))||' '||(c.about_id=pg_temp.id('A'))||' '||(c.opens_id=pg_temp.id('A'))||' '||c.forget,', ') from member_internal.coming_notices c),
 'enquiry_received true true true true false','a question waits for the commit: for the seller, from the buyer, about the listing, which it opens');
select is((select count(*)::integer from public.notices),0,'nothing is given until then');
select is((select count(*)::integer from pg_locks l where l.pid=pg_backend_pid() and l.locktype='advisory' and l.objid=(hashtextextended('member_notices:'||pg_temp.member(1),229)&4294967295)::oid),0,'and the lock on the seller''s notices isn''t taken');
select is(pg_temp.fresh(1),'enquiry_received A','the seller hears of it, and not who asked');
select is((select count(*)::integer from member_internal.coming_notices),0,'nothing is left behind');
select is(pg_temp.fresh(2),'none','the buyer hears nothing of what they did');
select pg_temp.ask(3,'A'),pg_temp.offer(2,'A');
select is(pg_temp.fresh(1),'offer_received A, enquiry_received A','another buyer is news, and so is an offer. What came last is first');
select is((select string_agg(n.kind||' '||m.i,', ' order by n.at) from public.notices n join s_member m on m.id=n.by_id),'enquiry_received 2, enquiry_received 3, offer_received 2','each row knows its buyer, so that a mute can hold it back');
select pg_temp.run(3,jsonb_build_object('kind','make_offer','enquiryId',pg_temp.id('A ask 3'),'seenVersion',1,'price',pg_temp.price(15000),'terms','market-terms-test-1'),500);
select is(pg_temp.fresh(1),'offer_received A','cal offers too');
update public.notices n set at=n.at-interval '2 hours' where n.by_id=pg_temp.member(3) and n.kind='offer_received';
select is((pg_temp.run(3,jsonb_build_object('kind','make_offer','enquiryId',pg_temp.id('A ask 3'),'seenVersion',1,'price',pg_temp.price(15000),'terms','market-terms-test-1'),500)->>'replayed')||' '||pg_temp.fresh(1),'true none','the same command again tells nobody again');
select pg_temp.offer(3,'A',15500);
select is(pg_temp.fresh(1),'offer_received A','a new offer in its place is news again once the last news is an hour old');
select pg_temp.offer(3,'A',16000);
select is(pg_temp.fresh(1),'none','and not before');
select is(pg_temp.said('select pg_temp.settle(2,''accept_offer'',''A'',2)')||' '||(select count(*) from member_internal.coming_notices),'42501 MARKET_NOT_FOUND 0','a command that is refused tells nobody');

-- Taking back an offer that waits.
select pg_temp.offer(2,'A',15100);
select pg_temp.settle(2,'withdraw_offer','A',2),pg_temp.commit();
select is((select count(*)::integer from jsonb_array_elements(pg_temp.inbox(1)) r where r->>'kind'='offer_received')||' '||pg_temp.fresh(1),'1 none','it leaves the seller''s list, and nobody is told. The other buyer''s stays');
select pg_temp.offer(2,'A',15200);
select is((select count(*)::integer from jsonb_array_elements(pg_temp.inbox(1)) r where r->>'kind'='offer_received')||' '||pg_temp.fresh(1),'1 none','offering again waits for the commit too');
select is((select count(*)::integer from jsonb_array_elements(pg_temp.inbox(1)) r where r->>'kind'='offer_received'),2,'and is back in the list at its old place, because the seller had seen the first');
select is(pg_temp.after('select pg_temp.offer(2,''A'',15300),pg_temp.settle(2,''withdraw_offer'',''A'',2)','select count(*)||'' ''||bool_or(c.forget) from member_internal.coming_notices c'),'2 true','an offer and its end in one go both wait');
select is(pg_temp.after('select pg_temp.offer(2,''A'',15300),pg_temp.settle(2,''withdraw_offer'',''A'',2),pg_temp.commit()','select count(*) from jsonb_array_elements(pg_temp.inbox(1)) r where r->>''kind''=''offer_received'''),'1','and are handled in the order they came');

-- The seller's answers.
select pg_temp.settle(1,'accept_offer','A',2);
select is((select string_agg(c.kind||' '||m.i||' '||(c.by_id is null),', ' order by c.n) from member_internal.coming_notices c join s_member m on m.id=c.to_id),'offer_accepted 2 true, offer_closed 3 true','the yes is for one buyer, and the other offer is closed by it. Neither says who');
select is(pg_temp.all_fresh(),'none | offer_accepted A | offer_closed A','each buyer hears their own, and the seller nothing');
select is(pg_temp.offers('A'),'accepted, closed','the offers are what the notices say');
select pg_temp.settle(2,'withdraw_offer','A',2);
select is(pg_temp.all_fresh(),'agreement_ended A | none | none','a buyer who takes an accepted offer back: the seller hears that it is over');
select is((select count(*)::integer from jsonb_array_elements(pg_temp.inbox(1)) r where r->>'kind'='offer_received'),2,'the notices of the offers stay');
select pg_temp.offer(3,'A',17000);select pg_temp.fresh(1);
select pg_temp.settle(1,'decline_offer','A',3);
select is(pg_temp.all_fresh(),'none | none | offer_declined A','a no reaches its buyer alone');
select is(pg_temp.run(1,jsonb_build_object('kind','answer_enquiry','enquiryId',pg_temp.id('A ask 3')))->>'kind'||' '||pg_temp.all_fresh(),'answer_enquiry none | none | none','a yes to a chat is the chat''s news, not Market''s');

-- Changing, ending and opening again.
select pg_temp.offer(2,'A'),pg_temp.offer(3,'A');select pg_temp.fresh(1);
select pg_temp.change('A',18000);
select is(pg_temp.all_fresh()||' '||pg_temp.offers('A'),'none | none | none waiting, waiting','a save that changes nothing tells nobody');
select pg_temp.change('A',19000);
select is(pg_temp.all_fresh()||' '||pg_temp.offers('A'),'none | offer_closed A | offer_closed A closed, closed','another price closes the offers, and both buyers hear of it');
select pg_temp.change('A',19500);
select is(pg_temp.all_fresh(),'none | none | none','offers that were closed before are no news');
select pg_temp.offer(2,'A'),pg_temp.offer(3,'A');select pg_temp.settle(1,'accept_offer','A',3);select pg_temp.all_fresh();
select pg_temp.run(1,jsonb_build_object('kind','reopen_listing','listingId',pg_temp.id('A'),'acceptedOfferId',pg_temp.yes('A')));
select is(pg_temp.all_fresh()||' '||pg_temp.offers('A'),'none | none | offer_closed A closed, closed','opening it again tells the buyer of the agreement, and not the one whose offer was closed before');
select pg_temp.offer(2,'A'),pg_temp.offer(3,'A');select pg_temp.settle(1,'accept_offer','A',2);select pg_temp.all_fresh();
select is(pg_temp.after('select pg_temp.finish(''A'',''finished'')','select pg_temp.all_fresh()||'' ''||pg_temp.offers(''A'')'),'none | none | none accepted, closed','a sale that went through is no news');
select pg_temp.finish('A','taken_down');
select is(pg_temp.all_fresh()||' '||pg_temp.offers('A'),'none | offer_closed A | none closed, closed','one that is taken down ends the agreement, and its buyer hears of it');
select pg_temp.bidding('B','hill 2');
select pg_temp.finish('B','taken_down');
select is(pg_temp.all_fresh(),'none | offer_closed B | offer_closed B','and so does everybody whose offer waited');

-- Whom it doesn't reach.
select pg_temp.list('M','hill 3');
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(40),'mute',pg_temp.member(3));
select pg_temp.ask(2,'M'),pg_temp.ask(3,'M'),pg_temp.offer(3,'M');
select is(pg_temp.fresh(1),'enquiry_received M','nothing comes from a buyer whom the seller muted');
select pg_temp.settle(3,'withdraw_offer','M',3);select pg_temp.offer(3,'M');select pg_temp.settle(1,'accept_offer','M',3);
select is(pg_temp.all_fresh(),'none | none | offer_accepted M','that buyer still hears the answer');
select pg_temp.settle(3,'withdraw_offer','M',3);
select is(pg_temp.all_fresh(),'agreement_ended M | none | none','and the end of an agreement reaches the seller, because it doesn''t say who');
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(41),'unmute',pg_temp.member(3));

-- Bottles that go. Nobody is told twice.
select pg_temp.bidding('C','hill 4');
select pg_temp.open('hill 4');
select is(pg_temp.all_fresh()||' '||pg_temp.offers('C'),'listing_flagged C | offer_closed C | offer_closed C closed, closed','a bottle that is opened: its seller and everybody whose offer waited');
update public.physical_bottles set status='closed',remaining_ml=0 where id=pg_temp.id('hill 4');
update public.physical_bottles set retired=true where id=pg_temp.id('hill 4');
select is(pg_temp.all_fresh(),'none | none | none','finished and gone later, it is the same news');
select pg_temp.bidding('D','hill 5');select pg_temp.settle(1,'accept_offer','D',2);select pg_temp.all_fresh();
select pg_temp.take_out('hill 5');
select is(pg_temp.all_fresh()||' '||pg_temp.offers('D'),'listing_flagged D | none | none accepted, closed','one that is taken out after the yes: the agreement stands, so only the seller hears of it');
select pg_temp.finish('D','finished');
select pg_temp.bidding('E','hill 6');select pg_temp.finish('E','taken_down');select pg_temp.all_fresh();
select pg_temp.take_out('hill 6');
select is(pg_temp.all_fresh()||' '||(pg_temp.listing('E')).bottle_gone,'none | none | none false','a listing that ended never tells of its bottle');
select pg_temp.list('E first','hill 7');select pg_temp.finish('E first','taken_down');select pg_temp.list('E again','hill 7');
select pg_temp.take_out('hill 7');
select is(pg_temp.all_fresh()||' '||(pg_temp.listing('E first')).bottle_gone||' '||(pg_temp.listing('E again')).bottle_gone,'listing_flagged E again | none | none false true','one that was listed a second time tells of the second listing');
select pg_temp.finish('E again','taken_down');
select pg_temp.take_out('dale 5');
select is(pg_temp.all_fresh(),'none | none | none','nor does a bottle without a listing');
-- The two helpers, asked what no command asks: one person twice, and a listing that is over.
select is(pg_temp.after('select member_internal.tell(array[pg_temp.member(2),pg_temp.member(2)],null,''offer_closed'',pg_temp.id(''D''),pg_temp.id(''D''))','select count(*)::text from member_internal.coming_notices'),'1','nobody is told the same thing twice');
select is(pg_temp.after('select member_internal.close_and_tell(pg_temp.id(''D''),true)','select count(*)||'' ''||pg_temp.offers(''D'') from member_internal.coming_notices'),'0 accepted, closed','a sale that is finished keeps its agreement, and nobody is told');
-- Several at once, as a count does it: one update for each lot. The listings that nobody asked about show whether their rows are held.
select pg_temp.list('F idle','hill 8');
select pg_temp.bidding('F','hill 9'),pg_temp.bidding('G','dale 1');
create function pg_temp.held(p_listing text) returns boolean language sql as $$ select l.xmax::text<>'0' from public.listings l where l.listing_id=pg_temp.id(p_listing) $$;
select is(pg_temp.held('F idle'),false,'nothing holds the row of a listing that nobody asked about');
select is(pg_temp.after('select pg_temp.take_out(''dale 6'')','select pg_temp.held(''F idle'')'),'false','a bottle without a listing holds none');
select is(pg_temp.after('select pg_temp.open(''hill 9'')','select pg_temp.held(''F idle'')'),'true','a listed bottle that goes takes all of its seller''s listings first');
update public.physical_bottles set retired=true where id=pg_temp.id('hill 9');
update public.physical_bottles set retired=true where id=pg_temp.id('dale 1');
select is((select string_agg(c.kind||' '||s.what||' '||m.i,', ' order by c.n,m.i) from (select min(c.n) over(partition by c.kind,c.about_id) n,c.kind,c.about_id,c.to_id from member_internal.coming_notices c) c join s_member m on m.id=c.to_id join s_id s on s.id=c.about_id),
 'offer_closed F 2, offer_closed F 3, listing_flagged F 1, offer_closed G 2, offer_closed G 3, listing_flagged G 1','two that are missing in one count: everything waits together');
select is(pg_temp.all_fresh(),'listing_flagged G, listing_flagged F | offer_closed G, offer_closed F | offer_closed G, offer_closed F','and is given once, at the end');

-- A block and a leaving end offers, and nobody is told.
select pg_temp.bidding('H','dale 2');select pg_temp.ask(5,'H'),pg_temp.offer(5,'H');select pg_temp.all_fresh();
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(42),'block',pg_temp.member(2));
select is((select count(*)::integer from member_internal.coming_notices)||' '||pg_temp.all_fresh()||' '||pg_temp.offers('H'),'0 none | none | none closed, waiting, waiting','a block closes the offers of the two, and says nothing');
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(43),'unblock',pg_temp.member(2));
select pg_temp.as_user(5);select public.close_membership(pg_temp.key(44));
select is((select count(*)::integer from member_internal.coming_notices)||' '||pg_temp.all_fresh()||' '||pg_temp.offers('H'),'0 none | none | none closed, waiting, closed','somebody who leaves takes their offer along, and the seller hears nothing');

-- A corrected year. I is a listing of the wine that is corrected, J has a yes, K ended, and L is another wine on the same page.
select pg_temp.bidding('I','hill 10'),pg_temp.bidding('J','hill 11');
select pg_temp.list('K','hill 12');select pg_temp.finish('K','taken_down');
select pg_temp.bidding('L','lane 1');
select pg_temp.settle(1,'accept_offer','J',2);select pg_temp.all_fresh();
create temporary table s_days as select l.listing_id,l.listed_at,l.expires_at from public.listings l;
select is(pg_temp.wine_of('I')||' | '||pg_temp.wine_of('J')||' | '||pg_temp.wine_of('L'),'page 2020, version 1 | page 2020, version 1 | page 2020, version 1','before');
select pg_temp.year('hill 1',2018);
select is(pg_temp.wine_of('I')||' | '||pg_temp.wine_of('J'),'page 2018, version 2 | page 2018, version 2','both listings of that wine have the right year at once, whichever bottle it was corrected on');
select is((pg_temp.listing('I')).edition_id||' '||(pg_temp.listing('J')).edition_id,pg_temp.edition('page',2018)||' '||pg_temp.edition('page',2018),'by the vintage of the page');
select is(pg_temp.wine_of('L')||' '||pg_temp.offers('L'),'page 2020, version 1 waiting, waiting','another wine of the same seller stays as it was, on the same page too');
select is((pg_temp.listing('K')).edition_id||' '||(pg_temp.listing('K')).version,pg_temp.edition('page',2020)||' 1','and so does a listing that ended');
select is(pg_temp.offers('I')||' | '||pg_temp.offers('J'),'closed, closed | accepted changed, closed','offers that waited are closed. The one with a yes stands, and is marked');
select is(pg_temp.all_fresh(),'none | offer_closed I | offer_closed I','those whose offer waited hear of it, and nobody else');
select is(pg_temp.changed(1,'J',2)||' | '||pg_temp.changed(2,'J',2)||' | '||pg_temp.changed(3,'J',3)||' | '||pg_temp.changed(2,'I',2),'accepted true | accepted true | closed false | closed false','both sides of the agreement read that the wine changed, and no other offer says so');
select is((select count(*)::integer from public.listings l join s_days d using(listing_id) where (l.listed_at,l.expires_at) is distinct from (d.listed_at,d.expires_at)),0,'the days of no listing start again');
select is(pg_temp.said('select pg_temp.run(2,jsonb_build_object(''kind'',''make_offer'',''enquiryId'',pg_temp.id(''I ask 2''),''seenVersion'',1,''price'',pg_temp.price(15000),''terms'',''market-terms-test-1''))'),'PT409 MARKET_LISTING_CHANGED','nobody offers on the year that was wrong');
select pg_temp.offer(2,'I');
-- A year that the page lacks, twice. The second time readers see no change.
select pg_temp.year('hill 1',2015);
select is(pg_temp.wine_of('I')||' '||pg_temp.offers('I'),'page no vintage, version 3 closed, closed','a year that the page lacks: the listing keeps the page and has no vintage');
select pg_temp.offer(2,'I');select pg_temp.all_fresh();
select pg_temp.year('hill 1',2014);
select is(pg_temp.wine_of('I')||' '||pg_temp.offers('I')||' '||pg_temp.all_fresh(),'page no vintage, version 3 waiting, closed none | none | none','another one that it lacks changes nothing that anybody reads');
select pg_temp.settle(2,'withdraw_offer','J',2);
select is(pg_temp.changed(2,'J',2),'withdrawn true','the mark stays when the agreement ends');
select pg_temp.offer(2,'J');
select is(pg_temp.changed(2,'J',2),'waiting false','and a new offer is for the wine as it is now');
-- The page that a save would take: hidden, without a link, linked to another page, merged.
select pg_temp.all_fresh();select pg_temp.year('hill 1',2018);select pg_temp.offer(2,'I'),pg_temp.offer(2,'J');select pg_temp.all_fresh();
select pg_temp.hide(pg_temp.id('page'),1,'hide');
select pg_temp.year('hill 1',2019);
select is(pg_temp.all_fresh()||' '||pg_temp.offers('I'),'none | '||(select string_agg('offer_closed '||i.what,', ' order by i.id desc) from s_id i where i.what in ('I','J'))||' | none closed, closed','corrected while a moderator hides the page: the offers are closed all the same');
select pg_temp.hide(pg_temp.id('page'),2,'restore');
select is(pg_temp.wine_of('I'),'page no vintage, version 5','the listing has its page again, without a vintage');
select pg_temp.hide(pg_temp.id('page'),3,'hide');select pg_temp.year('hill 1',2020);select pg_temp.hide(pg_temp.id('page'),4,'restore');
select is(pg_temp.wine_of('I'),'page no vintage, version 5','corrected again meanwhile, it had nothing to lose');
select pg_temp.year('hill 1',2018);
select is(pg_temp.wine_of('I'),'page 2018, version 6','the next correction finds the page, and with it the year');
update public.wine_page_links set stands=false where release_id=(select k.release_id from public.pilot_packages k where k.id=pg_temp.id('hill'));
select pg_temp.year('hill 1',2019);
select is(pg_temp.wine_of('I'),'page no vintage, version 7','a wine without a page any more: the listing keeps its page and loses the vintage');
select pg_temp.as_user(1);
select public.link_own_wine(pg_temp.key(45),jsonb_build_object('kind','link','owner',jsonb_build_object('tenantId',pg_temp.id('cellar 1'),'venueId',null),'packageId',pg_temp.id('hill'),'wineId',pg_temp.id('other page')));
select is(pg_temp.wine_of('I'),'page no vintage, version 7','linking the wine to another page changes no listing');
select is(pg_temp.after('select pg_temp.year(''hill 1'',2015)','select pg_temp.wine_of(''I'')'),'other page no vintage, version 8','a year that this page lacks moves the listing to it as well');
select pg_temp.year('hill 1',2018);
select is(pg_temp.wine_of('I'),'other page 2018, version 8','the next corrected year takes that page, as a save would');
select is(pg_temp.after('update public.wine_pages set merged_into=pg_temp.id(''page'') where wine_id=pg_temp.id(''other page'');select pg_temp.year(''hill 1'',2019)','select pg_temp.wine_of(''I'')||'' ''||((pg_temp.listing(''I'')).wine_id=pg_temp.id(''page''))'),'page 2019, version 9 true','a page that was joined to another gives the one that stands');
select is(pg_temp.after('insert into s_id values(''old'',gen_random_uuid());insert into public.wine_pages(wine_id,added_by,producer,name,merged_into) values(pg_temp.id(''old''),pg_temp.member(4),''Suite 0233'',''Old'',pg_temp.id(''other page''));
 insert into public.wine_page_editions(wine_id,year) values(pg_temp.id(''old''),2020);update public.listings set wine_id=pg_temp.id(''old''),edition_id=pg_temp.edition(''old'',2020) where listing_id=pg_temp.id(''I'');select pg_temp.year(''hill 1'',2020)','select pg_temp.wine_of(''I'')'),
 'other page 2020, version 8','a listing of the joined page that already shows this wine sees no change');
select is(pg_temp.after('insert into s_id values(''old'',gen_random_uuid());insert into public.wine_pages(wine_id,added_by,producer,name,merged_into) values(pg_temp.id(''old''),pg_temp.member(4),''Suite 0233'',''Old'',pg_temp.id(''other page''));
 update public.listings set wine_id=pg_temp.id(''old''),edition_id=null where listing_id=pg_temp.id(''I'');select pg_temp.year(''hill 1'',2015)','select pg_temp.wine_of(''I'')'),'other page no vintage, version 8','nor does one without a vintage');
-- Whose, and when.
select is(pg_temp.after('select pg_temp.year(''toms 1'',2018,6)','select string_agg(l.version::text,'' '' order by l.listing_id)||'' ''||(select count(*) from member_internal.coming_notices) from public.listings l'),(select string_agg(l.version::text,' ' order by l.listing_id)||' 0' from public.listings l),'somebody else''s correction changes none of these');
select pg_temp.year('lane 1',2019);
select is(pg_temp.wine_of('L')||' '||pg_temp.all_fresh(),'page 2019, version 2 none | offer_closed L | offer_closed L','the other wine follows its own correction');
select pg_temp.bidding('N','dale 3');select pg_temp.settle(1,'accept_offer','N',2);select pg_temp.settle(2,'withdraw_offer','N',2);select pg_temp.offer(3,'N');select pg_temp.settle(1,'accept_offer','N',3);select pg_temp.take_out('dale 3');select pg_temp.all_fresh();
select pg_temp.year('dale 4',2018);
select is(pg_temp.wine_of('N')||' '||pg_temp.offers('N')||' '||pg_temp.all_fresh(),'other page 2018, version 2 withdrawn, accepted changed none | none | offer_closed H','a listing whose bottle went after the yes follows too, and the buyer reads it');
update public.listings set expires_at=listed_at+interval '1 microsecond' where listing_id=pg_temp.id('I');
select pg_temp.year('hill 1',2020);
select is((pg_temp.listing('I')).version||' '||((pg_temp.listing('I')).expires_at<now()+interval '1 day'),'9 true','one whose days are over follows, and stays over');
select is(pg_temp.offers('D')||' '||(select count(*) from public.listing_offers o where o.wine_changed and o.listing_id not in (pg_temp.id('J'),pg_temp.id('N'))),'accepted, closed 0','only an agreement that stands is marked, and only on that listing');
-- Two corrections in one statement, which no command does yet.
select is(pg_temp.after(format('insert into public.stock_operations select (jsonb_populate_record(o,jsonb_build_object(''id'',pg_temp.key(60+i),''operation_key'',pg_temp.key(70+i)))).* from public.stock_operations o,generate_series(1,2) i where o.id=(select y.operation_id from public.collection_year_corrections y limit 1);
 update public.pilot_releases set vintage_year=2018 where id in (select k.release_id from public.pilot_packages k where k.id in (pg_temp.id(''hill''),pg_temp.id(''lane'')));
 insert into public.collection_year_corrections(owner_tenant_id,package_id,actor_ref,operation_id,before_kind,before_year,after_kind,after_year,corrected_at)
 select pg_temp.id(''cellar 1''),pg_temp.id(w),pg_temp.actor(1),pg_temp.key(60+i::integer),''year'',2020,''year'',2018,now()+interval ''1 hour'' from unnest(array[''hill'',''lane'']) with ordinality x(w,i)'),'select pg_temp.wine_of(''L'')||'' | ''||(pg_temp.listing(''I'')).version'),
 'page 2018, version 3 | 10','two in one statement reach the listings of both wines');
select is(pg_temp.said(format('update public.listing_offers set wine_changed=true where offer_id=%L',(select o.offer_id from public.listing_offers o where o.state='declined' limit 1))),'23514 new row for relation "listing_offers" violates check constraint "listing_offers_wine_changed_check"','an offer that never had a yes can''t be marked');
select is(pg_temp.said('update public.listing_offers set state=''waiting'',settled_at=null where wine_changed'),'23514 new row for relation "listing_offers" violates check constraint "listing_offers_wine_changed_check"','and one that is marked never waits again');

-- Everything that was told, and the limits of the table.
select is((select string_agg(distinct n.kind,' ' order by n.kind) from public.notices n),'agreement_ended enquiry_received listing_flagged offer_accepted offer_closed offer_declined offer_received','every kind of MARKET_NOTICES was given');
select is((select string_agg(distinct n.kind,' ' order by n.kind) from public.notices n where n.by_id is not null),'enquiry_received offer_received','only what a buyer sends keeps who it was');
select is((select string_agg(distinct n.kind,' ' order by n.kind) from public.notices n where n.to_id=pg_temp.member(1)),'agreement_ended enquiry_received listing_flagged offer_received','those of a seller');
select is((select count(*)::integer from public.notices n where n.to_id=pg_temp.member(1) and n.kind in ('offer_accepted','offer_declined','offer_closed') or n.to_id<>pg_temp.member(1) and n.kind not in ('offer_accepted','offer_declined','offer_closed')),0,'and those of a buyer never cross');
select is((select count(*)::integer from public.notices n where n.about_id<>n.opens_id or not exists(select 1 from public.listings l where l.listing_id=n.about_id)),0,'each is about a listing and opens it');
select is(pg_temp.said(format('insert into member_internal.coming_notices(to_id,kind,about_id,opens_id) values(%L,%L,%L,%L);select pg_temp.commit()',pg_temp.member(1),k,pg_temp.id('A'),pg_temp.id('A'))),'23514 NOTICE_DOES_NOT_FIT',w) from (values('offer_received','one that lacks its person stops the commit'),('offer_lost','and so does a kind that nobody knows')) v(k,w);
-- The login of the app's own calls (authenticator) loads safeupdate: a delete or an update without a condition is refused there, also inside a function. This suite has another login
-- and would never see it. So this reads the text of every function of the app, those of later migrations too.
create function pg_temp.bare(p_source text) returns text[] language sql immutable as $$
 with t as (select regexp_replace(p_source,'--[^\n]*','','g') src),
  m as (select m[1] said from t,regexp_matches(src,'(\m(?:delete\s+from\s+(?:only\s+)?[a-z_]|update\s+(?:only\s+)?(?!set\M)[a-z_][a-z0-9_.]*\s+(?:as\s+)?(?:[a-z_][a-z0-9_]*\s+)?set\M)[^;]*)','gi') m
   union all select m[1] from t,regexp_matches(src,'\((\s*(?:delete\s+from|update)\s+[^;)]*)','gi') m)
 select coalesce(array_agg(btrim(said) order by btrim(said)),'{}') from m where said !~* '\mwhere\M' $$;
select is(pg_temp.bare(E'begin delete from a.b;update a.c set d=1; -- where\n update a.c x set d=2 where x.e;insert into a.b values(1) on conflict do update set d=1;perform 1 from a.b x for update of x;end'),array['delete from a.b','update a.c set d=1'],'a statement without a condition is found');
select is(pg_temp.bare(E'begin delete from t;with x as (delete from a.b returning c) select 1 from x where c;with x as (delete from a.b where d(e) returning c) select 1 from x;end'),array['delete from a.b returning c','delete from t'],'also inside another one, and on a table of its own');
select is((select string_agg(p.oid::regprocedure::text,', ' order by 1) from pg_proc p where p.pronamespace::regnamespace::text ~ '^(public|.*_internal)$' and pg_temp.bare(p.prosrc)<>'{}'),null,'no function of the app has one');
select cmp_ok((select count(*)::integer from pg_proc p where p.pronamespace::regnamespace::text ~ '^(public|.*_internal)$' and p.prosrc ~* '\m(delete\s+from|update)\s+[a-z_]+\.'),'>',100,'and there are many to look at');

-- The locks. Those on notices come last, and no function of Market takes one itself.
select is((select string_agg(p.proname,', ' order by p.proname) from pg_proc p where p.pronamespace in ('public'::regnamespace,'member_internal'::regnamespace) and p.prosrc ~ '(public\.(listings|listing_offers|listing_enquiries)|member_internal\.coming_notices)\M' and p.prosrc ~ '\m(notify|forget_notice|lock_notices)\('),'end_notices, give_notices','only the trigger at commit gives and forgets. The one for a block or a profile that closes locks for it');
select is((select t.tgdeferrable||' '||t.tginitdeferred||' '||p.proname from pg_trigger t join pg_proc p on p.oid=t.tgfoid where t.tgrelid='member_internal.coming_notices'::regclass and not t.tgisinternal),'true true give_notices','and it waits for the commit');
select is((select p.prosrc ~ 'lock_notices\(array\(select x.to_id from member_internal\.coming_notices x\)\);.*loop.*forget_notice.*notify' from pg_proc p where p.oid='member_internal.give_notices()'::regprocedure),true,'it locks everybody''s before the first notice');
select is((select p.prosrc ~ 'order by g\.id for share of g;\s+perform 1 from public\.tenants.*order by t\.id for share of t;.*physical_bottles.*for share.*public\.listings.*for update' from pg_proc p where p.oid='public.save_listing(uuid,jsonb)'::regprocedure),true,'a save takes the grant, the tenant, the bottle and then the listing');
select is((select p.prosrc ~ 'from public\.scope_grants .*for no key update;.*from public\.tenants .*for no key update' from pg_proc p where p.oid='stock_internal.lock_physical_scope(uuid,uuid,text)'::regprocedure),true,'as every stock command does');
select is((select p.prosrc ~ 'order by x\.listing_id for update;.*update public\.listings' from pg_proc p where p.oid='member_internal.flag_listing()'::regprocedure)::text||' '||(select p.prosrc ~ 'order by x\.listing_id for update of x loop' from pg_proc p where p.oid='member_internal.follow_year()'::regprocedure),'true true','several listings go in the order of their ids');

-- The down file's guard, word for word.
select throws_ok($down$do $$begin
 if exists(select 1 from public.listing_offers where wine_changed) then raise exception using errcode='55000',message='MARKET_FOLLOW_UPS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MARKET_FOLLOW_UPS_DOWN_REQUIRES_NO_ROWS','not while an offer is marked');
update public.listing_offers set wine_changed=false where wine_changed;
select lives_ok($down$do $$begin
 if exists(select 1 from public.listing_offers where wine_changed) then raise exception using errcode='55000',message='MARKET_FOLLOW_UPS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with none marked it may go');
select * from finish();
