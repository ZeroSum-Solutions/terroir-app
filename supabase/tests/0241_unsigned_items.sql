-- 0241: nobody notices a suspension that was decided on something without its writer's name. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
-- 1 olga writes and sells, 2 max reads, has a chat with her and asked about a listing, 3 fay browses, 4 mia moderates, 5 ben adds the wine.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2411000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('f2412000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$ select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create temporary table s_id(name text primary key,id uuid);
create function pg_temp.id(p text) returns uuid language sql as $$ select s.id from pg_temp.s_id s where s.name=p $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,5) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select pg_temp.account(i),'authenticated','authenticated','suite-0241-'||i||'@example.test',now(),now(),now() from generate_series(1,5) i;
insert into s_member select i,pg_temp.join_as(i::integer,h||'_0241'),null from unnest(array['olga','max','fay','mia','ben']) with ordinality v(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
update public.surface_switches set is_on=true where kind in ('post','comment','message','listing_enquiry');
insert into public.moderator_grants(actor_id) values(pg_temp.actor(4));
insert into s_id values('olga',pg_temp.member(1)),('wine',gen_random_uuid()),('price',gen_random_uuid()),('page',gen_random_uuid()),('team',gen_random_uuid()),('listing',gen_random_uuid());

-- What she wrote: a post, a comment, a message to max and a price, and a post by a producer's page.
insert into public.wine_pages(wine_id,added_by,producer,name,style) values(pg_temp.id('wine'),pg_temp.member(5),'Estate 0241','Hill','red');
insert into public.wine_prices(price_id,member_id,wine_id,amount_minor,currency,shop,seen_on) values(pg_temp.id('price'),pg_temp.member(1),pg_temp.id('wine'),1000,'EUR','A shop','2026-12-01');
insert into public.producer_pages(page_id,name,country,added_by) values(pg_temp.id('page'),'Estate 0241','FR',pg_temp.member(5));
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.id('team'),pg_temp.id('page'),pg_temp.member(1),'x','accepted');
insert into s_id select 'estate',gen_random_uuid() union all select 'post',gen_random_uuid();
insert into public.posts(post_id,author_member_id,page_id,team_id,audience,text) values(pg_temp.id('estate'),pg_temp.member(1),pg_temp.id('page'),pg_temp.id('team'),'everyone','By the estate'),(pg_temp.id('post'),pg_temp.member(1),null,null,'everyone','By her');
create function pg_temp.send(who integer,p_to jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.send_message(pg_temp.key(),jsonb_build_object('kind','send','to',p_to,'text','Hello','wine',null,'photos','[]'::jsonb));end $$;
insert into s_id select 'chat',(pg_temp.send(2,jsonb_build_object('kind','member','memberId',pg_temp.member(1),'from',pg_temp.member(2)))->>'chatId')::uuid;
select pg_temp.as_user(1);
select public.accept_chat(pg_temp.key(),jsonb_build_object('kind','accept','chatId',pg_temp.id('chat')))->>'outcome';
insert into s_id select 'message',(pg_temp.send(1,jsonb_build_object('kind','chat','chatId',pg_temp.id('chat')))->>'messageId')::uuid;

-- One listing of hers, that max asked about. Nothing stands behind its bottle: only the listing is read here.
create function pg_temp.sell(p_name text,p_seller uuid) returns void language plpgsql as $$
declare b uuid:=gen_random_uuid();t uuid:=gen_random_uuid();
begin
 set local session_replication_role=replica;
 insert into public.physical_bottles(id,owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,captured_capacity_ml,remaining_ml,status) values(b,t,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,750,750,'sealed');
 insert into public.listings(listing_id,seller_id,bottle_id,owner_tenant_id,size_ml,wine_id,note,expires_at) values(pg_temp.id(p_name),p_seller,b,t,750,pg_temp.id('wine'),'Synthetic',now()+interval '9 days');
 set local session_replication_role=origin;end $$;
select pg_temp.sell('listing',pg_temp.member(1));
insert into public.listing_enquiries(listing_id,buyer_id,words) values(pg_temp.id('listing'),pg_temp.member(2),'Is it there?');

create function pg_temp.decide(p_action text,p_kind text,p_item text,p_until timestamptz default null) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,until,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  select p_kind,pg_temp.id(p_item),1+(select count(*) from public.moderation_actions x where x.kind=p_kind and x.item_id=pg_temp.id(p_item)),p_action,case when p_action='suspend' then 'spam' end,p_until,'x',1,
   pg_temp.actor(4),pg_temp.member(4),pg_temp.actor(1) $$;
-- Max's reports, and what he reads of them.
create function pg_temp.reports(p_kind text,p_item text) returns text language plpgsql as $$
begin perform pg_temp.as_user(2);return public.report_content(pg_temp.key(),p_kind,pg_temp.id(p_item),'spam',null)->>'outcome';end $$;
create function pg_temp.told(p_item text) returns text language plpgsql as $$
begin perform pg_temp.as_user(2);
 return (select x->>'outcome' from jsonb_array_elements(public.read_my_reports(null)#>'{body,rows}') x join public.content_reports r on r.report_id=(x->>'reportId')::uuid where r.item_id=pg_temp.id(p_item));end $$;
-- A listing for its seller, for max who asked about it, and for fay who looks through the listings of the wine.
create function pg_temp.listing(p_name text default 'listing') returns text language plpgsql as $$
declare own text;asked text;
begin
 perform pg_temp.as_user(1);own:=public.read_listing(pg_temp.id(p_name))#>>'{body,state}';
 perform pg_temp.as_user(2);begin asked:=public.read_listing(pg_temp.id(p_name))#>>'{body,state}';exception when insufficient_privilege then asked:='gone';end;
 perform pg_temp.as_user(3);return concat_ws(' ',own,asked,case when exists(select 1 from jsonb_array_elements(public.read_listings(pg_temp.id('wine'),null,null)#>'{body,rows}') x where x->>'listingId'=pg_temp.id(p_name)::text) then 'listed' else 'not listed' end);end $$;
select is(pg_temp.listing(),'open open listed','her listing is open, for whoever asked about it and for everybody');

-- What a suspension and its lift do, by what it was decided on.
create temporary table s_case as select * from (values(1,'wine_price','price','a price',false),(2,'post','estate','a post by a producer''s page',false),(3,'post','post','her own post',true),(4,'message','message','a message',true),
 (5,'member_profile','olga','her profile',true)) v(o,kind,item,name,signed);
create function pg_temp.over(p_kind text,p_item text,p_more text default '') returns text language sql as $$
 select pg_temp.after(format('select pg_temp.reports(%1$L,%2$L),pg_temp.decide(''suspend'',%1$L,%2$L)',p_kind,p_item)||p_more,format('select pg_temp.listing()||'', ''||pg_temp.told(%L)',p_item)) $$;
select is(pg_temp.over(c.kind,c.item),case when c.signed then 'paused gone not listed, acted' else 'open open listed, acted' end,'suspended over '||c.name) from s_case c order by c.o;
select is(pg_temp.over(c.kind,c.item,format(',pg_temp.decide(''lift'',%L,%L)',c.kind,c.item)),'open open listed, '||case when c.signed then 'reversed' else 'acted' end,'and lifted: '||c.name) from s_case c order by c.o;
select is(pg_temp.after($$select pg_temp.decide('suspend','wine_price','price')$$,'select member_internal.is_suspended(pg_temp.actor(1))::text'),'true','she is suspended all the same');
select is(pg_temp.after($$select pg_temp.reports('wine_price','price'),pg_temp.decide('dismiss','wine_price','price')$$,$$select pg_temp.told('price')$$),'not_acted','another decision on a price is told as before');
select is((select string_agg(k,', ') from unnest(array['member_profile','post','comment','message','wine_review','wine_price','listing','listing_enquiry','event_note','lesson','club','club_event','producer_page']) k where member_internal.is_unsigned(k,pg_temp.key(),'infinity')),'wine_price','of all kinds only a price never has a name on it');
select is(pg_temp.after($$select pg_temp.decide('suspend','post','estate'),pg_temp.as_user(1);update public.posts set deleted_at=now(),text=null where post_id=pg_temp.id('estate')$$,'select pg_temp.listing()'),'open open listed','also once the page''s post is deleted');

create function pg_temp.asks() returns text language plpgsql as $$
begin perform pg_temp.as_user(3);perform public.send_enquiry(pg_temp.key(),jsonb_build_object('kind','enquire','listingId',pg_temp.id('listing'),'words','Is it there?'))->>'enquiryId';return 'asked';exception when others then return sqlerrm;end $$;
select is(pg_temp.after(format('select pg_temp.decide(''suspend'',%L,%L)',c.kind,c.item),'select pg_temp.asks()'),case when c.signed then 'MARKET_NOT_FOUND' else 'asked' end,'fay asks about the listing, suspended over '||c.name) from s_case c order by c.o;

-- Two at once: the one on something with her name decides, for as long as it runs.
select is(pg_temp.after(format('select pg_temp.decide(''suspend'',%L,%L),pg_temp.decide(''suspend'',%L,%L)',a.kind,a.item,b.kind,b.item),'select pg_temp.listing()'),'paused gone not listed','one of each: '||a.name||' and then '||b.name) from s_case a join s_case b on a.item in ('price','post') and b.item in ('price','post') and a.o<>b.o order by a.o;
select is(pg_temp.after($$select pg_temp.decide('suspend','wine_price','price'),pg_temp.decide('suspend','post','post',clock_timestamp()+interval '200 milliseconds'),pg_sleep(0.25)$$,'select pg_temp.listing()'),'open open listed','and once only the one on the price still runs');
select is(pg_temp.after('update public.actors set disabled_at=now() where id=pg_temp.actor(1)',$$select member_internal.listing_state(l) from public.listings l where l.listing_id=pg_temp.id('listing')$$),'paused','a seller whose account is turned off is away as before');

-- She leaves and joins again under another name. What she wrote before is by a "Former member". So nothing of the new profile may move when a moderator
-- suspends over it, and max may not see two things turn at one moment. Each was reported before she left. The post went with the profile.
select is(pg_temp.reports(c.kind,c.item),'done',c.name||' is reported') from s_case c where c.signed order by c.o;
create function pg_temp.leaves() returns void language sql as $$ update public.member_profiles set closed_at=clock_timestamp(),display_name=null where member_id=pg_temp.member(1) $$;
select is(pg_temp.after(format('select pg_temp.decide(''suspend'',%1$L,%2$L)%3$s',c.kind,c.item,case when l.o=1 then format(',pg_temp.decide(''lift'',%L,%L),pg_temp.leaves()',c.kind,c.item) else format(',pg_temp.leaves(),pg_temp.decide(''lift'',%L,%L)',c.kind,c.item) end),
 format('select pg_temp.told(%L)',c.item)),l.told,'suspended over '||c.name||l.name) from s_case c cross join (values(1,'reversed',', lifted, and then she leaves: what was told stays'),(2,'acted',', and she leaves before the lift')) l(o,told,name) where c.signed order by c.o,l.o;
select pg_temp.leaves();
insert into s_id select 'kim',pg_temp.join_as(1,'kim_0241');
insert into s_id values('new',gen_random_uuid());
select pg_temp.sell('new',pg_temp.id('kim'));
insert into public.listing_enquiries(listing_id,buyer_id,words) values(pg_temp.id('new'),pg_temp.member(2),'And this one?');
select is(pg_temp.listing('new')||', '||pg_temp.told(c.item),'open open listed, waiting','before the decision on '||c.name) from s_case c where c.signed order by c.o;
select is(pg_temp.after(format('select pg_temp.decide(''suspend'',%L,%L)',c.kind,c.item)||l.more,format('select pg_temp.listing(''new'')||'', ''||pg_temp.told(%L)',c.item)),'open open listed, acted','a former member, suspended over '||c.name||case when l.more<>'' then ', and lifted' else '' end)
 from s_case c cross join lateral (values(''),(format(',pg_temp.decide(''lift'',%L,%L)',c.kind,c.item))) l(more) where c.signed order by c.o,l.more;
select is(pg_temp.after($$select pg_temp.reports('member_profile','kim'),pg_temp.decide('suspend','member_profile','kim')$$,$$select pg_temp.listing('new')||', '||pg_temp.told('kim')$$),'paused gone not listed, acted','suspended over the new profile: its listing is paused');
select is(pg_temp.after($$select pg_temp.decide('suspend','message','message'),pg_temp.decide('suspend','member_profile','kim')$$,$$select pg_temp.listing('new')$$),'paused gone not listed','and so with one of each');
select is(pg_temp.after($$select pg_temp.decide('suspend','message','message'),pg_temp.decide('suspend','member_profile','kim'),pg_temp.decide('lift','member_profile','kim')$$,$$select pg_temp.listing('new')||', '||pg_temp.told('message')$$),'open open listed, acted','one lift ends both: the listing is back, and the old report doesn''t turn');

-- Nobody asks the rule from outside.
select is((select string_agg(r||' '||p.proname,', ') from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and p.proname in ('is_unsigned','suspended_by_name','report_outcome','listing_state')
 and has_function_privilege(r,p.oid,'execute')),null,'these functions are for the database alone');
select * from finish();
