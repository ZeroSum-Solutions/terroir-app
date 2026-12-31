-- 0222: reviews of a wine, its rating, and the prices that members add. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix" are read by
-- src/test/contracts/pilot-review-matrix.test.ts too, which holds them against the fake of the port.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.wine_reviews,public.wine_review_versions,public.wine_prices;

-- 1 mia writes, 2 max follows her, 3 ben is blocked by her, 4 ada has an old age answer, 5 sue is suspended, 6 ned moderates, 7 has not joined,
-- 8 wes withdrew his consent, 9 sam works for the producer, 10 eve is anybody, 11 to 15 rate.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2221000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2222000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create temporary sequence s_key start 1000;
create temporary table s_thing(what text primary key,id uuid);
create function pg_temp.id(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_thing p where p.what=p_what $$;
insert into s_thing select n,gen_random_uuid() from unnest(array['hill','other','many','gone']) n;
insert into s_thing values('unknown',pg_temp.key(999));
create function pg_temp.ed(p_what text,p_year integer) returns uuid language sql as $$ select e.edition_id from public.wine_page_editions e where e.wine_id=pg_temp.id(p_what) and e.year is not distinct from p_year $$;

create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.run(who integer,p jsonb,k uuid default pg_temp.key(nextval('pg_temp.s_key')::integer)) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return case when p->>'kind' like '%price' then public.write_wine_price(k,p) else public.write_wine_review(k,p) end;end $$;
create function pg_temp.review(p_what text,p_edition uuid,p_stars integer,p_text text default null,p_audience text default 'everyone') returns jsonb language sql as $$
 select jsonb_build_object('kind','write_review','wineId',pg_temp.id(p_what),'editionId',p_edition,'halfStars',p_stars,'text',p_text,'audience',p_audience) $$;
create function pg_temp.price(p_what text,p_edition uuid,p_amount text,p_currency text default 'EUR',p_day date default current_date,p_shop text default 'Example Cellars') returns jsonb language sql as $$
 select jsonb_build_object('kind','add_price','wineId',pg_temp.id(p_what),'editionId',p_edition,'price',jsonb_build_object('amountMinor',p_amount,'currency',p_currency),'shop',p_shop,'seenOn',p_day) $$;
create function pg_temp.reads(who integer,p jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_wine_reviews(p)->'body';end $$;
create function pg_temp.visit(p jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(null);return public.public_wine_reviews(p)->'body';end $$;
create function pg_temp.q(p_view text,p_what text,p_edition uuid default null,p_after text default null) returns jsonb language sql as $$
 select jsonb_strip_nulls(jsonb_build_object('view',p_view,'wineId',pg_temp.id(p_what),'editionId',p_edition,'after',p_after)) $$;
-- The reviews in short: the handle and the half stars.
create function pg_temp.short(p jsonb) returns text language sql as $$ select coalesce(string_agg(coalesce(r#>>'{author,handle}',r#>>'{author,state}')||':'||(r->>'halfStars'),' ' order by o),'none') from jsonb_array_elements(p->'rows') with ordinality x(r,o) $$;
create function pg_temp.hide(p_kind text,p_item uuid,p_number integer default 1,p_action text default 'hide') returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id)
 values(p_kind,p_item,p_number,p_action,case when p_action='hide' then 'spam' end,'x',1,pg_temp.actor(6),pg_temp.member(6)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,15) i where i<>7;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0222-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,15) i;
insert into s_member select i,pg_temp.join_as(i::integer,i::integer,h||'_0222'),null from unnest(array['mia','max','ben','ada','sue','ned',null,'wes','sam','eve','one','two','three','four','five']) with ordinality v(h,i) where i<>7;
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(3));
insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(2),pg_temp.member(1),'yes');
insert into public.wine_pages(wine_id,added_by,producer,name,style) select id,pg_temp.member(2),'Suite 0222',initcap(what),'red' from s_thing where what<>'unknown';
insert into public.wine_page_editions(wine_id,year) values(pg_temp.id('hill'),2018),(pg_temp.id('hill'),2016),(pg_temp.id('hill'),null),(pg_temp.id('other'),2018);

-- Who may call what, and who reads the tables.
select is((select string_agg(p.proname||':'||r,' ' order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='public'::regnamespace and p.proname in ('write_wine_review','write_wine_price','read_wine_reviews','public_wine_reviews') and has_function_privilege(r,p.oid,'execute')),
 'public_wine_reviews:service_role read_wine_reviews:authenticated write_wine_price:authenticated write_wine_review:authenticated','the functions, by name');
create temporary table s_inner as select p.oid,p.prosecdef,p.proconfig,p.proname from pg_proc p where p.pronamespace='member_internal'::regnamespace and p.proname in ('review_words_ok','review_opens','price_opens','wine_line','end_wine_reviews','works_for','reviews_now',
 'wine_rating','prices_now','price_since','review_view','reviews_query_ok','reviews_view','hold_profile','item_facts_but_pages','can_see_but_pages','could_open_but_pages','is_party_but_pages');
select is((select count(*)::integer from s_inner),18,'all the inner ones are looked at');
select is((select string_agg(proname||':'||r,' ') from s_inner cross join unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,oid,'execute')),null,'the inner ones, nobody');
select is((select string_agg(proname,' ') from s_inner where proconfig is null or not proconfig @> array['search_path=""']),null,'each has an empty search path');
select is((select string_agg(r||' '||t||' '||p,', ') from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['wine_reviews','wine_review_versions','wine_prices']) t cross join unnest(array['select','insert','update','delete','truncate']) p
 where has_table_privilege(r,'public.'||t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class where relnamespace='public'::regnamespace and relname in ('wine_reviews','wine_review_versions','wine_prices') and relrowsecurity),3,'row security is on');
select is((select string_agg(pg_describe_object(d.classid,d.objid,d.objsubid),', ') from pg_depend d where d.refclassid='pg_proc'::regclass and d.refobjid='member_internal.end_wine_reviews()'::regprocedure),
 'trigger member_profiles_end_wine_reviews_trg on table member_profiles','the down file drops this function with cascade, and that takes only its own trigger');

-- Off at first. Then on.
select is((select string_agg(kind||' '||is_on,', ' order by kind) from public.surface_switches where kind in ('wine_review','wine_price')),'wine_price false, wine_review false','both land switched off');
update public.surface_switches set is_on=false where kind in ('wine_review','wine_price');
select is(pg_temp.said($$select pg_temp.run(1,pg_temp.review('hill',null,8))$$)||', '||pg_temp.said($$select pg_temp.run(1,pg_temp.price('hill',null,'1000'))$$),'42501 SAFETY_NOT_OPEN, 42501 SAFETY_NOT_OPEN','while they are off nobody writes');
select is(pg_temp.short(pg_temp.reads(1,pg_temp.q('reviews','hill'))),'none','and everyone still reads');
update public.surface_switches set is_on=true where kind in ('wine_review','wine_price');
update public.write_allowances set hourly=10000 where action in ('review','price');

-- What a command must be.
select is(pg_temp.said(format('select pg_temp.run(1,%L)',c)),'22023 REVIEWS_REQUEST_INVALID',w) from (values
 (pg_temp.review('hill',null,1),'below one star'),(pg_temp.review('hill',null,11),'above five'),(pg_temp.review('hill',null,8)||'{"halfStars":4.5}','not a whole half'),(pg_temp.review('hill',null,8)||'{"halfStars":"8"}','a text for a number'),
 (pg_temp.review('hill',null,8,''),'no words'),(pg_temp.review('hill',null,8,' x'),'words that aren''t trimmed'),(pg_temp.review('hill',null,8,repeat('x',2001)),'too many words'),(pg_temp.review('hill',null,8,null,'friends'),'another audience'),
 (pg_temp.review('hill',null,8)-'text','a part that is missing'),(pg_temp.review('hill',null,8)||'{"more":1}','a part too many'),(pg_temp.review('hill',null,8)||'{"wineId":"x"}','no id'),
 (pg_temp.price('hill',null,'0'),'for nothing'),(pg_temp.price('hill',null,'01'),'a zero in front'),(pg_temp.price('hill',null,'10','XYZ'),'another currency'),(pg_temp.price('hill',null,'10','EUR',current_date+3),'a day to come'),
 (pg_temp.price('hill',null,'10','EUR','1999-12-31'),'too long ago'),(pg_temp.price('hill',null,'10')||'{"seenOn":"2026-02-30"}','no such day'),(pg_temp.price('hill',null,'10')||'{"seenOn":"today"}','a word for a day'),(pg_temp.price('hill',null,'10','EUR',current_date,'a  b'),'a shop with odd spaces'),
 (pg_temp.price('hill',null,'10','EUR',current_date,repeat('x',121)),'a long shop'),('{"kind":"delete_price","priceId":null}','no price'),('{"kind":"delete_review"}','no review'),('{"kind":"other"}','another kind'),('[]','no object')) v(c,w);
select is(pg_temp.said($$select public.write_wine_review(null,pg_temp.review('hill',null,8))$$),'22023 REVIEWS_REQUEST_INVALID','no key');
select is(pg_temp.said(format('select pg_temp.run(1,%L)',c)),'42501 REVIEWS_WINE_NOT_FOUND',w) from (values
 (pg_temp.review('unknown',null,8),'no such wine'),(pg_temp.review('hill',pg_temp.ed('other',2018),8),'a vintage of another wine'),(pg_temp.price('unknown',null,'10'),'a price for no such wine')) v(c,w);
select is(pg_temp.after($$select pg_temp.hide('wine_page',pg_temp.id('hill'))$$,$$select concat_ws(', ',pg_temp.said('select pg_temp.run(1,pg_temp.review(''hill'',null,8))'),pg_temp.said('select pg_temp.run(1,pg_temp.price(''hill'',null,''8''))'),pg_temp.said('select pg_temp.visit(pg_temp.q(''reviews'',''hill''))'),
 pg_temp.visit(jsonb_build_object('view','totals','wineIds',jsonb_build_array(pg_temp.id('hill'))))->>'rows')$$),'42501 REVIEWS_WINE_NOT_FOUND, 42501 REVIEWS_WINE_NOT_FOUND, 42501 REVIEWS_WINE_NOT_FOUND, []','a hidden page takes nothing and shows nothing');

-- Writing, changing, and the versions before.
insert into s_thing select 'r1',(pg_temp.run(1,pg_temp.review('hill',pg_temp.ed('hill',2018),8,'Cherry, 0222'),pg_temp.key(100))->>'reviewId')::uuid;
select is(pg_temp.run(1,pg_temp.review('hill',pg_temp.ed('hill',2018),8,'Cherry, 0222'),pg_temp.key(100)),jsonb_build_object('version',1,'operationKey',pg_temp.key(100),'replayed',true,'kind','write_review','reviewId',pg_temp.id('r1'),'outcome','done'),'the same key says it again');
select is(pg_temp.said($$select pg_temp.run(1,pg_temp.review('hill',null,8),pg_temp.key(100))$$),'23505 REVIEWS_KEY_CONFLICT','for something else it can''t');
select is(pg_temp.run(1,pg_temp.review('hill',pg_temp.ed('hill',2018),8,'Cherry, 0222'))->>'outcome','unchanged','the same again changes nothing');
select is((select count(*)::integer from public.wine_review_versions),0,'and keeps no version');
select is(pg_temp.reads(1,pg_temp.q('reviews','hill',pg_temp.ed('hill',2018)))#>'{mine,changedAt}','null','not changed yet');
select is((select j->>'outcome'||' '||(j->>'reviewId'=pg_temp.id('r1')::text) from pg_temp.run(1,pg_temp.review('hill',pg_temp.ed('hill',2018),9,'Darker, 0222')) j),'done true','a change is of the same review');
select is((select jsonb_build_object('stars',m->'halfStars','earlier',(select jsonb_agg(e-'at') from jsonb_array_elements(m->'earlier') e),'at',m#>>'{earlier,0,at}'=m->>'writtenAt','changed',m->>'changedAt'>m->>'writtenAt','hidden',m->'hidden','audience',m->'audience')
 from (select pg_temp.reads(1,pg_temp.q('reviews','hill',pg_temp.ed('hill',2018)))->'mine') x(m)),'{"stars":9,"earlier":[{"halfStars":8,"text":"Cherry, 0222"}],"at":true,"changed":true,"hidden":false,"audience":"everyone"}','its writer reads the version before');
select is(pg_temp.reads(2,pg_temp.q('reviews','hill',pg_temp.ed('hill',2018)))->>'mine',null,'nobody else is told');
select ok(pg_temp.reads(2,pg_temp.q('reviews','hill'))::text not like '%Cherry, 0222%' and pg_temp.visit(pg_temp.q('reviews','hill'))::text not like '%Cherry, 0222%','nor reads it');
select is(pg_temp.run(1,pg_temp.review('hill',pg_temp.ed('hill',2018),9,'Darker, 0222','members'))->>'outcome'||' '||(select count(*) from public.wine_review_versions),'done 1','other readers for the same words make no version');
select is((pg_temp.reads(1,pg_temp.q('reviews','hill',pg_temp.ed('hill',2018)))#>>'{rows,0,own}')||' '||coalesce(pg_temp.reads(2,pg_temp.q('reviews','hill',pg_temp.ed('hill',2018)))#>>'{rows,0,own}','not told'),'members not told','who reads it is told to its writer alone');
select is(pg_temp.short(pg_temp.reads(2,pg_temp.q('reviews','hill')))||' / '||pg_temp.short(pg_temp.visit(pg_temp.q('reviews','hill'))),'mia_0222:9 / none','a review for members isn''t for a visitor');
select pg_temp.run(1,pg_temp.review('hill',null,6,'The wine, 0222'));
select pg_temp.run(1,pg_temp.review('hill',pg_temp.ed('hill',null),4,'Non-vintage, 0222'));
select is(pg_temp.short(pg_temp.reads(2,pg_temp.q('reviews','hill'))),'mia_0222:4 mia_0222:6 mia_0222:9','one for a vintage, one for non-vintage and one for none, newest first');
select is((select string_agg(coalesce(r->>'vintage','not known'),', ' order by o) from jsonb_array_elements(pg_temp.reads(2,pg_temp.q('reviews','hill'))->'rows') with ordinality x(r,o)),'non_vintage, not known, 2018','each under its vintage');
select is(concat_ws(' ',pg_temp.reads(1,pg_temp.q('reviews','hill'))#>>'{mine,halfStars}',pg_temp.reads(1,pg_temp.q('reviews','hill',pg_temp.ed('hill',null)))#>>'{mine,halfStars}',coalesce(pg_temp.reads(1,pg_temp.q('reviews','hill',pg_temp.ed('hill',2016)))->>'mine','none')),'6 4 none','one''s own for exactly what was asked');
select is(pg_temp.short(pg_temp.reads(2,pg_temp.q('reviews','hill',pg_temp.ed('hill',null))))||' / '||pg_temp.short(pg_temp.reads(2,pg_temp.q('reviews','hill',pg_temp.ed('hill',2016)))),'mia_0222:4 / none','one vintage alone');

-- Taking back.
select is(pg_temp.said(format('select pg_temp.run(2,%L)',jsonb_build_object('kind','delete_review','reviewId',i))),'42501 REVIEWS_NOT_FOUND',w) from (values(pg_temp.id('r1'),'somebody else''s'),(pg_temp.key(998),'none')) v(i,w);
select is(pg_temp.after(format('select pg_temp.run(1,%L)',jsonb_build_object('kind','delete_review','reviewId',pg_temp.id('r1'))),$$select concat_ws(' ',r.half_stars is null,r.text is null,(select count(*) from public.wine_review_versions),pg_temp.short(pg_temp.reads(2,pg_temp.q('reviews','hill'))),
 pg_temp.run(1,jsonb_build_object('kind','delete_review','reviewId',r.review_id))->>'outcome',pg_temp.run(1,pg_temp.review('hill',pg_temp.ed('hill',2018),5))->>'reviewId'<>r.review_id::text) from public.wine_reviews r where r.review_id=pg_temp.id('r1')$$),
 't t 0 mia_0222:4 mia_0222:6 unchanged t','the words, the stars and the versions go, twice is once, and a new one can be written');
select is(pg_temp.after($$update public.surface_switches set is_on=false;insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),'age-0','US','local-synthetic');
 update public.write_allowances set hourly=1$$,format('select pg_temp.run(1,%L)->>''outcome''',jsonb_build_object('kind','delete_review','reviewId',pg_temp.id('r1')))),'done','no switch, age or allowance stands in the way');

-- A mute, a block, a moderator and a person who left.
select is(pg_temp.after($$select pg_temp.as_user(2);select public.set_member_contact(pg_temp.key(140),'mute',pg_temp.member(1))$$,$$select pg_temp.short(pg_temp.reads(2,pg_temp.q('reviews','hill')))||' '||(pg_temp.reads(2,pg_temp.q('reviews','hill'))#>>'{rating,count}')$$),'none 3','a mute takes them out of the list, and not out of the count');
select is(pg_temp.short(pg_temp.reads(3,pg_temp.q('reviews','hill')))||' '||(pg_temp.reads(3,pg_temp.q('reviews','hill'))->'rating'=pg_temp.reads(10,pg_temp.q('reviews','hill'))->'rating'),'none true','whom she blocked sees none of them, and the same rating as anybody');
select is(pg_temp.after($$select pg_temp.hide('wine_review',pg_temp.id('r1'))$$,$$select concat_ws(' / ',pg_temp.short(pg_temp.reads(2,pg_temp.q('reviews','hill'))),pg_temp.short(pg_temp.reads(1,pg_temp.q('reviews','hill',pg_temp.ed('hill',2018)))),pg_temp.reads(1,pg_temp.q('reviews','hill',pg_temp.ed('hill',2018)))#>>'{mine,hidden}',pg_temp.reads(1,pg_temp.q('reviews','hill'))#>>'{rating,count}')$$),
 'mia_0222:4 mia_0222:6 / none / true / 2','a hidden one is in no list and no rating, and its writer is told');
select is(pg_temp.after($$select pg_temp.as_user(1);select public.close_membership(pg_temp.key(141))$$,$$select concat_ws(' ',(select count(*) from public.wine_reviews where half_stars is not null or text is not null),(select count(*) from public.wine_review_versions),pg_temp.short(pg_temp.visit(pg_temp.q('reviews','hill'))))$$),'0 0 none','a profile that closes takes them along');
select is(pg_temp.after($$select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(142),false,'membership-test-1')$$,$$select concat_ws(' ',pg_temp.short(pg_temp.reads(2,pg_temp.q('reviews','hill'))),pg_temp.reads(2,pg_temp.q('reviews','hill'))#>>'{rating,count}',jsonb_array_length(pg_temp.reads(1,pg_temp.q('reviews','hill'))->'rows'))$$),'none 0 3','without consent only the writer sees them');

-- The rating.
select pg_temp.run(who,pg_temp.review('other',pg_temp.ed('other',2018),stars)) from (values(11,10),(12,9),(13,9),(14,8)) v(who,stars);
select pg_temp.run(11,pg_temp.review('other',null,10));
select is(pg_temp.visit(pg_temp.q('reviews','other'))->'rating','{"count":5,"average":null}','five reviews by four people make no average');
select pg_temp.run(15,pg_temp.review('other',pg_temp.ed('other',2018),7));
select is(pg_temp.visit(pg_temp.q('reviews','other'))->>'rating'||' '||(pg_temp.visit(pg_temp.q('reviews','other',pg_temp.ed('other',2018)))->>'rating'),'{"count": 6, "average": 4.4} {"count": 5, "average": 4.3}','five people do, for the wine and for the vintage');
select is(pg_temp.after(format('select pg_temp.run(10,pg_temp.review(''other'',null,2,null,%L))',a),$$select pg_temp.visit(pg_temp.q('reviews','other'))#>>'{rating,count}'$$),n,'for '||a) from (values('members','7'),('followers','6'),('only_me','6')) v(a,n);
select pg_temp.run(9,pg_temp.review('other',null,10,'Ours, 0222'));
insert into public.producer_pages(page_id,name,country,added_by) values(pg_temp.key(300),'suite  0222','FR',pg_temp.member(9));
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.key(301),pg_temp.key(300),pg_temp.member(9),'x','waiting');
insert into public.producer_places(team_id,member_id,role) values(pg_temp.key(301),pg_temp.member(9),'manager');
create function pg_temp.staff() returns text language sql as $$ select concat_ws(' ',r->>'byProducer',pg_temp.visit(pg_temp.q('reviews','other'))#>>'{rating,count}') from jsonb_array_elements(pg_temp.visit(pg_temp.q('reviews','other'))->'rows') r where r->>'text'='Ours, 0222' $$;
select is(pg_temp.after(format('update public.producer_claims set state=%L where claim_id=pg_temp.key(301);update public.producer_places set until=case when %L then clock_timestamp() end',state,past),'select pg_temp.staff()'),answer,w) from (values
 ('waiting',false,'false 7','a claim that waits is no team'),('accepted',false,'true 6','who works for the producer is labelled and doesn''t count'),('accepted',true,'true 6','who worked for it too'),('ended',true,'true 6','also after the team ended'),('taken_away',true,'false 7','not for a claim that was taken away')) v(state,past,answer,w);
delete from public.wine_reviews where member_id=pg_temp.member(9);

-- Prices.
insert into s_thing select w,(pg_temp.run(who,pg_temp.price('hill',e,a,c,d))->>'priceId')::uuid from (values
 ('p1',1,pg_temp.ed('hill',2018),'4200','EUR',current_date-10),('p2',2,pg_temp.ed('hill',2018),'3950','EUR',current_date-20),('p3',10,pg_temp.ed('hill',2018),'5000','USD',current_date-5),
 ('p4',2,null,'100000000000','EUR',current_date-30),('p5',2,pg_temp.ed('hill',2016),'6000','EUR',(current_date-interval '3 years')::date),('p6',2,pg_temp.ed('hill',null),'2000','EUR',current_date-1)) v(w,who,e,a,c,d);
select is((select string_agg(concat_ws(' ',coalesce(r->>'vintage','not known'),r->>'currency',r->>'low',r->>'high',r->>'count'),', ' order by o) from jsonb_array_elements(pg_temp.visit(pg_temp.q('prices','hill'))->'ranges') with ordinality x(r,o)),
 '2018 EUR 3950 4200 2, 2018 USD 5000 5000 1, non_vintage EUR 2000 2000 1, not known EUR 100000000000 100000000000 1','a range for each vintage and currency, the newest first, and none for a price of three years ago');
select is((select string_agg(r#>>'{price,amountMinor}',' ' order by o) from jsonb_array_elements(pg_temp.visit(pg_temp.q('prices','hill'))->'rows') with ordinality x(r,o)),'2000 5000 4200 3950 100000000000 6000','every price in the list, by its day');
select is(pg_temp.reads(1,pg_temp.q('prices','hill',pg_temp.ed('hill',2018)))#>'{rows,1}',jsonb_build_object('priceId',pg_temp.id('p1'),'editionId',pg_temp.ed('hill',2018),'vintage',2018,'price','{"amountMinor":"4200","currency":"EUR"}'::jsonb,'shop','Example Cellars','seenOn',current_date-10,'own',true),'one price, to who added it');
select is(pg_temp.reads(3,pg_temp.q('prices','hill')),pg_temp.reads(5,pg_temp.q('prices','hill')),'whom she blocked gets the same as anybody');
select ok(pg_temp.visit(pg_temp.q('prices','hill'))::text not like '%'||pg_temp.member(1)||'%' and pg_temp.visit(pg_temp.q('prices','hill'))::text not like '%mia_0222%','and nobody is told whose it is');
select is(pg_temp.said(format('select pg_temp.run(2,%L)',jsonb_build_object('kind','delete_price','priceId',pg_temp.id('p1')))),'42501 REVIEWS_NOT_FOUND','somebody else''s price stays');
select is(pg_temp.after(format('select pg_temp.run(1,%L)',jsonb_build_object('kind','delete_price','priceId',pg_temp.id('p1'))),$$select concat_ws(' ',c.amount_minor is null,c.shop is null,jsonb_array_length(pg_temp.visit(pg_temp.q('prices','hill'))->'rows'),
 pg_temp.run(1,jsonb_build_object('kind','delete_price','priceId',c.price_id))->>'outcome') from public.wine_prices c where c.price_id=pg_temp.id('p1')$$),'t t 5 unchanged','one''s own goes, once');
select is(pg_temp.after(first,$$select jsonb_array_length(pg_temp.visit(pg_temp.q('prices','hill'))->'rows')::text$$),'5',w) from (values($$select pg_temp.hide('wine_price',pg_temp.id('p1'))$$,'a hidden price'),
 ($$select pg_temp.as_user(1);select public.close_membership(pg_temp.key(143))$$,'of a profile that closed'),($$select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(144),false,'membership-test-1')$$,'of who took the consent back')) v(first,w);
select is(pg_temp.said(format('select pg_temp.run(1,%L)',pg_temp.price('hill',null,'10','EUR',((clock_timestamp()+interval '14 hours') at time zone 'UTC')::date))),'ok','today, wherever it is latest');
delete from public.wine_prices where amount_minor=10;

-- Totals.
select is((select string_agg(r::text,' ' order by o) from jsonb_array_elements(pg_temp.visit(jsonb_build_object('view','totals','wineIds',jsonb_build_array(pg_temp.id('other'),pg_temp.id('unknown'),pg_temp.id('hill'))))->'rows') with ordinality x(r,o)),
 jsonb_build_object('wineId',pg_temp.id('other'),'rating','{"count":6,"average":4.4}'::jsonb,'prices','[]'::jsonb)::text||' '||jsonb_build_object('wineId',pg_temp.id('hill'),'rating','{"count":3,"average":null}'::jsonb,
 'prices','[{"currency":"EUR","low":"2000","high":"100000000000","count":4},{"currency":"USD","low":"5000","high":"5000","count":1}]'::jsonb)::text,'a list of wines, as asked, without one that isn''t there');
select is(pg_temp.said(format('select pg_temp.visit(%L)',q)),'22023 REVIEWS_REQUEST_INVALID',w) from (values('{"view":"totals","wineIds":[]}'::jsonb,'no wines'),(jsonb_build_object('view','totals','wineIds',(select jsonb_agg(gen_random_uuid()) from generate_series(1,21))),'21 wines'),
 (jsonb_build_object('view','totals','wineIds',jsonb_build_array(pg_temp.id('hill'),pg_temp.id('hill'))),'one twice'),('{"view":"totals","wineIds":"x"}','no list'),(pg_temp.q('reviews','hill',null,'x'),'a mark that isn''t one'),(pg_temp.q('reviews','hill')||'{"more":1}','a part too many'),
 ('{"view":"other"}','another view'),('[]','no object'),(null,'nothing')) v(q,w);

-- Merged pages. Mia has two reviews for 2018 then, and the one that was changed last is hers.
select pg_temp.run(1,pg_temp.review('other',pg_temp.ed('other',2018),3,'Older, 0222'));
select pg_temp.run(1,pg_temp.review('hill',pg_temp.ed('hill',2018),10,'Newer, 0222'));
create function pg_temp.merge() returns void language sql as $$ update public.wine_pages set merged_into=pg_temp.id('hill') where wine_id=pg_temp.id('other') $$;
select is(pg_temp.after('select pg_temp.merge()',$$select concat_ws(' ',pg_temp.visit(pg_temp.q('reviews','other'))->>'wineId'=pg_temp.id('hill')::text,pg_temp.visit(pg_temp.q('reviews','other'))#>>'{rating,count}',pg_temp.reads(1,pg_temp.q('reviews','other',pg_temp.ed('other',2018)))#>>'{mine,text}',
 pg_temp.visit(jsonb_build_object('view','totals','wineIds',jsonb_build_array(pg_temp.id('other'))))#>>'{rows,0,wineId}'=pg_temp.id('other')::text)$$),'t 9 Newer, 0222 t','an old id answers for the page that stands, and one person counts once for one vintage');
select is(pg_temp.after(format('select pg_temp.merge();select pg_temp.run(1,%L)',jsonb_build_object('kind','delete_review','reviewId',pg_temp.id('r1'))),$$select concat_ws(' ',coalesce(pg_temp.reads(1,pg_temp.q('reviews','hill',pg_temp.ed('hill',2018)))->>'mine','none'),(select count(*) from public.wine_reviews where member_id=pg_temp.member(1) and deleted_at is null))$$),'none 2','taking it back brings no older one');
select is(pg_temp.after('select pg_temp.merge()',$$select concat_ws(' ',(select count(*) from public.wine_reviews where member_id=pg_temp.member(1)),pg_temp.run(1,pg_temp.review('other',pg_temp.ed('other',2018),2))->>'reviewId'=pg_temp.id('r1')::text)$$),'4 t','writing under the old id changes the current one');

-- One person's reviews.
select is((select string_agg(concat_ws(' ',r#>>'{wine,name}',r#>>'{wine,vintage}',r->>'halfStars'),', ' order by o) from jsonb_array_elements(pg_temp.reads(2,jsonb_build_object('view','person','memberId',pg_temp.member(1)))->'rows') with ordinality x(r,o)),
 'Other 2018 3, Hill non_vintage 4, Hill 6, Hill 2018 10','with the names of the wines');
select is(pg_temp.after($$select pg_temp.hide('wine_page',pg_temp.id('hill'))$$,$$select pg_temp.reads(2,jsonb_build_object('view','person','memberId',pg_temp.member(1)))#>>'{rows,1,wine}'$$),null,'a hidden page loses its name');
select is(pg_temp.said(format('select pg_temp.reads(%s,%L)',who,jsonb_build_object('view','person','memberId',m))),'42501 REVIEWS_NOT_FOUND',w) from (values(3,pg_temp.member(1),'whom she blocked'),(2,pg_temp.key(998),'nobody')) v(who,m,w);

-- Pages: 45 reviews, three of them at one moment across the edge of a page.
create temporary table s_page(n integer,j jsonb);
insert into public.wine_prices(member_id,wine_id,amount_minor,currency,shop,seen_on) select pg_temp.member(1),pg_temp.id('many'),n,'EUR','Example Cellars',date '2021-06-01'-case when n between 19 and 21 then 20 else n end from generate_series(1,45) n;
do $$declare mark text;j jsonb;n integer:=0;
begin
 loop n:=n+1;j:=pg_temp.visit(pg_temp.q('prices','many',null,mark));insert into s_page values(n,j);mark:=j->>'next';exit when mark is null or n>5;end loop;
end $$;
select is((select string_agg(jsonb_array_length(j->'rows')::text,' ' order by n)||' '||(select count(distinct r->>'priceId') from s_page,jsonb_array_elements(j->'rows') r) from s_page),'20 20 5 45','three pages of prices, each once');
insert into public.wine_page_editions(wine_id,year) select pg_temp.id('many'),1900+n from generate_series(1,45) n;
insert into public.wine_reviews(member_id,wine_id,edition_id,audience,half_stars,written_at) select pg_temp.member(1),e.wine_id,e.edition_id,'everyone',8,timestamptz '2021-01-01'-interval '1 minute'*case when e.year between 1919 and 1921 then 1920 else e.year end from public.wine_page_editions e where e.wine_id=pg_temp.id('many');
truncate s_page;
do $$declare mark text;j jsonb;n integer:=0;
begin
 loop n:=n+1;j:=pg_temp.visit(pg_temp.q('reviews','many',null,mark));insert into s_page values(n,j);mark:=j->>'next';exit when mark is null or n>5;end loop;
end $$;
select is((select string_agg(jsonb_array_length(j->'rows')::text,' ' order by n)||' '||(select count(distinct r->>'reviewId') from s_page,jsonb_array_elements(j->'rows') r) from s_page),'20 20 5 45','three pages of reviews, each once');

-- Reports, and what the desk gets.
create function pg_temp.report(who integer,p_kind text,p_item uuid) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.report_content(pg_temp.key(nextval('pg_temp.s_key')::integer),p_kind,p_item,'spam',null);return 'reported';exception when others then return sqlerrm;end $$;
select is(pg_temp.report(who,kind,item),want,w) from (values(2,'wine_review',pg_temp.id('r1'),'reported','a review'),(3,'wine_review',pg_temp.id('r1'),'reported','by whom she blocked'),(2,'wine_price',pg_temp.id('p1'),'reported','a price'),
 (2,'wine_price',pg_temp.key(998),'SAFETY_NOT_FOUND','no such price')) v(who,kind,item,want,w);
select is((select item_text from public.content_reports where kind='wine_review' order by number limit 1),E'Suite 0222 Hill 2018\n5.0 of 5 stars\nNewer, 0222','the desk gets the wine, the stars and the words');
select is((select item_text||' '||(author_member_id=pg_temp.member(1))||' '||shared from public.content_reports where kind='wine_price' limit 1),E'Suite 0222 Hill 2018\nEUR 42.00\nExample Cellars\n'||(current_date-10)||' true false','the wine, the price, the shop, the day and who added it');
select is(pg_temp.after(format('update public.wine_reviews set audience=%L where review_id=pg_temp.id(''r1'')',a),$$select pg_temp.report(2,'wine_review',pg_temp.id('r1'))||' '||pg_temp.report(10,'wine_review',pg_temp.id('r1'))$$),want,'for '||a) from (values('followers','reported reported'),('only_me','SAFETY_NOT_FOUND SAFETY_NOT_FOUND')) v(a,want);

-- Who reads and who writes, in each state. As the server asks: for a visitor and whoever has not joined, public_wine_reviews.
select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(21),false,'membership-test-1');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(4),'age-0','US','local-synthetic');
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values('member_profile',pg_temp.member(5),1,'suspend','spam','x',1,pg_temp.actor(6),pg_temp.member(6),pg_temp.actor(5));
insert into s_thing select 'm1',(pg_temp.run(1,pg_temp.review('gone',null,8))->>'reviewId')::uuid;
insert into s_thing select 'm2',(pg_temp.run(1,pg_temp.price('gone',null,'800'))->>'priceId')::uuid;
create function pg_temp.state(p text) returns void language plpgsql as $$
begin
 if p in ('everyone','members','followers','only_me') then update public.wine_reviews set audience=p where review_id=pg_temp.id('m1');
 elsif p='hidden' then perform pg_temp.hide('wine_review',pg_temp.id('m1'));perform pg_temp.hide('wine_price',pg_temp.id('m2'));
 elsif p='withdrawn' then perform pg_temp.as_user(1);perform public.set_member_consent(pg_temp.key(145),false,'membership-test-1');end if;
end $$;
create function pg_temp.reader(p text) returns integer language sql immutable as $$ select case p when 'writer' then 1 when 'follower' then 2 when 'blocked' then 3 when 'old_age' then 4 when 'suspended' then 5 when 'not_joined' then 7 when 'no_consent' then 8 when 'member' then 10 end $$;
create function pg_temp.sees(p_reader text,p_view text) returns text language plpgsql as $$
begin return jsonb_array_length((case when p_reader in ('visitor','not_joined') then pg_temp.visit(pg_temp.q(p_view,'gone')) else pg_temp.reads(pg_temp.reader(p_reader),pg_temp.q(p_view,'gone')) end)->'rows');
exception when others then return sqlerrm;end $$;
create function pg_temp.writes(p_reader text) returns text language plpgsql as $$
begin return pg_temp.run(pg_temp.reader(p_reader),pg_temp.review('gone',null,3))->>'outcome';exception when others then return sqlerrm;end $$;
select is(pg_temp.after(format('select pg_temp.state(%L)',state),format('select concat_ws('' / '',pg_temp.sees(%1$L,''reviews''),pg_temp.sees(%1$L,''prices''),pg_temp.writes(%1$L))',reader)),concat_ws(' / ',reviews,prices,writes),reader||', '||state) from (values
-- matrix
 ('writer','everyone','1','1','done'),
 ('writer','members','1','1','done'),
 ('writer','followers','1','1','done'),
 ('writer','only_me','1','1','done'),
 ('writer','hidden','0','0','done'),
 ('writer','withdrawn','1','0','PEOPLE_CONSENT_NEEDED'),
 ('follower','everyone','1','1','done'),
 ('follower','members','1','1','done'),
 ('follower','followers','1','1','done'),
 ('follower','only_me','0','1','done'),
 ('follower','hidden','0','0','done'),
 ('follower','withdrawn','0','0','done'),
 ('member','everyone','1','1','done'),
 ('member','members','1','1','done'),
 ('member','followers','0','1','done'),
 ('member','only_me','0','1','done'),
 ('member','hidden','0','0','done'),
 ('member','withdrawn','0','0','done'),
 ('blocked','everyone','0','1','done'),
 ('blocked','members','0','1','done'),
 ('blocked','followers','0','1','done'),
 ('blocked','only_me','0','1','done'),
 ('blocked','hidden','0','0','done'),
 ('blocked','withdrawn','0','0','done'),
 ('no_consent','everyone','1','1','PEOPLE_CONSENT_NEEDED'),
 ('no_consent','members','1','1','PEOPLE_CONSENT_NEEDED'),
 ('no_consent','followers','0','1','PEOPLE_CONSENT_NEEDED'),
 ('no_consent','only_me','0','1','PEOPLE_CONSENT_NEEDED'),
 ('no_consent','hidden','0','0','PEOPLE_CONSENT_NEEDED'),
 ('no_consent','withdrawn','0','0','PEOPLE_CONSENT_NEEDED'),
 ('suspended','everyone','1','1','SAFETY_SUSPENDED'),
 ('suspended','members','1','1','SAFETY_SUSPENDED'),
 ('suspended','followers','0','1','SAFETY_SUSPENDED'),
 ('suspended','only_me','0','1','SAFETY_SUSPENDED'),
 ('suspended','hidden','0','0','SAFETY_SUSPENDED'),
 ('suspended','withdrawn','0','0','SAFETY_SUSPENDED'),
 ('old_age','everyone','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','members','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','followers','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','only_me','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','hidden','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age','withdrawn','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('not_joined','everyone','1','1','PEOPLE_NOT_JOINED'),
 ('not_joined','members','0','1','PEOPLE_NOT_JOINED'),
 ('not_joined','followers','0','1','PEOPLE_NOT_JOINED'),
 ('not_joined','only_me','0','1','PEOPLE_NOT_JOINED'),
 ('not_joined','hidden','0','0','PEOPLE_NOT_JOINED'),
 ('not_joined','withdrawn','0','0','PEOPLE_NOT_JOINED'),
 ('visitor','everyone','1','1','SETUP_AUTH_REQUIRED'),
 ('visitor','members','0','1','SETUP_AUTH_REQUIRED'),
 ('visitor','followers','0','1','SETUP_AUTH_REQUIRED'),
 ('visitor','only_me','0','1','SETUP_AUTH_REQUIRED'),
 ('visitor','hidden','0','0','SETUP_AUTH_REQUIRED'),
 ('visitor','withdrawn','0','0','SETUP_AUTH_REQUIRED')
-- end of matrix
) m(reader,state,reviews,prices,writes);

-- The down file. First nothing is there, then each reason alone.
set local session_replication_role=replica;
delete from public.moderation_actions;delete from public.content_reports;delete from public.wine_review_versions;delete from public.wine_reviews;delete from public.wine_prices;
select lives_ok($down$do $$begin
 if exists(select 1 from public.wine_reviews) or exists(select 1 from public.wine_prices) or exists(select 1 from public.content_reports where kind='wine_review') or exists(select 1 from public.content_reports where kind='wine_price') or exists(select 1 from public.moderation_actions where kind='wine_review') or exists(select 1 from public.moderation_actions where kind='wine_price') then
  raise exception using errcode='55000',message='WINE_REVIEWS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with nothing left it may go');
select pg_temp.hide('wine_price',pg_temp.key(998));
select throws_ok($down$do $$begin
 if exists(select 1 from public.wine_reviews) or exists(select 1 from public.wine_prices) or exists(select 1 from public.content_reports where kind='wine_review') or exists(select 1 from public.content_reports where kind='wine_price') or exists(select 1 from public.moderation_actions where kind='wine_review') or exists(select 1 from public.moderation_actions where kind='wine_price') then
  raise exception using errcode='55000',message='WINE_REVIEWS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','WINE_REVIEWS_DOWN_REQUIRES_NO_ROWS','not over a decision');
set local session_replication_role=origin;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('review_write','review_delete','price_add','price_delete')),2,'the answers that stay are of the two kinds that write');
delete from member_internal.requests where kind in ('review_write','review_delete','price_add','price_delete');
select is((select count(*)::integer from member_internal.requests r where r.kind like 'review%' or r.kind like 'price%'),0,'and none after the down file');
select * from finish();
