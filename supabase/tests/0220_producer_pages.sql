-- 0220: producer pages. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file
-- in BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix", and those between "names" and "end of names", are read by
-- src/test/contracts/pilot-producer-matrix.test.ts too, which holds them against the fake of the port and against names.ts.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.producer_saves,public.producer_history,public.producer_invites,public.producer_places,public.producer_decisions,public.producer_claims,public.producer_pages cascade;
delete from public.moderator_grants;

-- 1 mia runs the page, 2 max writes for it, 3 ben is blocked by mia, 4 ada has an old age answer, 5 sue moderated and is suspended, 6 ned moderates,
-- 7 has not joined, 8 wes withdrew his consent, 9 joe is a member like any other, 10 pat moderates and added the page, 11 kim moderates and claimed it, 12 lou.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2181000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2182000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid,handle text);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
create sequence pg_temp.s_key start 1000;
create function pg_temp.view(who integer,p_query jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.read_producers(p_query)->'body';end $$;
create function pg_temp.visit(p_query jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(null);return public.public_producers(p_query)->'body';end $$;
create temporary table s_page(what text primary key,id uuid);
create function pg_temp.p(p_what text) returns uuid language sql as $$ select p.id from pg_temp.s_page p where p.what=p_what $$;
create function pg_temp.c(p_kind text,p_what text,p_more jsonb default '{}') returns jsonb language sql as $$ select jsonb_build_object('kind',p_kind,'pageId',pg_temp.p(p_what))||p_more $$;
create function pg_temp.them(i integer,p_role text default null) returns jsonb language sql as $$ select jsonb_strip_nulls(jsonb_build_object('memberId',pg_temp.member(i),'role',p_role)) $$;
create function pg_temp.save(p_what text,p_version integer,p_name text,p_region text default null,p_about text default null) returns jsonb language sql as $$
 select pg_temp.c('save_page',p_what,jsonb_build_object('expectedVersion',p_version,'name',p_name,'region',p_region,'about',p_about)) $$;
create function pg_temp.claim_of(who integer,p_what text) returns uuid language sql as $$
 select c.claim_id from public.producer_claims c where c.member_id=pg_temp.member(who) and c.page_id=pg_temp.p(p_what) order by c.made_at desc limit 1 $$;
-- A command with the ids that this person's screens would show now: of their claim, of an invitation, of a place on the team. One that the command names stays.
create function pg_temp.shown(who integer,p_command jsonb) returns jsonb language sql as $$
 select case when p_command->>'kind'='withdraw_claim' then jsonb_build_object('claimId',coalesce((select c.claim_id from public.producer_claims c where c.member_id=pg_temp.member(who) and c.page_id::text=p_command->>'pageId' and c.state='waiting'),pg_temp.key(997)))
  when p_command->>'kind' in ('answer_invite','withdraw_invite') then jsonb_build_object('inviteId',coalesce((select i.invite_id from public.producer_invites i where i.page_id::text=p_command->>'pageId'
   and i.member_id::text=case when p_command->>'kind'='answer_invite' then pg_temp.member(who)::text else p_command->>'memberId' end),pg_temp.key(997)))
  when p_command->>'kind' in ('save_page','leave','set_role','remove_member') then jsonb_build_object('placeId',coalesce((select s.place_id from public.producer_places s join public.producer_claims c on c.claim_id=s.team_id
   where c.page_id::text=p_command->>'pageId' and s.until is null and s.member_id::text=case when p_command->>'kind' in ('save_page','leave') then pg_temp.member(who)::text else p_command->>'memberId' end),pg_temp.key(997)))
  else '{}' end||p_command $$;
-- One command under a new key, or under the key given.
create function pg_temp.act(who integer,p_command jsonb,k integer default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.write_producer(pg_temp.key(coalesce(k,nextval('pg_temp.s_key')::integer)),case when jsonb_typeof(p_command)='object' then pg_temp.shown(who,p_command) else p_command end);end $$;
create function pg_temp.decide(p_claim uuid,p_yes boolean,p_seen integer default 1) returns jsonb language sql as $$ select jsonb_build_object('kind','decide_claim','claimId',p_claim,'accept',p_yes,'note','Judged','claimsSeen',p_seen) $$;
create function pg_temp.finish_team(p_claim uuid,p_false boolean) returns jsonb language sql as $$ select jsonb_build_object('kind','end_team','claimId',p_claim,'falseClaim',p_false,'note','Over') $$;
create function pg_temp.q(p_view text,p_what text,p_more jsonb default '{}') returns jsonb language sql as $$ select jsonb_build_object('view',p_view,'id',pg_temp.p(p_what))||p_more $$;
create function pg_temp.names(p_body jsonb) returns text language sql as $$ select coalesce(string_agg(r->>'name',', ' order by o),'none') from jsonb_array_elements(coalesce(p_body->'rows',p_body->'pages')) with ordinality x(r,o) $$;
-- Two pages of one key go by id, so by chance.
create function pg_temp.sorted(p_body jsonb) returns text language sql as $$ select coalesce(string_agg(r->>'name',', ' order by r->>'name' collate "C"),'none') from jsonb_array_elements(p_body->'rows') r $$;
create function pg_temp.team(p_what text) returns text language sql as $$
 select coalesce(string_agg(m.i||' '||s.role,', ' order by m.i),'nobody') from public.producer_places s join public.producer_claims c on c.claim_id=s.team_id join pg_temp.s_member m on m.id=s.member_id
 where c.page_id=pg_temp.p(p_what) and s.until is null $$;
-- "ok" or the refusal.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.tried(who integer,p_command jsonb) returns text language sql as $$ select pg_temp.said(format('select pg_temp.act(%s,%L)',coalesce(who::text,'null'),p_command)) $$;
create function pg_temp.asked(who integer,p_query jsonb) returns text language sql as $$ select pg_temp.said(format('select pg_temp.view(%s,%L)',coalesce(who::text,'null'),p_query)) $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.moderate(p_kind text,p_item uuid,p_number integer,p_action text) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  values(p_kind,p_item,p_number,p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor(6),pg_temp.member(6),
   case when p_kind='member_profile' then (select p.actor_id from public.member_profiles p where p.member_id=p_item) end) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,12) i where i<>7;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0220-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,12) i;
insert into s_member select i,pg_temp.join_as(i,i,h),null,h from (values(1,'mia_0220'),(2,'max_0220'),(3,'ben_0220'),(4,'ada_0220'),(5,'sue_0220'),(6,'ned_0220'),(8,'wes_0220'),(9,'joe_0220'),(10,'pat_0220'),(11,'kim_0220'),(12,'lou_0220')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(5)),(pg_temp.actor(6)),(pg_temp.actor(10)),(pg_temp.actor(11));
select pg_temp.as_user(1);select public.set_member_contact(pg_temp.key(20),'block',pg_temp.member(3));
select pg_temp.as_user(8);select public.set_member_consent(pg_temp.key(21),false,'membership-test-1');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(4),'age-0','US','local-synthetic');
select pg_temp.moderate('member_profile',pg_temp.member(5),1,'suspend');

-- Off until somebody turns it on. Reading and taking back work all the same.
create function pg_temp.adds(p_name text,p_country text default 'FR') returns jsonb language sql as $$ select jsonb_build_object('kind','add_page','name',p_name,'country',p_country) $$;
select is((select is_on from public.surface_switches where kind='producer_page'),false,'producer pages land switched off');
select is(pg_temp.tried(1,pg_temp.adds('Early')),'42501 SAFETY_NOT_OPEN','so nobody adds one');
select is(pg_temp.view(1,'{"view":"directory"}'),'{"rows":[],"next":null}','the list reads as empty');
select is(pg_temp.visit('{"view":"directory"}'),'{"rows":[],"next":null}','for a visitor too');
update public.surface_switches set is_on=true where kind='producer_page';

-- Rights.
select is((select string_agg(t||' '||r||':'||p,' ') from unnest(array['pages','claims','decisions','places','invites','history','saves']) t,unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete','truncate']) p
 where has_table_privilege(r,'public.producer_'||t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class where relnamespace='public'::regnamespace and relname in ('producer_pages','producer_claims','producer_decisions','producer_places','producer_invites','producer_history','producer_saves') and relrowsecurity),7,'row security is on for all seven');
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('write_producer','read_producers','public_producers') and has_function_privilege(r,p.oid,'execute')),'authenticated read_producers, authenticated write_producer, service_role public_producers','one role for each function');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and none for the inner ones');

-- Adding a page.
create temporary table s_first as select pg_temp.act(10,pg_temp.adds('Château d’Essai'),40) j;
insert into s_page select 'essai',(j->>'pageId')::uuid from s_first;
select is((select j-'pageId' from s_first),jsonb_build_object('version',1,'operationKey',pg_temp.key(40),'replayed',false,'kind','add_page','claimId',null,'pageVersion',null,'outcome','done'),'the whole receipt');
select is(pg_temp.act(10,pg_temp.adds('Château d’Essai'),40),(select j||'{"replayed":true}' from s_first),'the same key answers the same');
select is(pg_temp.said($$select pg_temp.act(10,pg_temp.adds('Other'),40)$$),'23505 PRODUCER_KEY_CONFLICT','another command under it is refused');
select is(pg_temp.tried(1,pg_temp.adds(n)),'PT409 PRODUCER_EXISTS','is there already: '||n) from unnest(array['Château d’Essai','CHATEAU D''ESSAI','chateau dessai']) n;
insert into s_page select 'swiss',(pg_temp.act(1,pg_temp.adds('Chateau d''Essai','CH'))->>'pageId')::uuid;
select is((select count(*)::integer from public.producer_pages),2,'in another country it is another producer');
select is(pg_temp.tried(who,pg_temp.adds('Nowhere')),want,w) from (values(4,'42501 PEOPLE_AGE_NEEDED','an old age answer'),(5,'42501 SAFETY_SUSPENDED','a suspended person'),(7,'42501 PEOPLE_NOT_JOINED','whoever has not joined'),
 (8,'42501 PEOPLE_CONSENT_NEEDED','whoever withdrew consent'),(null,'42501 SETUP_AUTH_REQUIRED','nobody')) v(who,want,w);
select is(pg_temp.after('insert into member_internal.allowance_uses(actor_id,action) select pg_temp.actor(1),''producer_add'' from generate_series(1,10)',$$select pg_temp.tried(1,pg_temp.adds('Eleven'))$$),'54000 SAFETY_SLOW_DOWN','ten an hour');
select is((select count(*)::integer from public.producer_pages),2,'none of them left a page');

-- What a command may look like.
select is(pg_temp.tried(1,c),'22023 PRODUCER_REQUEST_INVALID',w) from (values
 (pg_temp.adds('x')-'country','no country'),(pg_temp.adds('x','fr'),'small letters'),(pg_temp.adds('x','FRA'),'three letters'),(pg_temp.adds('x')||'{"country":["FR"]}','a list of countries'),(pg_temp.adds('x')||'{"name":5}','a number for a name'),
 (pg_temp.adds('x')||'{"by":"me"}','one field too many'),(pg_temp.c('claim','essai','{"statement":""}'),'no words'),(pg_temp.c('claim','essai','{"statement":" x"}'),'untrimmed words'),(pg_temp.c('claim','essai',jsonb_build_object('statement',repeat('x',1001))),'too many words'),
 (pg_temp.c('claim','essai','{"statement":"a\tb"}'),'a tab'),(pg_temp.c('claim','essai','{"statement":"x"}')||'{"pageId":"x"}','no id'),(pg_temp.c('withdraw_claim','essai','{"pageId":null}'),'an empty id'),
 (pg_temp.save('essai',0,'Château d’Essai'),'version nought'),(pg_temp.save('essai',1,'Château d’Essai')||'{"expectedVersion":1.0}','a version with a point'),(pg_temp.save('essai',1,'Château d’Essai',repeat('x',81)),'a long region'),(pg_temp.save('essai',1,'Château d’Essai',E'a\nb'),'two lines in a region'),
 (pg_temp.save('essai',1,'Château d’Essai','a'||chr(8238)||'b'),'a region that turns words round'),(pg_temp.save('essai',1,'Château d’Essai',null,repeat('x',1001)),'a long text'),(pg_temp.save('essai',1,'Château d’Essai')-'about','no text field'),
 (pg_temp.save('essai',1,'Château d’Essai')||'{"photos":{"photos":[],"shown":[]}}','photos, which no page has yet'),(pg_temp.c('invite','essai',pg_temp.them(2,'owner')),'another role'),(pg_temp.c('invite','essai',pg_temp.them(2)),'no role'),
 (pg_temp.c('invite','essai',pg_temp.them(2,'writer'))||'{"role":["writer"]}','a list of roles'),(pg_temp.c('answer_invite','essai','{"accept":"yes"}'),'a word for yes'),(pg_temp.c('leave','essai'),'leaving without saying what ends'),
 (pg_temp.c('withdraw_claim','essai','{"claimId":null}'),'a claim that isn''t named'),(pg_temp.c('answer_invite','essai','{"accept":true,"inviteId":"x"}'),'no invitation''s id'),(pg_temp.c('withdraw_invite','essai',pg_temp.them(2)||'{"inviteId":null}'),'an invitation that isn''t named'),
 (pg_temp.save('essai',1,'Château d’Essai')||'{"placeId":null}','an edit from no place'),(pg_temp.c('leave','essai','{"endTeam":false,"placeId":null}'),'leaving no place'),(pg_temp.c('set_role','essai',pg_temp.them(2,'writer')||'{"placeId":5}'),'a number for a place'),(pg_temp.c('remove_member','essai',pg_temp.them(2)||'{"placeId":null}'),'removing from no place'),
 (pg_temp.decide(pg_temp.key(1),true)-'claimsSeen','a decision without the number seen'),(pg_temp.decide(pg_temp.key(1),true)||'{"note":""}','a decision without a note'),(pg_temp.finish_team(pg_temp.key(1),true)-'falseClaim','an end without its reason'),
 ('{"kind":"follow"}'::jsonb,'another kind'),('{}','no kind'),('[]','no object'),('1','a number'),(null,'nothing')) v(c,w);
select is(pg_temp.said($$select public.write_producer(null,pg_temp.adds('x'))$$),'22023 PRODUCER_REQUEST_INVALID','no key');

-- Reading. Nobody who only opens a page learns who added it.
select is(pg_temp.view(9,pg_temp.q('page','essai')),jsonb_build_object('page',jsonb_build_object('pageId',pg_temp.p('essai'),'name','Château d’Essai','country','FR','region',null,'claimed',false,'about',null,'photos','[]'::jsonb,'pageVersion',1),
 'me','{"role":null,"placeId":null,"hiddenFor":null,"invitedAs":null,"inviteId":null,"claimId":null,"iFollow":"no"}'::jsonb),'all that a member gets');
select is(pg_temp.visit(pg_temp.q('page','essai')),pg_temp.view(9,pg_temp.q('page','essai'))||'{"me":null}','a visitor gets the same without what is their own');
select is((select public.read_producers('{"view":"directory"}')-'body' from pg_temp.as_user(2)),jsonb_build_object('version',1,'view','directory','accountId',pg_temp.account(2)),'made for one account');
select is((select public.public_producers('{"view":"directory"}')-'body' from pg_temp.as_user(2)),'{"version":1,"view":"directory","accountId":null}','and for none');
select is(pg_temp.sorted(pg_temp.visit(jsonb_build_object('view','directory','name',n))),want,'search: '||n) from (values('essai','Chateau d''Essai, Château d’Essai'),('chateau ess','Chateau d''Essai, Château d’Essai'),('DESSAI','Chateau d''Essai, Château d’Essai'),
 ('ssai','none'),('...','none'),('essai other','none')) v(n,want);
select is(pg_temp.said(format('select pg_temp.%s%L)',f,q)),'22023 PRODUCER_REQUEST_INVALID',f||' '||coalesce(q::text,'null')) from unnest(array['view(2,','visit(']) f,(values
 ('{"view":"page"}'::jsonb),('{"view":"page","id":"x"}'),('{"view":"directory","after":"x"}'),('{"view":"directory","after":null}'),('{"view":"directory","name":""}'),('{"view":"directory","more":1}'),('{"view":"claims"}'),('{"view":"x"}'),('[]'),('1'),('"directory"'),(null)) v(q);
select is(pg_temp.said(format('select pg_temp.visit(%L)',q)),'22023 PRODUCER_REQUEST_INVALID','not for a visitor: '||(q->>'view')) from (values('{"view":"mine"}'::jsonb),('{"view":"my_claims"}'),('{"view":"my_invites"}'),(pg_temp.q('team','essai')),(pg_temp.q('history','essai')),('{"view":"claims","state":"waiting"}')) v(q);
select is(pg_temp.asked(2,q),'22023 PRODUCER_REQUEST_INVALID','a place that isn''t one: '||q::text) from (values('{"view":"my_claims","after":"x"}'::jsonb),('{"view":"my_claims","after":"2026-01-01T00:00:00.000000Z_f2182000-0000-4000-8000-000000000001"}'),('{"view":"claims","state":"past","after":""}'),('{"view":"my_invites","after":"x"}')) v(q);

-- Claiming.
create temporary table s_claim as select pg_temp.act(1,pg_temp.c('claim','essai','{"statement":"I make the wine.\nAsk me."}')) j;
select is((select j-'operationKey' from s_claim),jsonb_build_object('version',1,'replayed',false,'kind','claim','pageId',pg_temp.p('essai'),'claimId',pg_temp.claim_of(1,'essai'),'pageVersion',null,'outcome','done'),'a claim waits');
select is(pg_temp.act(1,pg_temp.c('claim','essai','{"statement":"Again"}'))->>'outcome','unchanged','a second one is the first');
select is((select statement from public.producer_claims),E'I make the wine.\nAsk me.','with its words as they were');
select is(pg_temp.view(1,pg_temp.q('page','essai'))#>>'{me,claimId}',pg_temp.claim_of(1,'essai')::text,'the page says that it waits');
select is(pg_temp.view(9,pg_temp.q('page','essai'))#>>'{me,claimId}',null,'to nobody else');
select is((pg_temp.view(1,'{"view":"my_claims"}')#>'{rows,0}')-'at',jsonb_build_object('claimId',pg_temp.claim_of(1,'essai'),'page',jsonb_build_object('state','page','pageId',pg_temp.p('essai'),'name','Château d’Essai'),'statement',E'I make the wine.\nAsk me.','state','waiting','decidedAt',null),'their own claims');
select is(pg_temp.tried(1,pg_temp.save('essai',1,'Château d’Essai','Médoc')),'42501 PRODUCER_NOT_ON_TEAM','a claim that waits gives no right yet');
select is(pg_temp.asked(1,pg_temp.q('team','essai')),'42501 PRODUCER_NOT_ON_TEAM','and shows no team');
select is(pg_temp.tried(9,pg_temp.c('withdraw_claim','essai')),'PT409 PRODUCER_GONE','nobody takes back a claim they never made');
select pg_temp.act(9,pg_temp.c('claim','essai','{"statement":"No, I do."}'));
-- What an old screen holds, to be sent again when something newer stands in its place.
create temporary table s_old(what text primary key,id uuid);
insert into s_old values('claim',pg_temp.claim_of(9,'essai'));
select is(pg_temp.act(9,pg_temp.c('withdraw_claim','essai'))-'operationKey',jsonb_build_object('version',1,'replayed',false,'kind','withdraw_claim','pageId',pg_temp.p('essai'),'claimId',(select id from s_old),'pageVersion',null,'outcome','done'),'a claim is taken back');
select pg_temp.act(9,pg_temp.c('claim','essai','{"statement":"Yes, I do."}'));
select is(pg_temp.tried(9,pg_temp.c('withdraw_claim','essai',jsonb_build_object('claimId',(select id from s_old))))||' '||(select state from public.producer_claims where claim_id=pg_temp.claim_of(9,'essai')),'PT409 PRODUCER_GONE waiting','an old screen doesn''t take back the next claim');
select pg_temp.act(11,pg_temp.c('claim','essai','{"statement":"A moderator''s own"}'));
select is(pg_temp.tried(9,pg_temp.c('claim','essai')||jsonb_build_object('pageId',pg_temp.key(999),'statement','x')),'42501 PRODUCER_NOT_FOUND','no such page');
insert into public.producer_pages(page_id,name,country,added_by) select pg_temp.key(900+n),'Filler '||n,'FR',pg_temp.member(10) from generate_series(1,5) n;
insert into public.producer_saves(page_id,part,value,saved_by) select page_id,'name',name,added_by from public.producer_pages where name like 'Filler%';
select is(pg_temp.after(format('insert into public.producer_claims(page_id,member_id,statement) select pg_temp.key(900+n),pg_temp.member(9),''x'' from generate_series(1,%s) n',n),
 $$select pg_temp.tried(9,pg_temp.c('claim','swiss','{"statement":"x"}'))$$),want,(n+1)||' waiting') from (values(3,'ok'),(4,'PT409 PRODUCER_FULL')) v(n,want);

-- The desk.
select is(pg_temp.asked(who,'{"view":"claims","state":"waiting"}'),want,w) from (values(1,'42501 SAFETY_NOT_MODERATOR','a member doesn''t see the desk'),(5,'42501 SAFETY_SUSPENDED','nor a suspended moderator'),(7,'42501 PEOPLE_NOT_JOINED','nor whoever has not joined')) v(who,want,w);
select is((select string_agg((r#>>'{person,handle}')||' '||(r->>'claimsMade')||' '||(r->>'othersWaiting')||' '||(r->>'refusedBefore'),', ' order by o) from jsonb_array_elements(pg_temp.view(6,'{"view":"claims","state":"waiting"}')->'rows') with ordinality x(r,o)),
 'mia_0220 4 2 0, joe_0220 4 2 0, kim_0220 4 2 0','the oldest first, with what stands beside it');
select is(pg_temp.view(6,'{"view":"claims","state":"waiting"}')#>>'{rows,0,eligible}','true','and that the claimant could run a team');
select is(pg_temp.after(f,$$select pg_temp.view(6,'{"view":"claims","state":"waiting"}')#>>'{rows,0,eligible}'$$),'false','not one '||w) from (values('select pg_temp.moderate(''member_profile'',pg_temp.member(1),1,''suspend'')','who is suspended'),
 ('insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),''age-0'',''US'',''local-synthetic'')','with an old age answer'),('select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(66),false,''membership-test-1'')','who withdrew consent')) v(f,w);
-- Whoever may get a yes is judged by their words, also without a name.
select is(pg_temp.after(f,$$select concat_ws(' ',r#>>'{person,state}',r->>'eligible',r->>'statement') from (select pg_temp.view(6,'{"view":"claims","state":"waiting"}')#>'{rows,0}' r) x$$),want,w) from (values
 ('select pg_temp.moderate(''member_profile'',pg_temp.member(1),1,''hide'')',E'hidden true I make the wine.\nAsk me.','a hidden profile hides the name alone'),
 ('select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(66),false,''membership-test-1'')','hidden false','the end of the consent hides the words too')) v(f,want,w);
select is(pg_temp.view(11,'{"view":"claims","state":"waiting"}')->'rows','[]','a moderator who claimed the page sees none of its claims');
select is(pg_temp.tried(11,pg_temp.decide(pg_temp.claim_of(w,'essai'),true,4)),'PT409 PRODUCER_GONE','nor decides one: '||w) from unnest(array[1,11]) w;
select is(pg_temp.tried(1,pg_temp.decide(pg_temp.claim_of(1,'essai'),true,4)),'42501 SAFETY_NOT_MODERATOR','a claimant can''t accept their own');
select is(pg_temp.tried(5,pg_temp.decide(pg_temp.claim_of(1,'essai'),true,4)),'42501 SAFETY_SUSPENDED','a suspended moderator decides nothing');
select is(pg_temp.after('update public.moderator_grants set revoked_at=clock_timestamp() where actor_id=pg_temp.actor(6)',$$select pg_temp.tried(6,pg_temp.decide(pg_temp.claim_of(1,'essai'),true,4))$$),'42501 SAFETY_NOT_MODERATOR','nor one whose grant is gone');
select is(pg_temp.tried(6,pg_temp.decide(pg_temp.claim_of(1,'essai'),true,3)),'PT409 PRODUCER_STALE','a claim came in since the desk read');
select is(pg_temp.tried(6,pg_temp.decide(pg_temp.key(999),true)),'PT409 PRODUCER_GONE','no such claim');
select is(pg_temp.after(f,$$select pg_temp.tried(6,pg_temp.decide(pg_temp.claim_of(1,'essai'),true,4))$$),want,w) from (values
 ('select pg_temp.moderate(''member_profile'',pg_temp.member(1),1,''suspend'')','PT409 PRODUCER_PERSON_UNAVAILABLE','a claimant who is suspended'),
 ('insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),''age-0'',''US'',''local-synthetic'')','PT409 PRODUCER_PERSON_UNAVAILABLE','a claimant with an old age answer'),
 ('select pg_temp.moderate(''producer_page'',pg_temp.p(''essai''),1,''hide'')','42501 PRODUCER_HIDDEN','a page that is hidden'),
 ('update public.surface_switches set is_on=false where kind=''producer_page''','ok','the switch doesn''t stop the desk')) v(f,want,w);
select is(pg_temp.act(6,pg_temp.decide(pg_temp.claim_of(1,'essai'),true,4))-'operationKey',jsonb_build_object('version',1,'replayed',false,'kind','decide_claim','pageId',pg_temp.p('essai'),'claimId',pg_temp.claim_of(1,'essai'),'pageVersion',null,'outcome','done'),'accepted');
select is(pg_temp.team('essai'),'1 manager','whoever claimed it manages it');
select is((select string_agg(m.i||' '||c.state,', ' order by m.i,c.made_at) from public.producer_claims c join s_member m on m.id=c.member_id),'1 accepted, 9 withdrawn, 9 closed, 11 closed','the others that waited are closed');
select is(pg_temp.tried(6,pg_temp.decide(pg_temp.claim_of(9,'essai'),true,4)),'PT409 PRODUCER_GONE','and can''t be accepted after it');
select is(pg_temp.tried(9,pg_temp.c('claim','essai','{"statement":"x"}')),'PT409 PRODUCER_CLAIMED','a page with a team takes no claim');
select is(pg_temp.view(6,'{"view":"claims","state":"accepted"}')#>'{rows,0,team}','{"claimantRole":"manager","managed":true}','the desk sees that it is managed');
select is(pg_temp.view(6,'{"view":"claims","state":"accepted"}')#>>'{rows,0,note}','Judged','with the note');
select is(position('Judged' in pg_temp.view(1,'{"view":"my_claims"}')::text),0,'which the claimant never gets');
select is(pg_temp.said(q),'23514 MEMBER_HISTORY_IMMUTABLE',q) from unnest(array['update public.producer_decisions set note=''x''','delete from public.producer_decisions','update public.producer_history set role=null','delete from public.producer_history']) q;

-- The team and its page.
select is(pg_temp.tried(1,pg_temp.save('essai',2,'Château d’Essai')),'PT409 PRODUCER_STALE','another version');
select is(pg_temp.tried(1,pg_temp.save('essai',1,'Château d’Autre')),'22023 PRODUCER_REQUEST_INVALID','a page never becomes another producer''s');
select is(pg_temp.act(1,pg_temp.save('essai',1,'Chateau d’Essai','Médoc',E'One.\nTwo.'))-'operationKey',jsonb_build_object('version',1,'replayed',false,'kind','save_page','pageId',pg_temp.p('essai'),'claimId',null,'pageVersion',2,'outcome','done'),'a manager saves it');
select is(pg_temp.act(1,pg_temp.save('essai',2,'Chateau d’Essai','Médoc',E'One.\nTwo.'))->>'outcome','unchanged','the same again changes nothing');
select is(pg_temp.visit(pg_temp.q('page','essai'))->'page',jsonb_build_object('pageId',pg_temp.p('essai'),'name','Chateau d’Essai','country','FR','region','Médoc','claimed',true,'about',E'One.\nTwo.','photos','[]'::jsonb,'pageVersion',2),'everyone reads it');
select is(pg_temp.tried(who,pg_temp.save('essai',2,'Chateau d’Essai','x')),want,w) from (values(9,'42501 PRODUCER_NOT_ON_TEAM','a member'),(6,'42501 PRODUCER_NOT_ON_TEAM','a moderator'),(10,'42501 PRODUCER_NOT_ON_TEAM','whoever added it')) v(who,want,w);
select is(pg_temp.tried(1,pg_temp.c('invite','essai',pg_temp.them(i,'writer'))),'42501 PEOPLE_NOT_FOUND',w) from (values(3,'nobody invites whom they blocked'),(8,'nor whoever withdrew consent')) v(i,w);
select is(pg_temp.tried(1,pg_temp.c('invite','essai',jsonb_build_object('memberId',pg_temp.key(999),'role','writer'))),'42501 PEOPLE_NOT_FOUND','nor nobody');
select is(pg_temp.tried(2,pg_temp.c('answer_invite','essai','{"accept":true}')),'PT409 PRODUCER_GONE','nobody joins uninvited');
select pg_temp.act(1,pg_temp.c('invite','essai',pg_temp.them(2,'writer')));
select is(pg_temp.act(1,pg_temp.c('invite','essai',pg_temp.them(2,'writer')))->>'outcome','unchanged','one invitation each');
select is((pg_temp.view(2,'{"view":"my_invites"}')#>'{rows,0}')-'at',jsonb_build_object('inviteId',(select invite_id from public.producer_invites),'page',jsonb_build_object('state','page','pageId',pg_temp.p('essai'),'name','Chateau d’Essai'),'role','writer','by',member_internal.person(pg_temp.member(1))),'whoever is invited sees who asked');
select is(pg_temp.view(2,pg_temp.q('page','essai'))#>>'{me,invitedAs}','writer','on the page as well');
select is(pg_temp.asked(2,pg_temp.q('team','essai')),'42501 PRODUCER_NOT_ON_TEAM','an invitation shows no team');
select is(pg_temp.after('select pg_temp.as_user(2);select public.set_member_contact(pg_temp.key(60),''block'',pg_temp.member(1))',$$select pg_temp.tried(2,pg_temp.c('answer_invite','essai','{"accept":true}'))$$),'PT409 PRODUCER_GONE','a block ends the invitation');
select is(pg_temp.after('select pg_temp.act(2,pg_temp.c(''answer_invite'',''essai'',''{"accept":false}''))','select pg_temp.team(''essai'')||(select count(*) from public.producer_invites)'),'1 manager0','a no leaves nothing');
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''withdraw_invite'',''essai'',pg_temp.them(2)))',$$select pg_temp.tried(2,pg_temp.c('answer_invite','essai','{"accept":true}'))$$),'PT409 PRODUCER_GONE','one that was taken back');
select is(pg_temp.after('select pg_temp.moderate(''member_profile'',pg_temp.member(2),1,''suspend'')',$$select pg_temp.tried(2,pg_temp.c('answer_invite','essai','{"accept":true}'))||' / '||pg_temp.tried(2,pg_temp.c('answer_invite','essai','{"accept":false}'))$$),'42501 SAFETY_SUSPENDED / ok','suspended: no joining, but declining');
insert into s_old select 'invite',invite_id from public.producer_invites;
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''invite'',''essai'',pg_temp.them(2,''manager'')))','select '||string_agg(format('pg_temp.tried(%s,%L)',who,c||jsonb_build_object('inviteId',(select id from s_old where what='invite'))),'||'' / ''||' order by who)||'||'' ''||pg_temp.team(''essai'')||'' ''||(select role from public.producer_invites)'),
 'PT409 PRODUCER_GONE / PT409 PRODUCER_GONE / PT409 PRODUCER_GONE 1 manager manager','an old screen neither answers nor takes back the invitation that came after it') from (values(1,pg_temp.c('withdraw_invite','essai',pg_temp.them(2))),(2,pg_temp.c('answer_invite','essai','{"accept":true}')),(2,pg_temp.c('answer_invite','essai','{"accept":false}'))) v(who,c);
select pg_temp.act(2,pg_temp.c('answer_invite','essai','{"accept":true}'));
select is(pg_temp.team('essai'),'1 manager, 2 writer','they join in the role they were asked for');
select is(pg_temp.act(1,pg_temp.c('invite','essai',pg_temp.them(2,'manager')))->>'outcome','unchanged','inviting whoever is there changes nothing');
select is(pg_temp.team('essai'),'1 manager, 2 writer','their role neither');
select is(pg_temp.tried(2,c),'42501 PRODUCER_MANAGERS_ONLY','not for a writer: '||(c->>'kind')) from (values(pg_temp.save('essai',2,'Chateau d’Essai','x')),(pg_temp.c('invite','essai',pg_temp.them(9,'writer'))),(pg_temp.c('withdraw_invite','essai',pg_temp.them(9))),
 (pg_temp.c('set_role','essai',pg_temp.them(2,'manager'))),(pg_temp.c('remove_member','essai',pg_temp.them(1)))) v(c);
select is(((pg_temp.view(2,pg_temp.q('team','essai'))->'role')||(select jsonb_agg(m->'person'->'handle' order by o) from jsonb_array_elements(pg_temp.view(2,pg_temp.q('team','essai'))->'members') with ordinality x(m,o)))::jsonb,'["writer","mia_0220","max_0220"]','a writer sees the team');
select is((select string_agg((h->>'act')||' '||coalesce(h#>>'{by,handle}',h#>>'{by,state}'),', ' order by o) from jsonb_array_elements(pg_temp.view(2,pg_temp.q('history','essai'))->'rows') with ordinality x(h,o)),
 'joined max_0220, invited mia_0220, page_saved mia_0220, team_started moderator','and what happened, without the moderator''s name');

-- The last manager can't go unnoticed.
select is(pg_temp.tried(1,pg_temp.c('leave','essai','{"endTeam":false}')),'PT409 PRODUCER_LAST_MANAGER','the last manager can''t leave');
select is(pg_temp.tried(1,pg_temp.c('set_role','essai',pg_temp.them(1,'writer'))),'PT409 PRODUCER_LAST_MANAGER','nor step down');
select is(pg_temp.tried(1,pg_temp.c('remove_member','essai',pg_temp.them(1))),'22023 PRODUCER_SELF','nor remove themselves');
select is(pg_temp.view(1,'{"view":"mine"}')#>>'{teams,0,onlyManager}','true','their list says so');
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''leave'',''essai'',''{"endTeam":true}''))','select pg_temp.team(''essai'')||'' ''||(select state from public.producer_claims where claim_id=pg_temp.claim_of(1,''essai''))||'' ''||(pg_temp.visit(pg_temp.q(''page'',''essai''))#>>''{page,claimed}'')'),
 'nobody ended false','unless they say that the team ends, for everyone on it');
select is(pg_temp.after(format('select pg_temp.as_user(1);select public.close_membership(pg_temp.key(61))'),$$select pg_temp.team('essai')||' '||pg_temp.tried(2,pg_temp.c('leave','essai','{"endTeam":false}'))$$),'nobody 42501 PRODUCER_NOT_ON_TEAM','a last manager who closes their profile ends the team');
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''set_role'',''essai'',pg_temp.them(2,''manager'')));select pg_temp.as_user(1);select public.close_membership(pg_temp.key(61))','select pg_temp.team(''essai'')'),'2 manager','with a second manager the team goes on');
select is(pg_temp.after('select pg_temp.as_user(1);select public.close_membership(pg_temp.key(61))','select string_agg(statement,''|'') from public.producer_claims where member_id=pg_temp.member(1)'),'','and their words to the moderators are gone');

-- Whoever left and came back has another place. What an old screen asks about the first one changes nothing in the second.
insert into s_old select 'place',s.place_id from public.producer_places s where s.member_id=pg_temp.member(2);
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''remove_member'',''essai'',pg_temp.them(2)));select pg_temp.act(1,pg_temp.c(''invite'',''essai'',pg_temp.them(2,''manager'')));select pg_temp.act(2,pg_temp.c(''answer_invite'',''essai'',''{"accept":true}''))',
 format('select pg_temp.tried(%s,%L)||'' ''||pg_temp.team(''essai'')',who,c||jsonb_build_object('placeId',(select id from s_old where what='place')))),'PT409 PRODUCER_STALE 1 manager, 2 manager','an old screen of a place: '||(c->>'kind'))
 from (values(2,pg_temp.c('leave','essai','{"endTeam":true}')),(2,pg_temp.save('essai',2,'Chateau d’Essai','x')),(1,pg_temp.c('set_role','essai',pg_temp.them(2,'writer'))),(1,pg_temp.c('remove_member','essai',pg_temp.them(2)))) v(who,c);
select is((select (j#>>'{teams,0,placeId}')||' '||(pg_temp.view(2,pg_temp.q('page','essai'))#>>'{me,placeId}')||' '||(pg_temp.view(1,pg_temp.q('team','essai'))#>>'{members,1,placeId}') from pg_temp.view(2,'{"view":"mine"}') j),(select id||' '||id||' '||id from s_old where what='place'),'their list, the page and the team name the same place');

-- Removed or suspended: from the next request on.
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''set_role'',''essai'',pg_temp.them(2,''manager'')))','select pg_temp.tried(2,pg_temp.save(''essai'',2,''Chateau d’Essai'',''Pauillac''))'),'ok','a second manager saves');
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''set_role'',''essai'',pg_temp.them(2,''manager'')));select pg_temp.act(1,pg_temp.c(''remove_member'',''essai'',pg_temp.them(2)))',
 'select '||string_agg(format('pg_temp.tried(2,%L)',c),'||'' / ''||')||'||'' / ''||pg_temp.asked(2,pg_temp.q(''team'',''essai''))||'' / ''||pg_temp.asked(2,pg_temp.q(''history'',''essai''))||'' / ''||(pg_temp.view(2,pg_temp.q(''page'',''essai''))->''me''->>''role'' is null)::text'),
 repeat('42501 PRODUCER_NOT_ON_TEAM / ',5)||'true','removed: neither writes nor reads as the team') from (values(1,pg_temp.save('essai',2,'Chateau d’Essai','x')),(2,pg_temp.c('invite','essai',pg_temp.them(9,'writer'))),(3,pg_temp.c('leave','essai','{"endTeam":true}'))) v(n,c);
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''set_role'',''essai'',pg_temp.them(2,''manager'')));select pg_temp.moderate(''member_profile'',pg_temp.member(2),1,''suspend'')',
 'select '||string_agg(format('pg_temp.tried(2,%L)',c),'||'' / ''||')),repeat('42501 SAFETY_SUSPENDED / ',4)||'42501 SAFETY_SUSPENDED','suspended: changes nothing')
 from (values(pg_temp.save('essai',2,'Chateau d’Essai','x')),(pg_temp.c('invite','essai',pg_temp.them(9,'writer'))),(pg_temp.c('set_role','essai',pg_temp.them(1,'writer'))),(pg_temp.c('remove_member','essai',pg_temp.them(1))),(pg_temp.c('withdraw_invite','essai',pg_temp.them(9)))) v(c);
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''set_role'',''essai'',pg_temp.them(2,''manager'')));select pg_temp.moderate(''member_profile'',pg_temp.member(2),1,''suspend'')',
 $$select pg_temp.asked(2,pg_temp.q('team','essai'))||' / '||pg_temp.asked(2,pg_temp.q('history','essai'))||' / '||pg_temp.asked(2,'{"view":"mine"}')||' / '||pg_temp.asked(2,'{"view":"my_invites"}')||' / '||pg_temp.tried(2,pg_temp.c('leave','essai','{"endTeam":false}'))$$),
 '42501 SAFETY_SUSPENDED / 42501 SAFETY_SUSPENDED / ok / ok / ok','nor reads as the team, but finds the way out');
select is(pg_temp.after('select pg_temp.act(1,pg_temp.c(''set_role'',''essai'',pg_temp.them(2,''manager'')));select pg_temp.act(2,pg_temp.c(''invite'',''essai'',pg_temp.them(9,''manager'')));'||f,
 $$select pg_temp.tried(9,pg_temp.c('answer_invite','essai','{"accept":true}'))$$),'PT409 PRODUCER_GONE',w) from (values('select pg_temp.act(1,pg_temp.c(''remove_member'',''essai'',pg_temp.them(2)))','the invitations of somebody who was removed go with them'),
 ('select pg_temp.act(1,pg_temp.c(''set_role'',''essai'',pg_temp.them(2,''writer'')))','those of a manager who becomes a writer too'),('select pg_temp.as_user(2);select public.close_membership(pg_temp.key(62))','and of one who closes their profile')) v(f,w);
select is(pg_temp.after('update public.surface_switches set is_on=false where kind=''producer_page''',
 $$select pg_temp.tried(1,pg_temp.save('essai',2,'Chateau d’Essai','x'))||' / '||pg_temp.tried(1,pg_temp.c('invite','essai',pg_temp.them(9,'writer')))||' / '||pg_temp.tried(2,pg_temp.c('leave','essai','{"endTeam":false}'))||' / '||pg_temp.asked(1,pg_temp.q('team','essai'))$$),
 '42501 SAFETY_NOT_OPEN / 42501 SAFETY_NOT_OPEN / ok / ok','switched off: no change, but leaving and reading');

-- No answer for everyone names anybody. Whatever a page went through, by id, handle or name.
insert into public.wine_pages(wine_id,added_by,producer,name,style) select pg_temp.key(800+n),pg_temp.member(1),p,w,'red' from (values(1,'CHÂTEAU D''ESSAI','Alpha'),(2,'Chateau d’Essai','Beta'),(3,'Somebody else','Gamma'),(4,'Chateau dEssai','Hidden')) v(n,p,w);
select pg_temp.moderate('wine_page',pg_temp.key(804),1,'hide');
create temporary table s_public(who text,j jsonb);
create function pg_temp.look() returns void language plpgsql as $$
declare q jsonb;who integer;
begin
 foreach q in array array['{"view":"directory"}'::jsonb,'{"view":"directory","name":"essai"}',pg_temp.q('page','essai'),pg_temp.q('wines','essai'),jsonb_build_object('view','of_wine','id',pg_temp.key(801))] loop
  begin insert into s_public values('visitor',pg_temp.visit(q));exception when insufficient_privilege then null;end;
  foreach who in array array[9,6,10,3] loop
   begin insert into s_public values(who::text,pg_temp.view(who,q));exception when insufficient_privilege then null;end;
  end loop;
 end loop;
end $$;
select pg_temp.look();
select pg_temp.moderate('producer_page',pg_temp.p('essai'),1,'hide');
select pg_temp.look();
select pg_temp.moderate('producer_page',pg_temp.p('essai'),2,'restore');
select is((select count(*)::integer from s_public),40,'five answers for each of five readers, and without the page while it is hidden');
select is((select string_agg(distinct s.who||': '||m.handle,', ') from s_public s,s_member m where strpos(s.j::text,m.id::text)>0 or strpos(s.j::text,m.actor::text)>0 or strpos(s.j::text,m.handle)>0 or strpos(s.j::text,initcap(m.handle))>0 or strpos(s.j::text,pg_temp.account(m.i)::text)>0),null,'none names a person');
select is((select string_agg(distinct s.who,', ') from s_public s,public.producer_claims c where strpos(s.j::text,c.claim_id::text)>0),null,'or a claim');
select is(pg_temp.names(pg_temp.visit(pg_temp.q('wines','essai'))),'Alpha, Beta','its wines, without a hidden one');
select is(pg_temp.after('update public.wine_pages set merged_into=pg_temp.key(803) where wine_id=pg_temp.key(802)','select pg_temp.names(pg_temp.visit(pg_temp.q(''wines'',''essai'')))'),'Alpha','nor one that is now another''s');
select is(pg_temp.names(pg_temp.visit(jsonb_build_object('view','of_wine','id',w))),want,'pages of a wine: '||want) from (values(pg_temp.key(801),'Chateau d’Essai, Chateau d''Essai'),(pg_temp.key(803),'none'),(pg_temp.key(999),'none'),(pg_temp.key(804),'none')) v(w,want);

-- Reports and hides.
create function pg_temp.report(who integer,p_what text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(nextval('pg_temp.s_key')::integer),'producer_page',pg_temp.p(p_what),'spam',null)->>'outcome';end $$;
create function pg_temp.judge(who integer,p_what text,p_action text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select public.decide_case(pg_temp.key(nextval('pg_temp.s_key')::integer),'producer_page',pg_temp.p(p_what),p_action,case when p_action='hide' then 'spam' end,null,'Judged',c.reports,c.decisions,c.suspensions)->>'action' from member_internal.case_facts('producer_page',pg_temp.p(p_what)) c);end $$;
select isnt(pg_temp.report(3,'essai'),null,'whoever a manager blocked reports the page');
select is((select item_text from public.content_reports where kind='producer_page'),E'Chateau d’Essai\nMédoc\nOne.\nTwo.','the desk gets its words');
select is((select f.author_member_id=pg_temp.member(1) and f.shared from member_internal.item_facts('producer_page',pg_temp.p('essai')) f),true,'and who saved it last');
-- What Safety tells whoever reported it: that they did, and nobody on the team, by id, account, handle or name. Only the desk says who saved it.
create function pg_temp.safety_says(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return public.report_content(pg_temp.key(nextval('pg_temp.s_key')::integer),'producer_page',pg_temp.p('essai'),'spam',null)::text||public.read_my_reports(null)::text||public.read_my_notices(null)::text||public.read_my_standing()::text;end $$;
select is((select string_agg(distinct x.what,' ') from (select pg_temp.safety_says(9) said) s,
  (select m.i,v.what,v.word from pg_temp.s_member m join public.member_profiles p on p.member_id=m.id cross join lateral (values('id',m.id::text),('account',m.actor::text),('login',pg_temp.account(m.i)::text),('handle',p.handle),('name',p.display_name)) v(what,word) where m.i in (1,2)) x
  where strpos(s.said,x.word)>0),null,'a reporter hears of nobody on the team');
select ok(strpos(pg_temp.safety_says(9),'"producer_page"')>0,'only that they reported a producer page');
select is(pg_temp.said($$select pg_temp.as_user(9)::text||public.read_case('producer_page',pg_temp.p('essai'),null)::text$$)||' / '||pg_temp.said($$select pg_temp.as_user(9)::text||public.read_case_desk('open',null)::text$$),
 '42501 SAFETY_NOT_MODERATOR / 42501 SAFETY_NOT_MODERATOR','and the case is for moderators');
select is(pg_temp.said(format('select pg_temp.judge(%s,''essai'',''hide'')',who)),'42501 SAFETY_NOT_FOUND',w) from (values(11,'a moderator who claimed it can''t judge it'),(10,'nor one who added it')) v(who,w);
select is(pg_temp.judge(6,'essai','hide'),'hide','another moderator hides it');
select is(pg_temp.names(pg_temp.visit('{"view":"directory","name":"essai"}')),'Chateau d''Essai','it is gone from the list');
select is(pg_temp.names(pg_temp.view(1,'{"view":"directory","name":"essai"}')),'Chateau d''Essai','for its team as well');
select is(pg_temp.names(pg_temp.visit(jsonb_build_object('view','of_wine','id',pg_temp.key(801)))),'Chateau d''Essai','and from the wine');
select is(pg_temp.view(1,pg_temp.q('page','essai'))#>>'{me,hiddenFor}','spam','its team reads the page, and why');
select is(pg_temp.asked(9,pg_temp.q('wines','essai'))||' / '||pg_temp.asked(1,pg_temp.q('wines','essai')),'42501 PRODUCER_NOT_FOUND / 42501 PRODUCER_NOT_FOUND','its wines nobody');
select is(pg_temp.said($$select pg_temp.report(9,'essai')$$),'42501 SAFETY_NOT_FOUND','nobody reports what they can''t open');
select is(pg_temp.tried(1,pg_temp.save('essai',2,'Château d’Essai','Médoc','Better.')),'ok','a manager mends it while it is hidden');
select is(pg_temp.tried(1,pg_temp.c('invite','essai',pg_temp.them(9,'writer'))),'42501 PRODUCER_HIDDEN','but invites nobody');
select is(pg_temp.after('select 1',$$select pg_temp.tried(9,pg_temp.adds('Château d’Essai'))$$),'ok','a hidden page doesn''t keep its name from others');
select is(pg_temp.judge(6,'essai','restore'),'restore','it comes back');
select is(pg_temp.sorted(pg_temp.visit('{"view":"directory","name":"essai"}')),'Chateau d''Essai, Château d’Essai','for everyone');

-- A moderator ends a team. After a false claim what it saved goes too.
select is(pg_temp.tried(who,pg_temp.finish_team(pg_temp.claim_of(1,'essai'),true)),want,w) from (values(2,'42501 SAFETY_NOT_MODERATOR','a member ends no team'),(11,'PT409 PRODUCER_GONE','nor a moderator who claimed the page'),(5,'42501 SAFETY_SUSPENDED','nor a suspended one')) v(who,want,w);
select is(pg_temp.after('select pg_temp.act(6,pg_temp.finish_team(pg_temp.claim_of(1,''essai''),false))','select pg_temp.team(''essai'')||'' ''||(pg_temp.visit(pg_temp.q(''page'',''essai''))#>>''{page,about}'')||'' ''||pg_temp.tried(1,pg_temp.save(''essai'',3,''Château d’Essai''))'),
 'nobody Better. 42501 PRODUCER_NOT_ON_TEAM','ended: what it wrote stays, its right doesn''t');
select is(pg_temp.act(6,pg_temp.finish_team(pg_temp.claim_of(1,'essai'),true))->>'outcome','done','a false claim');
select is(pg_temp.visit(pg_temp.q('page','essai'))->'page',jsonb_build_object('pageId',pg_temp.p('essai'),'name','Château d’Essai','country','FR','region',null,'claimed',false,'about',null,'photos','[]'::jsonb,'pageVersion',4),'the page is as it was before that team');
select is(pg_temp.team('essai'),'nobody','without a team');
select is(pg_temp.act(6,pg_temp.finish_team(pg_temp.claim_of(1,'essai'),f))->>'outcome','unchanged','a second time changes nothing') from unnest(array[true,false]) f;
select is(pg_temp.view(1,'{"view":"my_claims"}')#>>'{rows,0,state}','taken_away','the claimant reads what became of it');
select is(pg_temp.view(6,'{"view":"claims","state":"past"}')#>>'{rows,0,state}','taken_away','the desk as well');
select pg_temp.act(1,pg_temp.c('claim','essai','{"statement":"Once more"}'));
select is(pg_temp.view(6,'{"view":"claims","state":"waiting"}')#>>'{rows,0,refusedBefore}','1','and what was refused before stands beside the next');
select is(pg_temp.act(6,pg_temp.decide(pg_temp.claim_of(1,'essai'),false))->>'outcome','done','declined');
select is(pg_temp.view(1,'{"view":"my_claims"}')#>>'{rows,0,state}','declined','and told');
select pg_temp.act(2,pg_temp.c('claim','essai','{"statement":"Me then"}'));
select pg_temp.as_user(2);select public.close_membership(pg_temp.key(63));
select is((select state||statement from public.producer_claims where claim_id=pg_temp.claim_of(2,'essai')),'withdrawn','a profile that closes takes back its claims and their words');

-- Pages of a list: 120 pages, three of one name across the edge.
insert into public.producer_pages(page_id,name,country,added_by) select ('f2183000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Page '||lpad((case when n between 49 and 51 then 50 else n end)::text,3,'0'),chr(64+1+n%26)||'X',pg_temp.member(10) from generate_series(1,120) n;
create temporary table s_list(n integer,j jsonb);
do $$declare mark text;j jsonb;n integer:=0;
begin loop n:=n+1;j:=pg_temp.visit(jsonb_strip_nulls(jsonb_build_object('view','directory','name','page','after',mark)));insert into s_list values(n,j);mark:=j->>'next';exit when mark is null or n>9;end loop;end $$;
select is((select string_agg(jsonb_array_length(j->'rows')::text,' ' order by n) from s_list),'50 50 20','three pages');
select is((select count(distinct r->>'pageId')::integer from s_list,jsonb_array_elements(j->'rows') r),120,'each once');
insert into public.producer_claims(page_id,member_id,statement,state,made_at,state_since) select ('f2183000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,pg_temp.member(12),'x',v.s,t.moment,t.moment from (values('waiting'),('declined')) v(s),generate_series(1,120) n
 cross join lateral (select timestamptz '2026-01-01'+interval '1 minute'*(case when n between 49 and 51 then 50 else n end) moment) t;
insert into public.producer_invites(page_id,member_id,role,invited_by,invited_at) select c.page_id,c.member_id,'writer',pg_temp.member(10),c.made_at from public.producer_claims c where c.member_id=pg_temp.member(12) and c.state='waiting';
truncate s_list;
create temporary table s_claims(v text,n integer,j jsonb);
do $$declare mark text;j jsonb;n integer;v text;
begin foreach v in array array['waiting','past','my_claims','my_invites'] loop mark:=null;n:=0;loop n:=n+1;
 j:=pg_temp.view(case when v like 'my%' then 12 else 6 end,jsonb_strip_nulls(jsonb_build_object('view',case when v like 'my%' then v else 'claims' end,'state',case when v not like 'my%' then v end,'after',mark)));
 insert into s_claims values(v,n,j);mark:=j->>'next';exit when mark is null or n>9;end loop;end loop;end $$;
select is((select count(*)::integer||' '||count(distinct coalesce(r->>'claimId',r->>'inviteId')) from s_claims s,jsonb_array_elements(s.j->'rows') r where s.v=x.v and r#>>'{page,name}' like 'Page%'),x.want,x.v||': each once') from (values('my_invites','120 120'),('waiting','120 120'),('past','120 120'),('my_claims','240 240')) x(v,want);
select is((select bool_and(a<=b) from (select r->>'at' a,lead(r->>'at') over(order by s.n,o) b from s_claims s,jsonb_array_elements(s.j->'rows') with ordinality x(r,o) where s.v='waiting') z),true,'those that wait: the oldest first');

-- What a name can be, and its key.
select is(member_internal.producer_key(raw::jsonb#>>'{}')||' '||member_internal.producer_name_ok(raw::jsonb#>>'{}'),(key::jsonb#>>'{}')||' '||taken::boolean,'name '||raw) from (values
-- names
 ('"Château d’Yquem"','"chateau dyquem"','true'),
 ('"CHATEAU D\u0027YQUEM"','"chateau dyquem"','true'),
 ('"Cha\u0302teau   d‘Yquem"','"chateau dyquem"','true'),
 ('"Cht. L\u0027Œuf & Fils"','"cht loeuf fils"','true'),
 ('"Weingut Groß"','"weingut gross"','true'),
 ('"Ærø Łódź"','"aero lodz"','true'),
 ('"İzmir"','"izmir"','true'),
 ('"Κτήμα Βιβλίας"','"κτημα βιβλιασ"','true'),
 ('"シャトー・メルシャン"','"シャトー メルシャン"','true'),
 ('"بيت العنب"','"بيت العنب"','true'),
 ('"ⅣⅤ 2nd"','"ivv 2nd"','false'),
 ('"Vin\u200bo"','"vino"','false'),
 ('"…"','""','false'),
 ('"Kavaklıdere"','"kavaklidere"','true'),
 ('"KAVAKLIDERE"','"kavaklidere"','true'),
 ('"Đurđević"','"durdevic"','true'),
 ('"Domaine de l\u02bcÉtang"','"domaine de letang"','true'),
 ('"Estate\ufe0f"','"estate"','true'),
 ('"Es\u3164tate"','"estate"','true'),
 ('"Es\u00adtate"','"estate"','false'),
 ('"Ch\u02bbteau d\u02b9Yquem"','"chteau dyquem"','true'),
 ('"グレイス"','"ク\u3099レイス"','true'),
 ('"バロン"','"ハ\u3099ロン"','true'),
 ('"パロン"','"ハ\u309aロン"','true'),
 ('"काठी"','"काठी"','true'),
 ('"कोठी"','"कोठी"','true'),
 ('"ไร่องุ่น"','"ไร่องุ่น"','true'),
 ('"יַיִן"','"יַיִן"','true'),
 ('"\ud833\udcd6\ud833\udcd7 \ud833\udcf1"','"ab 1"','false'),
 ('"می\u200cخانه"','"میخانه"','true'),
 ('"Dr. H. Thanisch (Erben)"','"dr h thanisch erben"','true'),
 ('"Terroir al Límit"','"terroir al limit"','true'),
 ('"Terroir"','"terroir"','false'),
 ('"TERROIR"','"terroir"','false'),
 ('"Terroir Support"','"terroir support"','false'),
 ('"Terroir. Admin"','"terroir admin"','false'),
 ('"Terroir\u02bc"','"terroir"','false'),
 ('"Terroır Support"','"terroir support"','false'),
 ('"Estate 🍷"','"estate"','false'),
 ('"Estate ✓"','"estate"','false'),
 ('"Estate\u202e"','"estate"','false'),
 ('"Est\nate"','"est ate"','false'),
 ('"<b>Estate</b>"','"b estate b"','false'),
 ('"Este\u0301\u0301\u0301\u0301\u0301te"','"estete"','false')
-- end of names
) v(raw,key,taken);
select is(member_internal.producer_name_ok(n),want,w) from (values(repeat('x',200),true,'two hundred letters'),(repeat('x',201),false,'one more'),(repeat('𠀀',100),true,'a hundred that count for two'),(repeat('𠀀',101),false,'one more of those'),(' x',false,'untrimmed'),('',false,'nothing')) v(n,want,w);

-- Who opens a page, its team and its form, in each state. As the server asks: for a visitor and whoever has not joined, public_producers.
delete from public.producer_invites;
delete from public.producer_claims where member_id=pg_temp.member(12);
delete from public.member_blocks;
select pg_temp.as_user(3);select public.set_member_contact(pg_temp.key(64),'block',pg_temp.member(1));
update pg_temp.s_member set id=pg_temp.join_as(2,65,'max2_0220') where i=2;
insert into s_page values('unknown',pg_temp.key(998)),('unclaimed',pg_temp.p('swiss'));
insert into s_page select s,(pg_temp.act(12,pg_temp.adds('State '||s))->>'pageId')::uuid from unnest(array['shown','hidden']) s;
select pg_temp.act(1,pg_temp.c('claim',s,'{"statement":"x"}')) from unnest(array['shown','hidden']) s;
select pg_temp.act(6,pg_temp.decide(pg_temp.claim_of(1,s),true)) from unnest(array['shown','hidden']) s;
select pg_temp.act(1,pg_temp.c('invite',s,pg_temp.them(i,r))) from unnest(array['shown','hidden']) s,(values(2,'writer'),(9,'manager'),(12,'manager'),(10,'writer')) v(i,r);
select pg_temp.act(i,pg_temp.c('answer_invite',s,'{"accept":true}')) from unnest(array['shown','hidden']) s,unnest(array[2,9,12,10]) i;
select pg_temp.act(1,pg_temp.c('remove_member',s,pg_temp.them(10))) from unnest(array['shown','hidden']) s;
select pg_temp.moderate('member_profile',pg_temp.member(9),1,'suspend');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(12),'age-0','US','local-synthetic');
select pg_temp.moderate('producer_page',pg_temp.p('hidden'),1,'hide');
create function pg_temp.reader(p text) returns integer language sql immutable as $$ select case p when 'manager' then 1 when 'writer' then 2 when 'blocked' then 3 when 'suspended_manager' then 9 when 'old_age_manager' then 12 when 'removed' then 10 when 'moderator' then 6 when 'withdrawn' then 8 when 'not_joined' then 7 end $$;
create function pg_temp.opens(p_reader text,p_state text) returns text language plpgsql as $$
declare j jsonb;
begin
 j:=case when p_reader in ('visitor','not_joined') then pg_temp.visit(pg_temp.q('page',p_state)) else pg_temp.view(pg_temp.reader(p_reader),pg_temp.q('page',p_state)) end;
 return coalesce('opens as '||(j#>>'{me,role}'),'opens');
exception when others then return sqlerrm;end $$;
create function pg_temp.teams(p_reader text,p_state text) returns text language plpgsql as $$
begin return pg_temp.view(pg_temp.reader(p_reader),pg_temp.q('team',p_state))->>'role';exception when others then return sqlerrm;end $$;
create function pg_temp.saves(p_reader text,p_state text) returns text language plpgsql as $$
begin return pg_temp.act(pg_temp.reader(p_reader),pg_temp.save(p_state,1,case p_state when 'shown' then 'State shown' when 'hidden' then 'State hidden' else 'Chateau d''Essai' end,'New'))->>'outcome';exception when others then return sqlerrm;end $$;
select is(pg_temp.after('select 1',format('select pg_temp.opens(%L,%L)||'' / ''||pg_temp.teams(%L,%L)||'' / ''||pg_temp.saves(%L,%L)',reader,state,reader,state,reader,state)),opens||' / '||team||' / '||saves,reader||', '||state) from (values
-- matrix
 ('manager','shown','opens as manager','manager','done'),
 ('manager','hidden','opens as manager','manager','done'),
 ('manager','unclaimed','opens','PRODUCER_NOT_ON_TEAM','PRODUCER_NOT_ON_TEAM'),
 ('manager','unknown','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND'),
 ('writer','shown','opens as writer','writer','PRODUCER_MANAGERS_ONLY'),
 ('writer','hidden','opens as writer','writer','PRODUCER_MANAGERS_ONLY'),
 ('writer','unclaimed','opens','PRODUCER_NOT_ON_TEAM','PRODUCER_NOT_ON_TEAM'),
 ('writer','unknown','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND'),
 ('suspended_manager','shown','opens as manager','SAFETY_SUSPENDED','SAFETY_SUSPENDED'),
 ('suspended_manager','hidden','PRODUCER_NOT_FOUND','SAFETY_SUSPENDED','SAFETY_SUSPENDED'),
 ('suspended_manager','unclaimed','opens','SAFETY_SUSPENDED','SAFETY_SUSPENDED'),
 ('suspended_manager','unknown','PRODUCER_NOT_FOUND','SAFETY_SUSPENDED','SAFETY_SUSPENDED'),
 ('old_age_manager','shown','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age_manager','hidden','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age_manager','unclaimed','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('old_age_manager','unknown','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED','PEOPLE_AGE_NEEDED'),
 ('removed','shown','opens','PRODUCER_NOT_ON_TEAM','PRODUCER_NOT_ON_TEAM'),
 ('removed','hidden','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND'),
 ('removed','unclaimed','opens','PRODUCER_NOT_ON_TEAM','PRODUCER_NOT_ON_TEAM'),
 ('removed','unknown','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND'),
 ('blocked','shown','opens','PRODUCER_NOT_ON_TEAM','PRODUCER_NOT_ON_TEAM'),
 ('blocked','hidden','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND'),
 ('blocked','unclaimed','opens','PRODUCER_NOT_ON_TEAM','PRODUCER_NOT_ON_TEAM'),
 ('blocked','unknown','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND'),
 ('moderator','shown','opens','PRODUCER_NOT_ON_TEAM','PRODUCER_NOT_ON_TEAM'),
 ('moderator','hidden','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND'),
 ('moderator','unclaimed','opens','PRODUCER_NOT_ON_TEAM','PRODUCER_NOT_ON_TEAM'),
 ('moderator','unknown','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND'),
 ('withdrawn','shown','opens','PRODUCER_NOT_ON_TEAM','PEOPLE_CONSENT_NEEDED'),
 ('withdrawn','hidden','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PEOPLE_CONSENT_NEEDED'),
 ('withdrawn','unclaimed','opens','PRODUCER_NOT_ON_TEAM','PEOPLE_CONSENT_NEEDED'),
 ('withdrawn','unknown','PRODUCER_NOT_FOUND','PRODUCER_NOT_FOUND','PEOPLE_CONSENT_NEEDED'),
 ('not_joined','shown','opens','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','hidden','PRODUCER_NOT_FOUND','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','unclaimed','opens','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('not_joined','unknown','PRODUCER_NOT_FOUND','PEOPLE_NOT_JOINED','PEOPLE_NOT_JOINED'),
 ('visitor','shown','opens','SETUP_AUTH_REQUIRED','SETUP_AUTH_REQUIRED'),
 ('visitor','hidden','PRODUCER_NOT_FOUND','SETUP_AUTH_REQUIRED','SETUP_AUTH_REQUIRED'),
 ('visitor','unclaimed','opens','SETUP_AUTH_REQUIRED','SETUP_AUTH_REQUIRED'),
 ('visitor','unknown','PRODUCER_NOT_FOUND','SETUP_AUTH_REQUIRED','SETUP_AUTH_REQUIRED')
-- end of matrix
) m(reader,state,opens,team,saves);

-- Every kind of answer that is kept. The down file names each of them: a second run of it would find another's key.
select pg_temp.act(1,pg_temp.c('invite','shown',pg_temp.them(6,'writer')));
select pg_temp.act(1,pg_temp.c('withdraw_invite','shown',pg_temp.them(6)));
select pg_temp.act(1,pg_temp.c('set_role','shown',pg_temp.them(2,'manager')));
select pg_temp.act(2,pg_temp.c('leave','shown','{"endTeam":false}'));
select is((select string_agg(distinct r.kind,' ' order by r.kind) from member_internal.requests r where r.kind like 'producer%'),
 'producer_add_page producer_answer_invite producer_claim producer_decide_claim producer_end_team producer_invite producer_leave producer_remove_member producer_save_page producer_set_role producer_withdraw_claim producer_withdraw_invite','twelve kinds of answer are kept');
select is((select count(*)::integer from member_internal.requests r where r.kind like 'producer%' and to_jsonb(r)::text ~ 'Better|make the wine|Judged'),0,'and none holds what somebody wrote');

-- The down file. First nothing is there, then each reason alone.
set local session_replication_role=replica;
delete from public.moderation_actions where kind='producer_page';
delete from public.content_reports where kind='producer_page';
delete from public.producer_saves;delete from public.producer_history;delete from public.producer_invites;delete from public.producer_places;
delete from public.producer_decisions;delete from public.producer_claims;delete from public.producer_pages;
select lives_ok($down$do $$begin
 if exists(select 1 from public.producer_pages) or exists(select 1 from public.content_reports where kind='producer_page') or exists(select 1 from public.moderation_actions where kind='producer_page') then
  raise exception using errcode='55000',message='PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with nothing left it may go');
insert into public.producer_pages(name,country,added_by) values('Down page','FR',pg_temp.member(1));
select throws_ok($down$do $$begin
 if exists(select 1 from public.producer_pages) or exists(select 1 from public.content_reports where kind='producer_page') or exists(select 1 from public.moderation_actions where kind='producer_page') then
  raise exception using errcode='55000',message='PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS','only one page');
delete from public.producer_pages;
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('producer_page',pg_temp.key(998),1,pg_temp.actor(2),pg_temp.actor(1),pg_temp.member(1),true,'spam','x','[]','{}',repeat('0',64));
select throws_ok($down$do $$begin
 if exists(select 1 from public.producer_pages) or exists(select 1 from public.content_reports where kind='producer_page') or exists(select 1 from public.moderation_actions where kind='producer_page') then
  raise exception using errcode='55000',message='PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS','only a report of one');
delete from public.content_reports where kind='producer_page';
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values('producer_page',pg_temp.key(998),1,'hide','spam','x',1,pg_temp.actor(6),pg_temp.member(6));
select throws_ok($down$do $$begin
 if exists(select 1 from public.producer_pages) or exists(select 1 from public.content_reports where kind='producer_page') or exists(select 1 from public.moderation_actions where kind='producer_page') then
  raise exception using errcode='55000',message='PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS','only a decision about one');
set local session_replication_role=origin;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('producer_add_page','producer_claim','producer_withdraw_claim','producer_save_page','producer_invite','producer_withdraw_invite','producer_answer_invite','producer_set_role','producer_remove_member','producer_leave','producer_decide_claim','producer_end_team')),12,'an answer of each kind is there');
delete from member_internal.requests where kind in ('producer_add_page','producer_claim','producer_withdraw_claim','producer_save_page','producer_invite','producer_withdraw_invite','producer_answer_invite','producer_set_role','producer_remove_member','producer_leave','producer_decide_claim','producer_end_team');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('producer_add_page','producer_claim','producer_withdraw_claim','producer_save_page','producer_invite','producer_withdraw_invite','producer_answer_invite','producer_set_role','producer_remove_member','producer_leave','producer_decide_claim','producer_end_team')),0,'and none after the down file');

select * from finish();
