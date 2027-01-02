-- 0246: chats between a person and the team of a producer's page. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in
-- BEGIN ... ROLLBACK. The rows between "matrix" and "end of matrix" are read by src/test/contracts/pilot-page-chat-matrix.test.ts too, which holds them against
-- personsPageChat, teamsPageChat and closedRefusal of Inbox's port: so the database and the rules can't drift apart unnoticed.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.listing_offers,public.listing_enquiries,public.page_chats,public.closed_apart,public.messages,public.conversation_members,public.room_marks,public.club_rooms,public.conversations;
delete from public.moderator_grants;

-- 1 mia manages the page estate, 2 wes and 3 tom write for it, 4 ana and 5 ben write to it, 6 sue writes for it and is suspended, 7 eve manages another page,
-- 8 ned moderates, 9 pat moderates and is on no page, 10 kim is a member, 11 lou wrote for estate and left, 12 max moderates and once claimed it.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2461000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.photo(i integer) returns uuid language sql immutable as $$ select ('f2463000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('f2462000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(),handle,initcap(split_part(handle,'_',1)),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
-- "ok" or the refusal. `tried` keeps nothing of it.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.tried(q text) returns text language plpgsql as $$ begin execute q;raise exception using errcode='P0001',message='ok';exception when others then return case when sqlerrm='ok' then 'ok' else sqlstate||' '||sqlerrm end;end $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.moderate(p_kind text,p_item uuid,p_action text,p_number integer default 1) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  values(p_kind,p_item,p_number,p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor(8),pg_temp.member(8),
   case when p_kind='member_profile' then (select p.actor_id from public.member_profiles p where p.member_id=p_item) end) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,12) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select pg_temp.account(i),'authenticated','authenticated','suite-0246-'||i||'@example.test',now(),now(),now() from generate_series(1,12) i;
insert into s_member select i,pg_temp.join_as(i::integer,h||'_0246'),null from unnest(array['mia','wes','tom','ana','ben','sue','eve','ned','pat','kim','lou','max']) with ordinality v(h,i);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.moderator_grants(actor_id) select pg_temp.actor(i) from unnest(array[8,9,12]) i;
update public.surface_switches set is_on=true where kind in ('message','producer_page','post');
update public.write_allowances set hourly=10000 where action in ('message','message_request','report');
select pg_temp.moderate('member_profile',pg_temp.member(6),'suspend');
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.photo(i),pg_temp.actor(o),pg_temp.photo(i),repeat('a',64),10,'took_it','media-rights-1',now(),repeat('b',64),10,800,600 from (values(1,2),(2,2),(3,2),(4,4),(5,4),(6,1)) v(i,o);

-- estate has the team, rival is somebody else's, nobody runs alone. A claim has the id of its page with another first digit.
create function pg_temp.page(n text) returns uuid language sql immutable strict as $$ select ('e2460000-0000-4000-8000-'||lpad(case n when 'estate' then '1' when 'rival' then '2' when 'alone' then '3' else '9' end,12,'0'))::uuid $$;
create function pg_temp.team(n text) returns uuid language sql immutable strict as $$ select ('c'||substr(pg_temp.page(n)::text,2))::uuid $$;
insert into public.producer_pages(page_id,name,country,added_by) select pg_temp.page(n),initcap(n)||' 0246','FR',pg_temp.member(10) from unnest(array['estate','rival','alone']) n;
insert into public.producer_saves(page_id,part,value,saved_by) select page_id,'name',name,added_by from public.producer_pages where name like '% 0246';
insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(pg_temp.team('estate'),pg_temp.page('estate'),pg_temp.member(1),'x','accepted'),(pg_temp.team('rival'),pg_temp.page('rival'),pg_temp.member(7),'x','accepted'),
 (gen_random_uuid(),pg_temp.page('estate'),pg_temp.member(12),'x','declined');
create function pg_temp.places(p_team uuid) returns void language sql as $$
 insert into public.producer_places(team_id,member_id,role) select p_team,pg_temp.member(i),r from (values(1,'manager'),(2,'writer'),(3,'writer'),(6,'writer')) v(i,r) $$;
select pg_temp.places(pg_temp.team('estate'));
insert into public.producer_places(team_id,member_id,role,until) values(pg_temp.team('estate'),pg_temp.member(11),'writer','infinity'),(pg_temp.team('rival'),pg_temp.member(7),'manager',null);
create function pg_temp.over(p_state text) returns void language sql as $$ select member_internal.end_page_team(pg_temp.team('estate'),p_state) $$;
-- The same people, with the same roles, in a team that was accepted later.
create function pg_temp.later() returns void language sql as $$ select pg_temp.over('ended');
 insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values('c2460000-0000-4000-8000-000000000011',pg_temp.page('estate'),pg_temp.member(1),'x','accepted');select pg_temp.places('c2460000-0000-4000-8000-000000000011') $$;
create function pg_temp.enter(i integer) returns void language sql as $$ insert into public.producer_places(team_id,member_id,role) values(member_internal.page_team(pg_temp.page('estate')),pg_temp.member(i),'writer') $$;
create function pg_temp.off(i integer) returns void language sql as $$ select member_internal.end_page_place(pg_temp.page('estate'),pg_temp.member(i),'removed',pg_temp.member(1)) $$;

create temporary table s_id(name text primary key,id uuid);
create function pg_temp.id(n text) returns uuid language sql as $$ select coalesce((select x.id from pg_temp.s_id x where x.name=n),pg_temp.account(99)) $$;
create function pg_temp.to_page(who integer,n text default 'estate') returns jsonb language sql as $$ select jsonb_build_object('kind','page','pageId',pg_temp.page(n),'from',pg_temp.member(who)) $$;
create function pg_temp.as_page(who integer,p_chat text default 'chat') returns jsonb language sql as $$ select jsonb_build_object('kind','as_page','chatId',pg_temp.id(p_chat),'from',pg_temp.member(who)) $$;
create function pg_temp.to_chat(p_chat text default 'chat') returns jsonb language sql as $$ select jsonb_build_object('kind','chat','chatId',pg_temp.id(p_chat)) $$;
create function pg_temp.send(who integer,p_to jsonb,p_text text,p_more jsonb default '{}',k uuid default pg_temp.key()) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.send_message(k,jsonb_build_object('kind','send','to',p_to,'text',p_text,'wine',null,'photos','[]'::jsonb)||p_more);end $$;
-- The same, and the message is known by its words from then on, and its chat by a name.
create function pg_temp.wrote(who integer,p_to jsonb,p_text text,p_chat text default null,p_more jsonb default '{}') returns text language plpgsql as $$
declare j jsonb:=pg_temp.send(who,p_to,p_text,p_more);
begin insert into pg_temp.s_id select * from (values(p_text,(j->>'messageId')::uuid),(p_chat,(j->>'chatId')::uuid)) v(n,i) where n is not null;return j->>'state';end $$;
create function pg_temp.pictures(variadic p integer[]) returns jsonb language sql as $$ select jsonb_build_object('photos',jsonb_agg(jsonb_build_object('mediaId',pg_temp.photo(i),'description',null) order by o)) from unnest(p) with ordinality x(i,o) $$;
-- accept, leave, no (a leave of a request only), delete and seen.
create function pg_temp.act(who integer,p_kind text,p_id text,p_message text default null) returns text language plpgsql as $$
declare c jsonb:=jsonb_build_object('kind',p_kind)||case when p_kind='delete' then jsonb_build_object('messageId',pg_temp.id(p_id)) when p_kind='seen' then jsonb_build_object('chatId',pg_temp.id(p_id),'messageId',pg_temp.id(p_message)) else jsonb_build_object('chatId',pg_temp.id(p_id)) end;
begin perform pg_temp.as_user(who);
 return case when p_kind in ('leave','no') then public.leave_chat(pg_temp.key(),c||jsonb_build_object('kind','leave','onlyRequest',p_kind='no')) when p_kind='accept' then public.accept_chat(pg_temp.key(),c)
  when p_kind='delete' then public.delete_message(pg_temp.key(),c) else public.mark_chat_seen(pg_temp.key(),c) end->>'outcome';end $$;
create function pg_temp.contact(who integer,p_what text,p_other integer) returns void language plpgsql as $$ begin perform pg_temp.as_user(who);perform public.set_member_contact(pg_temp.key(),p_what,pg_temp.member(p_other));end $$;
create function pg_temp.consent(i integer,yes boolean) returns void language sql as $$ insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(i),'membership','membership-test-1',yes,'local-synthetic') $$;
create function pg_temp.close(i integer) returns void language sql as $$ select pg_temp.as_user(i);select public.close_membership(pg_temp.key()) $$;

-- Each message as its words, or - when it is removed, > in front of the reader's own, and to the team who wrote it. Then a name, a chat, and the lists.
create function pg_temp.name(p jsonb) returns text language sql as $$ select case p->>'state' when 'member' then split_part(p->>'handle','_',1) when 'page' then split_part(p->>'name',' ',1) else '['||(p->>'state')||']' end $$;
create function pg_temp.line(m jsonb) returns text language sql as $$ select case when (m->>'mine')::boolean then '>' else '' end||case when m->>'by' is not null then pg_temp.name(m->'by')||':' else '' end||case m->>'state' when 'shown' then coalesce(m->>'text','()') else '-' end
 ||case when jsonb_array_length(m->'photos')>0 then '+'||jsonb_array_length(m->'photos') else '' end $$;
create function pg_temp.chat(who integer,p_chat text default 'chat') returns text language plpgsql as $$
declare j jsonb;
begin perform pg_temp.as_user(who);j:=public.read_chat(pg_temp.id(p_chat),null);
 return concat_ws(' ',pg_temp.name(j->'chat'->'other'),j->'chat'->>'state',j->'chat'->>'unread','as '||split_part(j->'chat'->'as'->>'name',' ',1))||' / '||(select coalesce(string_agg(pg_temp.line(m),' ' order by o),'none') from jsonb_array_elements(j->'messages') with ordinality x(m,o))
  ||coalesce(' / seen '||(select x.name from pg_temp.s_id x where x.id=(j->>'seenByOther')::uuid),'');
exception when insufficient_privilege then return sqlerrm;end $$;
create function pg_temp.rows(p jsonb) returns text language sql as $$ select coalesce(string_agg(concat_ws(' ',pg_temp.name(r->'other'),r->>'state',r->>'unread',pg_temp.line(r->'last')),', ' order by o),'none') from jsonb_array_elements(p->'rows') with ordinality x(r,o) $$;
create function pg_temp.chats(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return pg_temp.rows(public.read_my_chats(null));end $$;
create function pg_temp.of_page(who integer,n text default 'estate') returns text language plpgsql as $$ begin perform pg_temp.as_user(who);return pg_temp.rows(public.read_page_chats(pg_temp.page(n),null));exception when insufficient_privilege then return sqlerrm;end $$;
-- The chats with something unread, and the same for each page that the reader writes for.
create function pg_temp.counts(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (select concat_ws(' ',j->>'chats',(select string_agg(split_part(p->>'name',' ',1)||case when (p->>'hidden')::boolean then ' hidden ' else ' ' end||(p->>'chats'),' ' order by o) from jsonb_array_elements(j->'pages') with ordinality x(p,o))) from public.read_inbox_counts() j);end $$;
create function pg_temp.received(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (select coalesce(string_agg((select x.name from pg_temp.s_id x where x.id=(r->>'messageId')::uuid)||' '||case when r ? 'page' then 'of '||pg_temp.name(r->'page')||case when r->>'memberId' is not null then ' and somebody' else '' end else coalesce((select split_part(p.handle,'_',1) from public.member_profiles p where p.member_id=(r->>'memberId')::uuid),'nobody') end,', ' order by o),'none')
  from jsonb_array_elements(public.read_received_messages(null)->'rows') with ordinality y(r,o));end $$;
create function pg_temp.way(who integer,n text) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (select concat_ws(' ',j->>'message',case when j->>'chatId' is null then 'none' else (select min(x.name) from pg_temp.s_id x where x.id=(j->>'chatId')::uuid) end,pg_temp.name(j->'other'),j->>'from'=pg_temp.member(who)::text) from public.read_chat_with_page(pg_temp.page(n)) j);end $$;
create function pg_temp.report(who integer,p_message text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(),'message',pg_temp.id(p_message),'spam',null)->>'outcome';exception when others then return sqlerrm;end $$;
create function pg_temp.opens(who integer,p_message text) returns text language sql as $$ select member_internal.can_see(pg_temp.actor(who),'message',pg_temp.id(p_message))::text||' '||member_internal.could_open(pg_temp.actor(who),'message',pg_temp.id(p_message))::text $$;

-- Who may do what. Everything else is closed.
select is((select string_agg(c.relname||' '||c.relrowsecurity,', ' order by c.relname) from pg_class c where c.oid in ('public.page_chats'::regclass,'public.closed_apart'::regclass)),'closed_apart true, page_chats true','row security is on');
select is((select string_agg(r||' '||p||' '||t,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['select','insert','update','delete','truncate']) p,unnest(array['public.page_chats','public.closed_apart']) t where has_table_privilege(r,t,p)),null,'and nobody reads or writes the tables');
select is((select string_agg(p.proname||' '||r,', ' order by p.proname,r) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,p.oid,'execute')
  and p.proname in ('keep_apart','apart','withdrawn_since','written_as_page','own_page','page_chat_for','page_unread','page_message','page_chat_view','chat_with_page','send_with_page','read_page_chat','page_message_opens','read_chat_with_page','read_page_chats')),
 'read_chat_with_page authenticated, read_page_chats authenticated','the two new reads are for somebody who is signed in, and the rest for nobody');
select is((select count(*)::integer from pg_proc p where p.prosecdef and p.proconfig=array['search_path=""'] and p.proname in ('keep_apart','apart','withdrawn_since','written_as_page','own_page','page_chat_for','page_unread','page_message','page_chat_view','chat_with_page',
  'send_with_page','read_page_chat','page_message_opens','read_chat_with_page','read_page_chats','send_message','mark_chat_seen','leave_chat','read_chat','chat_list','read_received_messages','message_opens','read_inbox_counts','lock_case','is_unsigned','written_as','is_party','attach_media')),28,'each runs as its owner, with an empty path');

-- The first message, and who finds it.
select is(pg_temp.way(4,'estate'),'as_request none Estate t','before the first message there is no chat to open');
select is(pg_temp.wrote(4,pg_temp.to_page(4),'Hello','chat'),'waiting','a first message waits for an answer');
select is((select concat_ws(' ',k.kind,c.page_id=pg_temp.page('estate'),c.team_id=pg_temp.team('estate'),c.member_id=pg_temp.member(4),c.answered,c.left_at,c.seen_at,c.team_seen_at,k.at=t.written_at) from public.page_chats c join public.conversations k on k.chat_id=c.chat_id join public.messages t on t.chat_id=c.chat_id),'page t t t f t','the chat holds the page, its team and the person');
select is((select count(*)::integer from public.conversation_members),0,'and nobody has a side of a chat of two');
select is(pg_temp.chat(4),'Estate waiting 0 / >Hello','the person reads it');
select is(pg_temp.chat(i),'ana waiting 1 as Estate / Hello',w||' of the page too') from (values(1,'the manager'),(2,'a writer'),(3,'another writer')) v(i,w);
select is(pg_temp.chat(i),'INBOX_NOT_FOUND',w) from (values(5,'somebody else doesn''t'),(7,'nor does the manager of another page'),(8,'nor a moderator'),(11,'nor somebody who left the team')) v(i,w);
select is(pg_temp.of_page(1),'ana waiting 1 Hello','it is in the list of the page');
select is(pg_temp.chats(4),'Estate waiting 0 >Hello','and among the person''s chats');
select is(pg_temp.chats(2),'none','but not among those of the team');
select is(pg_temp.counts(2)||' | '||pg_temp.counts(4)||' | '||pg_temp.counts(5),'0 Estate 1 | 0 | 0','the team counts it under its page');
select is(pg_temp.way(4,'estate'),'as_request chat Estate t','the next message goes on in it');
select is(pg_temp.wrote(4,pg_temp.to_page(4),'Anybody?')||' '||pg_temp.wrote(4,pg_temp.to_chat(),'Please')||' '||(select count(*) from public.page_chats),'waiting waiting 1','and the person may write more than one, to the page or in the chat');
select is((select string_agg(u.action||' '||u.n,', ' order by u.action) from (select x.action,count(*) n from member_internal.allowance_uses x where x.actor_id=pg_temp.actor(4) group by 1) u where u.action like 'message%'),'message_request 3','each counts as a request until somebody answers');
select is(pg_temp.tried('select pg_temp.send(4,pg_temp.to_page(4),''x'',pg_temp.pictures(4))'),'PT409 INBOX_PHOTOS_LATER','and can have no photo');

-- An answer.
select is(pg_temp.tried('select pg_temp.act('||i||',''accept'',''chat'')'),'42501 INBOX_NOT_FOUND','there is no yes to give, for '||w) from (values(1,'the team'),(4,'the person')) v(i,w);
select is(pg_temp.tried('select pg_temp.send(2,pg_temp.to_chat(),''x'')'),'42501 INBOX_NOT_FOUND','nobody speaks for the page without meaning to');
select is(pg_temp.tried('select pg_temp.send('||i||',pg_temp.as_page('||i||'),''x'')'),'42501 INBOX_NOT_FOUND',w) from (values(4,'the person doesn''t answer as the page'),(7,'nor does the team of another'),(11,'nor somebody who left')) v(i,w);
select is(pg_temp.wrote(2,pg_temp.as_page(2),'Welcome',null,pg_temp.pictures(1)),'open','an answer opens the chat, and can have a photo at once');
select is(pg_temp.chat(4),'Estate open 1 / >Hello >Anybody? >Please Welcome+1','the person reads it');
select pg_temp.as_user(4);
select is((select j::text ~ any(array['wes','_0246"[^}]*memberId',pg_temp.member(2)::text,pg_temp.actor(2)::text,'"by"','"as"']) from public.read_chat(pg_temp.id('chat'),null) j),false,'and nothing in it says who of the team wrote it');
select is((select j::text ~ any(array['wes',pg_temp.member(2)::text,pg_temp.actor(2)::text,'"by"','"as"']) from public.read_my_chats(null) j),false,'nor in the list');
select is(pg_temp.chat(1),'ana open 3 as Estate / Hello Anybody? Please wes:Welcome+1','the team reads who it was');
select is(pg_temp.chat(2),'ana open 3 as Estate / Hello Anybody? Please >wes:Welcome+1','and the writer that it was them');
select is(pg_temp.wrote(3,pg_temp.as_page(3),'And me')||' '||pg_temp.wrote(4,pg_temp.to_chat(),'Thanks',null,pg_temp.pictures(4)),'open open','a colleague can go on, and now the person can send a photo');
select is((select string_agg(u.action||' '||u.n,', ' order by u.action) from (select x.action,count(*) n from member_internal.allowance_uses x where x.actor_id in (pg_temp.actor(2),pg_temp.actor(3),pg_temp.actor(4)) group by 1) u where u.action like 'message%'),'message 3, message_request 3','an answer counts as a message, and what the person writes after it too');
select is((select array_agg(h.act) from public.producer_history h where h.team_id=pg_temp.team('estate')),null,'the history of the team says nothing of a chat');
select is((select count(*)=count(distinct t.written_at) and max(t.written_at)=max(k.at) from public.messages t join public.conversations k on k.chat_id=t.chat_id),true,'the chat has the time of its newest message, and no two have the same');

-- Marks. What one of the team has seen, the team has seen.
select is(pg_temp.act(1,'seen','chat','Please')||' '||pg_temp.act(3,'seen','chat','Hello')||' '||pg_temp.chat(2),'done unchanged ana open 1 as Estate / Hello Anybody? Please >wes:Welcome+1 tom:And me Thanks+1','the team''s mark is one for all, and only goes on');
select is(pg_temp.chat(4),'Estate open 2 / >Hello >Anybody? >Please Welcome+1 And me >Thanks+1','the person never learns of it');
select is(pg_temp.act(4,'seen','chat','Welcome')||' '||pg_temp.chat(1),'done ana open 1 as Estate / Hello Anybody? Please wes:Welcome+1 tom:And me Thanks+1 / seen Welcome','but the team sees what the person has seen of its answers');
select is(pg_temp.act(4,'seen','chat','Thanks')||' '||split_part(pg_temp.chat(3),' / ',3),'done seen And me','the newest of them, whatever the mark is on');
select is(pg_temp.tried('select pg_temp.act('||i||',''seen'',''chat'','''||m||''')'),'42501 INBOX_NOT_FOUND',w) from (values(5,'Hello','a mark is for those who find the chat'),(4,'x','and on a message of it')) v(i,m,w);
select is(pg_temp.counts(1)||' | '||pg_temp.act(1,'seen','chat','Thanks')||' | '||pg_temp.counts(2)||' | '||pg_temp.counts(4),'0 Estate 1 | done | 0 Estate 0 | 0','with everything seen nothing counts');
select is(pg_temp.after('select pg_temp.send(1,pg_temp.as_page(1),''One more'')','select pg_temp.counts(4)||'' | ''||pg_temp.counts(2)'),'1 | 0 Estate 0','an answer counts for the person, and not for the team');

-- What a message meets before it goes out, in this order.
select is(pg_temp.tried(q),want,w) from (values
 ('select pg_temp.send(4,pg_temp.to_page(4)||''{"x":1}'',''x'')','22023 INBOX_REQUEST_INVALID','a target has its own fields and no other'),
 ('select pg_temp.send(4,pg_temp.to_page(4)-''from'',''x'')','22023 INBOX_REQUEST_INVALID','and all of them'),
 ('select pg_temp.send(2,pg_temp.as_page(2)||''{"x":1}'',''x'')','22023 INBOX_REQUEST_INVALID','as the page no other'),
 ('select pg_temp.send(2,pg_temp.as_page(2)-''from'',''x'')','22023 INBOX_REQUEST_INVALID','nor fewer'),
 ('select pg_temp.send(4,pg_temp.to_page(4)||''{"pageId":"x"}'',''x'')','22023 INBOX_REQUEST_INVALID','with an id'),
 ('select pg_temp.send(4,pg_temp.to_page(5),''x'')','PT409 INBOX_PROFILE_CHANGED','an old tab writes to no page under another profile'),
 ('select pg_temp.send(2,pg_temp.as_page(3),''x'')','PT409 INBOX_PROFILE_CHANGED','nor as one'),
 ('select pg_temp.send(6,pg_temp.as_page(6),''x'')','42501 SAFETY_SUSPENDED','somebody who is suspended answers nobody'),
 ('update public.surface_switches set is_on=false where kind=''message'';select pg_temp.send(4,pg_temp.to_page(4,''x''),''x'')','42501 SAFETY_NOT_OPEN','messages have to be on'),
 ('update public.surface_switches set is_on=false where kind=''producer_page'';select pg_temp.send(4,pg_temp.to_page(4,''x''),''x'')','42501 SAFETY_NOT_OPEN','and pages'),
 ('update public.surface_switches set is_on=false where kind=''producer_page'';select pg_temp.send(4,pg_temp.to_chat(),''x'')','42501 SAFETY_NOT_OPEN','in a chat with one too'),
 ('update public.surface_switches set is_on=false where kind=''producer_page'';select pg_temp.send(2,pg_temp.as_page(2),''x'')','42501 SAFETY_NOT_OPEN','and for its team'),
 ('select pg_temp.send(4,pg_temp.to_page(4,''x''),''x'')','42501 PRODUCER_NOT_FOUND','a page that isn''t there'),
 ('select pg_temp.moderate(''producer_page'',pg_temp.page(''alone''),''hide'');select pg_temp.send(4,pg_temp.to_page(4,''alone''),''x'')','42501 PRODUCER_NOT_FOUND','or is hidden'),
 ('select pg_temp.send(4,pg_temp.to_page(4,''alone''),''x'')','PT409 PRODUCER_NO_TEAM','one that nobody runs'),
 ('select pg_temp.send(2,pg_temp.to_page(2),''x'')','22023 INBOX_SELF','one''s own'),
 ('update public.write_allowances set hourly=1 where action=''message_request'';select pg_temp.send(5,pg_temp.to_page(5),''x'');select pg_temp.send(5,pg_temp.to_page(5),''x'',pg_temp.pictures(4))','54000 SAFETY_SLOW_DOWN','too many'),
 ('update public.write_allowances set hourly=1 where action=''message'';select pg_temp.send(2,pg_temp.as_page(2),''x'',pg_temp.pictures(4))','54000 SAFETY_SLOW_DOWN','also as the page'),
 ('select pg_temp.send(5,pg_temp.to_page(5),''x'',pg_temp.pictures(4)||jsonb_build_object(''wine'',jsonb_build_object(''wineId'',pg_temp.account(99),''editionId'',null)))','PT409 INBOX_PHOTOS_LATER','a photo before an answer'),
 ('select pg_temp.send(5,pg_temp.to_page(5),''x'',jsonb_build_object(''wine'',jsonb_build_object(''wineId'',pg_temp.account(99),''editionId'',null)))','42501 INBOX_WINE_NOT_FOUND','a wine that isn''t there'),
 ('select pg_temp.send(2,pg_temp.as_page(2),''x'',pg_temp.pictures(4))','42501 MEDIA_NOT_FOUND','somebody else''s photo')) v(q,want,w);
select is(pg_temp.tried(format('select pg_temp.as_user(%s);select public.read_chat_with_page(%L)',i,pg_temp.page(n))),want,w) from (values(4,'x','42501 PRODUCER_NOT_FOUND','the way to a page refuses as the message would'),(4,'alone','PT409 PRODUCER_NO_TEAM','with no team'),(1,'estate','22023 INBOX_SELF','and for the team')) v(i,n,want,w);
select is(pg_temp.tried('select pg_temp.as_user(4);select public.read_chat_with_page(null)')||' | '||pg_temp.tried('select pg_temp.as_user(1);select public.read_page_chats(null,null)')||' | '||pg_temp.tried('select pg_temp.as_user(1);select public.read_page_chats(pg_temp.page(''estate''),''x'')'),'22023 INBOX_REQUEST_INVALID | 22023 INBOX_REQUEST_INVALID | 22023 INBOX_REQUEST_INVALID','a read has its page and a place that is one');
select is(pg_temp.of_page(4)||' '||pg_temp.of_page(4,'x')||' '||pg_temp.after('select pg_temp.moderate(''producer_page'',pg_temp.page(''estate''),''hide'')','select pg_temp.of_page(4)')||' '||pg_temp.of_page(11),'PRODUCER_NOT_ON_TEAM PRODUCER_NOT_FOUND PRODUCER_NOT_FOUND PRODUCER_NOT_ON_TEAM','the list of a page is for its team alone');
-- The same key again.
select is((select a=b-'replayed' and (b->>'replayed')::boolean and count(*)=1 from (select pg_temp.send(5,pg_temp.to_page(5),'Once','{}',pg_temp.account(50))-'replayed' a) x cross join lateral (select pg_temp.send(5,pg_temp.to_page(5),'Once','{}',pg_temp.account(50)) b) y group by a,b),true,'a second try gets the first answer');
select is(pg_temp.tried('select pg_temp.send(5,pg_temp.to_page(5),''Twice'',''{}'',pg_temp.account(50))'),'23505 INBOX_KEY_CONFLICT','and another message under its key is refused')||E'\n'||is((select count(*)::integer from public.messages t where t.writer_id=pg_temp.member(5)),1,'one message came of it');

-- What a chat is to both, one thing and then two at a time: ana wrote 'First' to the page in it, and wes reads for the team. Each word is something that happened. The
-- answers: what the chat is, and what a message in it gets, and which of 'First' and the answer 'Second' is among what was received. A line says nothing for somebody who can't ask any more, and no message of somebody who withdrew consent goes anywhere.
create function pg_temp.happens(word text) returns void language plpgsql as $$ begin
 case word when 'answered' then perform pg_temp.wrote(1,pg_temp.as_page(1,'pair'),'Second');
  when 'later' then perform pg_temp.later();
  when 'hidden' then perform pg_temp.moderate('producer_page',pg_temp.page('estate'),'hide');
  when 'left' then perform pg_temp.act(4,'leave','pair');
  when 'withdrawn' then perform pg_temp.consent(4,false);
  when 'off' then update public.actors set disabled_at=now() where id=pg_temp.actor(4);
  when 'closed' then perform pg_temp.close(4);
  when 'joined' then perform pg_temp.enter(4);
  when 'deleted' then perform pg_temp.act(4,'delete','First');
  when 'struck' then perform pg_temp.moderate('message',pg_temp.id('First'),'hide');
  when 'blocked' then perform pg_temp.contact(2,'block',4);
  when 'blocks' then perform pg_temp.contact(4,'block',2);
  when 'colleague' then perform pg_temp.contact(3,'block',4);
  when 'removed' then perform pg_temp.off(2);
  when 'came' then update public.producer_places set since=clock_timestamp() where member_id=pg_temp.member(2);
  when 'false' then perform pg_temp.over('taken_away'); end case;end $$;
create function pg_temp.found(who integer,p_to jsonb) returns text language plpgsql as $$ declare j jsonb;said text;begin
 perform pg_temp.as_user(who);
 begin j:=public.read_chat(pg_temp.id('pair'),null);exception when insufficient_privilege then if sqlerrm not in ('INBOX_NOT_FOUND') then return '-';end if;end;
 said:=regexp_replace(pg_temp.tried(format('select pg_temp.send(%s,%L,''x'')',who,p_to)),'^\S+ ','');
 return coalesce(j->'chat'->>'state','none')||' '||case said when 'PEOPLE_CONSENT_NEEDED' then '-' else said end;end $$;
create function pg_temp.kept(who integer,n text) returns text language plpgsql as $$ begin return case when pg_temp.received(who) ~ n then n end;exception when insufficient_privilege then return null;end $$;
create function pg_temp.both(words text) returns text language plpgsql as $$ declare w text;answer text;begin
 begin
  foreach w in array string_to_array(words,' ') loop if w<>'' then perform pg_temp.happens(w);end if;end loop;
  answer:=pg_temp.found(4,pg_temp.to_chat('pair'))||' | '||pg_temp.found(2,pg_temp.as_page(2,'pair'))||' | '||coalesce(nullif(concat_ws(' ',pg_temp.kept(2,'First'),pg_temp.kept(4,'Second')),''),'none');
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;end $$;
select pg_temp.act(4,'leave','chat'),pg_temp.wrote(4,pg_temp.to_page(4),'First','pair');
select is(pg_temp.both(words),person||' | '||team||' | '||received,'a chat where this happened: '||coalesce(nullif(words,''),'nothing')) from (values
-- matrix
 ('','waiting ok','waiting ok','none'),
 ('answered','open ok','open ok','none'),
 ('later','closed PRODUCER_NO_TEAM','none INBOX_NOT_FOUND','none'),
 ('hidden','closed PRODUCER_NO_TEAM','closed PRODUCER_HIDDEN','none'),
 ('left','none INBOX_NOT_FOUND','closed INBOX_CLOSED','none'),
 ('withdrawn','waiting -','none INBOX_NOT_FOUND','First'),
 ('off','-','closed INBOX_CLOSED','none'),
 ('closed','-','closed INBOX_CLOSED','none'),
 ('joined','closed INBOX_CLOSED','closed INBOX_CLOSED','none'),
 ('deleted','waiting ok','none INBOX_NOT_FOUND','none'),
 ('struck','waiting ok','none INBOX_NOT_FOUND','none'),
 ('blocked','waiting ok','none INBOX_NOT_FOUND','First'),
 ('blocks','waiting ok','none INBOX_NOT_FOUND','First'),
 ('colleague','waiting ok','waiting ok','none'),
 ('removed','waiting ok','none INBOX_NOT_FOUND','none'),
 ('answered later','closed PRODUCER_NO_TEAM','none INBOX_NOT_FOUND','none'),
 ('answered hidden','closed PRODUCER_NO_TEAM','closed PRODUCER_HIDDEN','Second'),
 ('answered left','none INBOX_NOT_FOUND','closed INBOX_CLOSED','Second'),
 ('answered withdrawn','open -','closed INBOX_CLOSED','First'),
 ('answered off','-','closed INBOX_CLOSED','none'),
 ('answered closed','-','closed INBOX_CLOSED','none'),
 ('answered joined','closed INBOX_CLOSED','closed INBOX_CLOSED','none'),
 ('answered deleted','open ok','open ok','none'),
 ('answered struck','open ok','open ok','none'),
 ('answered blocked','open ok','none INBOX_NOT_FOUND','First'),
 ('answered blocks','open ok','none INBOX_NOT_FOUND','First'),
 ('answered removed','open ok','none INBOX_NOT_FOUND','none'),
 ('later hidden','closed PRODUCER_NO_TEAM','none INBOX_NOT_FOUND','none'),
 ('later joined','closed PRODUCER_NO_TEAM','none INBOX_NOT_FOUND','none'),
 ('hidden joined','closed PRODUCER_NO_TEAM','closed PRODUCER_HIDDEN','none'),
 ('left hidden','none INBOX_NOT_FOUND','closed PRODUCER_HIDDEN','none'),
 ('deleted left','none INBOX_NOT_FOUND','none INBOX_NOT_FOUND','none'),
 ('withdrawn hidden','closed -','none INBOX_NOT_FOUND','First'),
 ('answered withdrawn hidden','closed -','closed PRODUCER_HIDDEN','First Second'),
 ('answered closed hidden','-','closed PRODUCER_HIDDEN','none'),
 ('blocked closed','-','none INBOX_NOT_FOUND','First'),
 ('answered blocks closed','-','none INBOX_NOT_FOUND','First'),
 ('answered false','closed PRODUCER_NO_TEAM','none INBOX_NOT_FOUND','Second'),
 ('answered false hidden','closed PRODUCER_NO_TEAM','none INBOX_NOT_FOUND','Second'),
 ('answered hidden joined','closed PRODUCER_NO_TEAM','closed PRODUCER_HIDDEN','none'),
 ('answered left hidden','none INBOX_NOT_FOUND','closed PRODUCER_HIDDEN','Second'),
 ('answered withdrawn blocked','open -','none INBOX_NOT_FOUND','First'),
 ('removed blocked','waiting ok','none INBOX_NOT_FOUND','none'),
 ('later blocked','closed PRODUCER_NO_TEAM','none INBOX_NOT_FOUND','none'),
 ('came blocked','waiting ok','none INBOX_NOT_FOUND','First'),
 ('blocked came','waiting ok','none INBOX_NOT_FOUND','none'),
 ('came withdrawn','waiting -','none INBOX_NOT_FOUND','First'),
 ('withdrawn came','waiting -','none INBOX_NOT_FOUND','none'),
 ('blocked came withdrawn','waiting -','none INBOX_NOT_FOUND','none'),
 ('withdrawn came blocked','waiting -','none INBOX_NOT_FOUND','none'),
 ('came blocked closed','-','none INBOX_NOT_FOUND','First')
-- end of matrix
) v(words,person,team,received);
-- From here on the chat is the second one. The one that ana left goes, so that each list has one of ana's and one of ben's.
delete from public.member_media_uses where kind='message';delete from public.messages where chat_id=pg_temp.id('chat');delete from public.page_chats where chat_id=pg_temp.id('chat');delete from public.conversations where chat_id=pg_temp.id('chat');
update s_id set id=pg_temp.id('pair') where name='chat';
insert into s_id select v.n,v.i from public.messages t,lateral (values('Once',t.message_id),('ben',t.chat_id)) v(n,i) where t.writer_id=pg_temp.member(5);
select pg_temp.wrote(2,pg_temp.as_page(2,'pair'),'Second');

-- A block or a mute is between two people, and the chat is everybody's on the team.
select is(pg_temp.of_page(i),'ana open 1 '||s||':Second, ben waiting 1 Once','two chats, the newest first') from (values(1,'wes'),(2,'>wes')) v(i,s);
select is(pg_temp.after(f,'select concat_ws('' | '',pg_temp.of_page(2),pg_temp.counts(2),pg_temp.received(2),pg_temp.tried(''select pg_temp.act(2,''''seen'''',''''pair'''',''''First'''')''))'),'ben waiting 1 Once | 0 Estate 1 | First ana | 42501 INBOX_NOT_FOUND','one that '||w||' blocked is only in what was received')
 from (values('select pg_temp.contact(2,''block'',4)','wes'),('select pg_temp.contact(4,''block'',2)','ana')) v(f,w);
select is(pg_temp.after('select pg_temp.contact(2,''block'',4)','select concat_ws('' | '',pg_temp.of_page(1),pg_temp.chat(4),pg_temp.counts(4))'),'ana open 1 wes:Second, ben waiting 1 Once | Estate open 1 / >First Second | 1','and nobody else notices');
select is(pg_temp.after('select pg_temp.contact(2,''block'',4);select pg_temp.wrote(4,pg_temp.to_chat(''pair''),''Third'')','select pg_temp.received(2)||'' | ''||pg_temp.of_page(3)'),'First ana | ana open 2 Third, ben waiting 1 Once','what they write after it is no news to who blocked');
select is(pg_temp.after('select pg_temp.contact(2,''block'',4)','select pg_temp.act(2,''delete'',''Second'')||'' ''||pg_temp.chat(4)'),'done Estate open 0 / >First -','an answer can be deleted across a block');
select is(pg_temp.after('select pg_temp.contact(2,''mute'',4);select pg_temp.contact(2,''mute'',5)','select concat_ws('' | '',pg_temp.of_page(2),pg_temp.counts(2),pg_temp.chat(2,''ben''),pg_temp.of_page(1))'),
 'ana open 0 >wes:Second | 0 Estate 0 | ben waiting 0 as Estate / Once | ana open 1 wes:Second, ben waiting 1 Once','somebody muted counts nowhere, and isn''t in the list until somebody answers, for who muted them alone');
select is(pg_temp.after('select pg_temp.contact(4,''mute'',2)','select pg_temp.chat(4)'),'Estate open 1 / >First Second','the person who muted one of them still hears from the page');
select is(pg_temp.after('select pg_temp.contact(5,''block'',2);select pg_temp.wrote(5,pg_temp.to_page(5),''Hi'')','select pg_temp.of_page(1)'),'ben waiting 2 Hi, ana open 1 wes:Second','a block with one of them keeps nobody from writing to the page');
-- With a closed profile it goes by what stood then, and nothing done later to the next profile says whose it was.
create function pg_temp.back(i integer) returns void language sql as $$ select pg_temp.join_as(i,'back_0246') $$;
create function pg_temp.apart_by(p_sql text) returns void language plpgsql as $$ begin execute p_sql;end $$;
select is((select count(*)::integer from public.closed_apart),0,'nothing is kept of an open profile');
select is(pg_temp.after(f,'select pg_temp.of_page(2)||'' | ''||pg_temp.of_page(1)'),two||' | [former] closed 1 wes:Second, ben waiting 1 Once',w) from (values
 ('select pg_temp.contact(2,''block'',4);select pg_temp.close(4)','ben waiting 1 Once','a block stays with a profile that closes'),
 ('select pg_temp.contact(4,''block'',2);select pg_temp.close(4);delete from public.member_blocks','ben waiting 1 Once','also when it is undone later'),
 ('select pg_temp.contact(2,''mute'',4);select pg_temp.close(4);delete from public.member_mutes','[former] closed 0 >wes:Second, ben waiting 1 Once','and so does a mute'),
 ('select pg_temp.close(4);insert into public.member_blocks(blocker_actor_id,member_id,blocked_actor_id) values(pg_temp.actor(2),pg_temp.member(10),pg_temp.actor(4));insert into public.member_mutes(muter_actor_id,member_id,muted_actor_id) values(pg_temp.actor(2),pg_temp.member(10),pg_temp.actor(4))','[former] closed 1 >wes:Second, ben waiting 1 Once','one that comes later changes nothing'),
 ('select pg_temp.close(4);select pg_temp.back(4)','[former] closed 1 >wes:Second, ben waiting 1 Once','nor does a new profile of the same person')) v(f,two,w);
select is(pg_temp.after('select pg_temp.contact(2,''mute'',4);select pg_temp.contact(4,''block'',2);select pg_temp.contact(3,''mute'',4);select pg_temp.contact(4,''mute'',1);select pg_temp.contact(10,''block'',5);select pg_temp.close(4)',
 'select (select string_agg(concat_ws('' '',m.i,x.blocked_since=b.created_at,x.muted),'', '' order by m.i) from public.closed_apart x join pg_temp.s_member m on m.actor=x.actor_id,public.member_blocks b where b.blocker_actor_id=pg_temp.actor(4) and x.member_id=pg_temp.member(4))'),'2 t t, 3 t',
 'who blocked whom since when, and who muted them');
select is(pg_temp.after('select pg_temp.contact(2,''block'',4);select pg_temp.contact(4,''block'',2);update public.member_blocks set created_at=''2026-01-01'' where blocker_actor_id=pg_temp.actor('||i||');select pg_temp.close(4)',
 'select (select x.blocked_since=''2026-01-01'' from public.closed_apart x where x.member_id=pg_temp.member(4))::text'),'true','of two blocks the first one, whoever made it') from unnest(array[2,4]) i;
select is(pg_temp.after('select pg_temp.contact(2,''block'',10);select pg_temp.close(10)','select count(*)::text from public.closed_apart'),'0','nothing is kept of somebody who never wrote to a page');
select is(pg_temp.after('select pg_temp.close(4);select pg_temp.back(4)','select concat_ws('' | '',pg_temp.chats(4),pg_temp.way(4,''estate''),pg_temp.chat(4),pg_temp.opens(4,''Second''))'),'none | as_request none Estate f | INBOX_NOT_FOUND | false true','the new profile has none of the old chats, and can still report what was said there');
select is(pg_temp.after('select pg_temp.contact(2,''block'',4);select pg_temp.close(4)','select pg_temp.received(2)'),'First nobody','what was received has no name then');

-- Somebody on the team who wrote to the page, under this profile or an earlier one.
create function pg_temp.newly(i integer) returns void language sql as $$ insert into public.producer_places(team_id,member_id,role,since) values(pg_temp.team('estate'),pg_temp.member(i),'writer',clock_timestamp()) $$;
select is(pg_temp.after('select pg_temp.close(4);select pg_temp.back(4);insert into public.producer_places(team_id,member_id,role) select pg_temp.team(''estate''),p.member_id,''writer'' from public.member_profiles p where p.actor_id=pg_temp.actor(4) and p.closed_at is null',
 'select pg_temp.chat(4)||'' | ''||pg_temp.of_page(4)||'' | ''||pg_temp.counts(4)'),'INBOX_NOT_FOUND | ben waiting 1 Once | 0 Estate 1','as one of the team nobody finds a chat that they began themselves');
select is(pg_temp.after('select pg_temp.newly('||i||')','select concat_ws('' | '',pg_temp.of_page('||i||'),pg_temp.counts('||i||'),pg_temp.chats('||i||'))'),want,'nor '||w||', who joined with the same profile') from (values(4,'ben waiting 1 Once | 1 Estate 1 | Estate closed 1 Second','ana'),(5,'ana open 1 wes:Second | 0 Estate 1 | Estate closed 0 >Once','ben')) v(i,want,w);
select is(pg_temp.after('select pg_temp.newly(4);select pg_temp.consent(4,false)','select pg_temp.received(4)||'' | ''||pg_temp.chat(4)'),'none | Estate closed 1 / >First Second','nor is what they wrote among what they received');

-- Consent that is withdrawn: nothing of the person is there for the team, and nothing of the team goes.
select is(pg_temp.after('select pg_temp.consent(4,false)','select concat_ws('' | '',pg_temp.chat(2),pg_temp.of_page(1),pg_temp.counts(1),pg_temp.received(1))'),'[hidden] closed 0 as Estate / >wes:Second | [hidden] closed 0 wes:Second, ben waiting 1 Once | 0 Estate 1 | First ana','what the person wrote is only among what was received');
select is(pg_temp.after('select pg_temp.act(4,''seen'',''pair'',''Second'')','select pg_temp.chat(4)||'' | ''||pg_temp.way(4,''estate'')'),'Estate open 0 / >First Second | at_once chat Estate t','the person reads nothing of any mark, and can go on in the chat at once');
select is(pg_temp.after('select pg_temp.act(4,''seen'',''pair'',''Second'')','select pg_temp.chat(2)')||' | '||pg_temp.after('select pg_temp.act(4,''seen'',''pair'',''Second'');select pg_temp.consent(4,false)','select pg_temp.chat(2)'),'ana open 1 as Estate / First >wes:Second / seen Second | [hidden] closed 0 as Estate / >wes:Second','nor is there a mark');
select is(pg_temp.after('select pg_temp.wrote(4,pg_temp.to_chat(),''Third'');select pg_temp.consent(4,false)','select pg_temp.of_page(1)||'' | ''||pg_temp.tried(''select pg_temp.act(1,''''seen'''',''''chat'''',''''Third'''')'')'),'[hidden] closed 0 wes:Second, ben waiting 1 Once | 42501 INBOX_NOT_FOUND','the last message in a list is one that they find, and the mark can''t be on another');
select is(pg_temp.after('select pg_temp.consent(4,false);select pg_sleep(0.001);select pg_temp.consent(4,false)','select (member_internal.withdrawn_since(pg_temp.member(4))=(select min(c.recorded_at) from public.member_consents c where c.member_id=pg_temp.member(4) and not c.agreed))::text'),'true','it counts from the first no');
select is(pg_temp.after('select pg_temp.consent(4,false);select pg_temp.consent(4,true)','select pg_temp.chat(2)||'' | ''||pg_temp.received(2)'),'ana open 1 as Estate / First >wes:Second | none','all of it is back with a new yes');
select is(pg_temp.after('select pg_temp.consent(2,false)','select pg_temp.chat(4)||'' | ''||pg_temp.chat(1)'),'Estate open 1 / >First Second | ana open 1 as Estate / First [hidden]:Second','an answer stays whatever becomes of who wrote it: consent,');
select is(pg_temp.after('select pg_temp.close(2)','select pg_temp.chat(4)||'' | ''||pg_temp.chat(1)'),'Estate open 1 / >First Second | ana open 1 as Estate / First [former]:Second','a closed profile,');
select is(pg_temp.after('select pg_temp.off(2)','select concat_ws('' | '',pg_temp.chat(4),pg_temp.chat(1),pg_temp.chat(2),pg_temp.of_page(2),pg_temp.counts(2),pg_temp.received(2))'),'Estate open 1 / >First Second | ana open 1 as Estate / First wes:Second | INBOX_NOT_FOUND | PRODUCER_NOT_ON_TEAM | 0 | none','or an ended place');
select is(pg_temp.after(f,'select pg_temp.of_page(10)||'' | ''||pg_temp.received(10)'),'ana open 1 wes:Second | '||want,w) from (values('select pg_temp.newly(10);select pg_temp.contact(5,''block'',10)','Once ben','who came after a message could find it until a block took it'),
 ('select pg_temp.contact(5,''block'',10);select pg_temp.newly(10)','none','and somebody who came after the block hears nothing of it')) v(f,want,w);

-- A page that a moderator hides, and a claim that was false.
select is(pg_temp.after('select pg_temp.moderate(''producer_page'',pg_temp.page(''estate''),''hide'')','select concat_ws('' | '',pg_temp.chat(4),pg_temp.chats(4),pg_temp.counts(4),pg_temp.received(4),pg_temp.opens(4,''Second''))'),
 '[hidden_page] closed 0 / >First - | [hidden_page] closed 0 - | 0 | Second of [hidden_page] | false true','to the person each answer of a hidden page is removed, and among what was received');
select is(pg_temp.after('select pg_temp.moderate(''producer_page'',pg_temp.page(''estate''),''hide'')','select concat_ws('' | '',pg_temp.chat(1),pg_temp.of_page(1),pg_temp.counts(1),pg_temp.opens(2,''First''))'),
 'ana closed 1 as Estate / First wes:Second | ana closed 1 wes:Second, ben closed 1 Once | 0 Estate hidden 2 | true true','and its team still reads all of it');
select is(pg_temp.after('select pg_temp.moderate(''producer_page'',pg_temp.page(''estate''),''hide'');select pg_temp.enter(4)','select pg_temp.chat(4)||'' | ''||pg_temp.received(4)'),'[hidden_page] closed 1 / >First Second | none','as does the person, once on it');
select is(pg_temp.after('select pg_temp.moderate(''producer_page'',pg_temp.page(''estate''),''hide'');select pg_temp.moderate(''producer_page'',pg_temp.page(''estate''),''restore'',2)','select pg_temp.chat(4)||'' | ''||pg_temp.received(4)'),'Estate open 1 / >First Second | none','all is back with the page');
select is(pg_temp.after(f,'select pg_temp.tried(''select pg_temp.send(2,pg_temp.as_page(2),''''x'''')'')||'' | ''||pg_temp.tried(''select pg_temp.send(4,pg_temp.to_chat(),''''x'''')'')'),want,'the codes of a chat that is closed') from (values
 ('select pg_temp.moderate(''producer_page'',pg_temp.page(''estate''),''hide'')','42501 PRODUCER_HIDDEN | PT409 PRODUCER_NO_TEAM'),('select pg_temp.enter(4)','PT409 INBOX_CLOSED | PT409 INBOX_CLOSED')) v(f,want);
select is(pg_temp.after(format('insert into public.producer_claims(claim_id,page_id,member_id,statement,state) values(%L,%L,%L,''x'',''accepted'');insert into public.producer_places(team_id,member_id,role) values(%1$L,%3$L,''manager'')',pg_temp.team('alone'),pg_temp.page('alone'),pg_temp.member(1)),'select pg_temp.counts(1)'),'0 Alone 0 Estate 2','somebody on two teams reads the pages in the order of their names');
select is(pg_temp.after('select pg_temp.over(''ended'')','select pg_temp.chat(4)||'' | ''||pg_temp.received(4)||'' | ''||pg_temp.counts(4)'),'Estate closed 1 / >First Second | none | 1','what a team wrote that has ended stays');
select is(pg_temp.after('select pg_temp.over(''taken_away'')','select pg_temp.chat(4)||'' | ''||pg_temp.received(4)||'' | ''||pg_temp.counts(4)'),'Estate closed 0 / >First - | Second of Estate | 0','and of one whose claim was false it goes');
select is(pg_temp.after('select pg_temp.later();select pg_temp.wrote(4,pg_temp.to_page(4),''New'',''new'')','select concat_ws('' | '',pg_temp.chats(4),pg_temp.of_page(1),pg_temp.chat(1),pg_temp.opens(1,''First''))'),'Estate waiting 0 >New, Estate closed 1 Second | ana waiting 1 New | INBOX_NOT_FOUND | false false','a later team starts anew, and learns nothing of what was before');

-- Leaving is for the person.
select is(pg_temp.tried('select pg_temp.act(4,''no'',''pair'')')||' | '||pg_temp.tried('select pg_temp.act(5,''no'',''ben'')')||' | '||pg_temp.tried('select pg_temp.act(1,''leave'',''pair'')')||' | '||pg_temp.tried('select pg_temp.act(5,''leave'',''pair'')'),
 'PT409 INBOX_ANSWERED | PT409 INBOX_ANSWERED | 42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND','it is no request to turn down, and the team can''t leave');
select is(pg_temp.after('select pg_temp.act(4,''leave'',''pair'')','select concat_ws('' | '',pg_temp.act(4,''leave'',''pair''),pg_temp.act(4,''no'',''pair''),pg_temp.chat(4),pg_temp.chats(4),pg_temp.counts(4),pg_temp.received(4),pg_temp.opens(4,''Second''),pg_temp.chat(1))'),
 'unchanged | unchanged | INBOX_NOT_FOUND | none | 0 | Second of Estate | false true | ana closed 1 as Estate / First wes:Second','who left finds the answers among what was received, and the team reads on');
select is(pg_temp.after('select pg_temp.act(4,''leave'',''pair'');select pg_temp.wrote(4,pg_temp.to_page(4),''Again'',''new'')','select pg_temp.of_page(1)||'' | ''||pg_temp.chats(4)'),'ana waiting 1 Again, ana closed 1 wes:Second, ben waiting 1 Once | Estate waiting 0 >Again','and begins a new one with the next message');

-- Deleting is for who wrote it, and nobody else.
select is(pg_temp.tried('select pg_temp.act('||i||',''delete'','''||m||''')'),'42501 INBOX_NOT_FOUND',w) from (values(1,'Second','a manager can''t delete what a colleague answered'),(4,'Second','nor can the person'),(2,'First','nor the team what the person wrote')) v(i,m,w);
select is(pg_temp.after('select pg_temp.off(2)','select pg_temp.act(2,''delete'',''Second'')||'' ''||pg_temp.chat(4)||'' | ''||pg_temp.chat(1)'),'done Estate open 0 / >First - | ana open 1 as Estate / First wes:-','who left the team still can, and the chat stays answered');
select is(pg_temp.after('select pg_temp.act(5,''delete'',''Once'')','select concat_ws('' | '',pg_temp.of_page(1),pg_temp.chat(1,''ben''),pg_temp.counts(1),pg_temp.chat(5,''ben''))'),'ana open 1 wes:Second | INBOX_NOT_FOUND | 0 Estate 1 | Estate waiting 0 / >-','a question that was taken back before an answer is gone for the team');

select is(pg_temp.after(f,'select concat_ws('' | '',pg_temp.chat(4),pg_temp.chat(1),pg_temp.opens(4,''Second''),pg_temp.opens(1,''Second''),pg_temp.opens(4,''First''),pg_temp.opens(1,''First''))'),want,w) from (values
 ('select pg_temp.moderate(''message'',pg_temp.id(''Second''),''hide'');select pg_temp.moderate(''message'',pg_temp.id(''First''),''hide'')','Estate open 0 / >- - | ana open 0 as Estate / - wes:- | false false | false false | false false | false false','what a moderator hides counts for nobody, and nobody can report it again'),
 ('select pg_temp.act(2,''delete'',''Second'')','Estate open 0 / >First - | ana open 1 as Estate / First wes:- | false false | false false | true true | true true','nor what is deleted')) v(f,want,w);

-- Somebody who is suspended reads nothing of a team, and everything of their own.
select is(pg_temp.said(format('select pg_temp.as_user(6);%s',q)),'42501 SAFETY_SUSPENDED',w||' is refused') from (values('select public.read_page_chats(pg_temp.page(''estate''),null)','the list of a page'),('select public.read_page_chats(null::uuid,null) where false;select public.read_page_chats(pg_temp.page(''x''),null)','one that isn''t there too'),
 ('select public.read_chat(pg_temp.id(''pair''),null)','a chat'),('select pg_temp.act(6,''seen'',''pair'',''First'')','a mark')) v(q,w);
select is(pg_temp.counts(6)||' | '||pg_temp.opens(6,'First')||' | '||pg_temp.opens(2,'First')||' | '||pg_temp.opens(10,'First'),'0 | false true | true true | false false','no page is counted, and only a report still goes');
select is(pg_temp.after('select pg_temp.contact(6,''block'',4)','select pg_temp.received(6)')||' | '||pg_temp.after('select pg_temp.contact(2,''block'',4)','select pg_temp.received(2)'),'none | First ana','nothing is received either');
select is(pg_temp.after('select pg_temp.moderate(''member_profile'',pg_temp.member(4),''suspend'')','select pg_temp.chat(4)||'' | ''||pg_temp.counts(4)||'' | ''||pg_temp.chat(1)'),'Estate open 1 / >First Second | 1 | ana open 1 as Estate / First wes:Second','a person who is suspended keeps what they wrote to a page');

-- Reports: an answer is the page's word, and who wrote it is for the moderators alone.
select is((select string_agg(m||' '||i||': '||pg_temp.opens(i,m),', ' order by m,i) from unnest(array['First','Second']) m,unnest(array[1,2,4,5,8]) i),'First 1: true true, First 2: true true, First 4: true true, First 5: false false, First 8: false false, Second 1: true false, Second 2: true true, Second 4: true true, Second 5: false false, Second 8: false false','who can see a message, and report it: no colleague an answer');
select is((select string_agg(concat_ws(' ',m,member_internal.written_as_page('message',pg_temp.id(m)),member_internal.written_as('message',pg_temp.id(m))->>'name',member_internal.is_unsigned('message',pg_temp.id(m),now()),(select f.author_actor_id=pg_temp.actor(w) from member_internal.item_facts('message',pg_temp.id(m)) f)),', ' order by m) from (values('First',4),('Second',2)) v(m,w)),
 'First f f t, Second t Estate 0246 t t','an answer has the page''s name, and a moderator can act on who wrote it');
select is((select string_agg(i::text,' ' order by i) from generate_series(1,12) i where member_internal.is_party(pg_temp.actor(i),'message',pg_temp.id(m))),'1 2 3 4 6 11 12','the person and everybody who is or was with the page are a party to '||m) from unnest(array['First','Second']) m;
select is(pg_temp.after(format('insert into public.age_confirmations(member_id,rule_version,country,data_region) values(%L,''age-0'',''US'',''local-synthetic'')',pg_temp.member(2)),'select pg_temp.opens(2,''First'')'),'false true','with an old answer about age they see nothing, and a report still goes');
select is(pg_temp.report(4,'Second')||' '||pg_temp.report(1,'First')||' '||pg_temp.report(5,'Second'),'done done SAFETY_NOT_FOUND','both sides can report the other');

-- Photos: one in an answer has no other use, or that would name who wrote it. The four cases of Media's port.
create function pg_temp.attach(i integer,p_kind text,p_item uuid,variadic p integer[]) returns text language sql as $$ select pg_temp.said(format('select member_internal.attach_media(%L,%L,%L,%L)',pg_temp.actor(i),p_kind,p_item,pg_temp.pictures(variadic p)||'{"shown":[]}')) $$;
create function pg_temp.uses(i integer) returns text language sql as $$ select coalesce(string_agg(u.kind,' ' order by u.kind),'none') from public.member_media_uses u where u.media_id=pg_temp.photo(i) $$;
select pg_temp.wrote(2,pg_temp.as_page(2),'Pic',null,pg_temp.pictures(1));
select is(pg_temp.uses(1)||' | '||pg_temp.tried('select pg_temp.send(2,pg_temp.as_page(2,''pair''),''x'',pg_temp.pictures(1))')||' | '||pg_temp.attach(2,'post',pg_temp.account(70),2,1)||' | '||pg_temp.uses(2),'message | 42501 MEDIA_NOT_FOUND | 42501 MEDIA_NOT_FOUND | none','a photo in an answer goes nowhere else, on no item of any kind');
select is(pg_temp.attach(2,'post',pg_temp.account(70),3)||' | '||pg_temp.tried('select pg_temp.send(2,pg_temp.as_page(2,''pair''),''x'',pg_temp.pictures(2,3))')||' | '||pg_temp.attach(2,'producer_page',pg_temp.page('estate'),3),'ok | 42501 MEDIA_NOT_FOUND | 42501 MEDIA_NOT_FOUND','nor one from elsewhere in an answer or on a page');
select is(pg_temp.attach(4,'post',pg_temp.account(71),4)||' | '||pg_temp.wrote(4,pg_temp.to_chat('pair'),'Mine',null,pg_temp.pictures(4,5))||' | '||pg_temp.uses(4),'ok | open | message post','what the person writes to a page is their own, so its photos can be anywhere');
select is(pg_temp.attach(1,'producer_page',pg_temp.page('estate'),6)||' | '||pg_temp.attach(2,'producer_page',pg_temp.page('estate'),2,6)||' | '||pg_temp.attach(1,'producer_page',pg_temp.page('estate'),6,2)||' | '||pg_temp.uses(2)||' | '||pg_temp.uses(6),'ok | ok | ok | producer_page | producer_page','and those on a page stay, whoever saves it');
select is(pg_temp.said(format('select member_internal.attach_media(%L,''producer_page'',%L,%L)',pg_temp.actor(2),pg_temp.page('estate'),pg_temp.pictures(2,3)||jsonb_build_object('shown',array[pg_temp.photo(3)])))||' | '||pg_temp.uses(3),'42501 MEDIA_NOT_FOUND | post','nor does one from elsewhere come on it when the form says that it was there');
select is((select jsonb_array_length(x->'photos') from jsonb_array_elements((select public.read_chat(pg_temp.id('chat'),null) from pg_temp.as_user(1))->'messages') x where x->>'text'='Pic')::text||pg_temp.after('select pg_temp.consent(2,false)','select (select jsonb_array_length(x->''photos'')::text from jsonb_array_elements((select public.read_chat(pg_temp.id(''chat''),null) from pg_temp.as_user(1))->''messages'') x where x->>''text''=''Pic'')'),'10','a photo goes with the consent of who owns it, and the words stay');

-- More than a page of each.
insert into public.messages(chat_id,writer_id,text,written_at) select pg_temp.id('ben'),pg_temp.member(5),'n'||i,k.at+i*interval '1 second' from generate_series(1,120) i,public.conversations k where k.chat_id=pg_temp.id('ben');
update public.conversations k set at=(select max(t.written_at) from public.messages t where t.chat_id=k.chat_id) where k.chat_id=pg_temp.id('ben');
create function pg_temp.walk(who integer,q text,p_rows text) returns text language plpgsql as $$
declare j jsonb;place text;n integer[]:='{}';ids text[]:='{}';
begin perform pg_temp.as_user(who);
 loop execute format(q,place) into j;n:=n||jsonb_array_length(j->p_rows);ids:=ids||array(select coalesce(x->>'messageId',x->>'chatId') from jsonb_array_elements(j->p_rows) x);place:=j->>'next';exit when place is null or cardinality(n)>9;end loop;
 return array_to_string(n,' ')||' '||(select count(distinct x) from unnest(ids) x);end $$;
select is(pg_temp.walk(i,'select public.read_chat('||quote_literal(pg_temp.id('ben'))||',%L)','messages'),'50 50 21 121',w||' reads a long chat in parts') from (values(5,'the person'),(1,'the team')) v(i,w);
select is(pg_temp.chat(1,'ben') like 'ben waiting 100 as Estate%',true,'nothing counts further than a hundred');
insert into public.conversations(chat_id,kind,at) select md5('c'||i)::uuid,'page',now()-i*interval '1 minute' from generate_series(1,60) i;
insert into public.page_chats(chat_id,page_id,team_id,member_id,answered,left_at) select md5('c'||i)::uuid,pg_temp.page('estate'),pg_temp.team('estate'),pg_temp.member(5),i>7,now() from generate_series(1,60) i;
insert into public.messages(chat_id,writer_id,text,written_at) select md5('c'||i)::uuid,pg_temp.member(5),'m'||i,now()-i*interval '1 minute' from generate_series(1,60) i;
select is(pg_temp.walk(1,'select public.read_page_chats('||quote_literal(pg_temp.page('estate'))||',%L)','rows'),'50 12 62','so does a long list of a page')||E'\n'||is(split_part(pg_temp.counts(1),' ',3),'62','and each of its chats counts once');
select is(pg_temp.after('select pg_temp.contact(1,''mute'',5)','select pg_temp.walk(1,''select public.read_page_chats(''||quote_literal(pg_temp.page(''estate''))||'',%L)'',''rows'')'),'50 4 54','with some left out a part is still full');
select is(pg_temp.walk(5,'select public.read_my_chats(%L)','rows'),'1 1','and the person has the one that they haven''t left');
-- A chat with somebody and one with a page stand in one list.
select pg_temp.wrote(5,jsonb_build_object('kind','member','memberId',pg_temp.member(4),'from',pg_temp.member(5)),'Salut','two'),pg_temp.act(4,'accept','two');
select is(pg_temp.chats(4),'ben open 1 Salut, Estate open 2 >Mine+2','the newest first, whatever its kind')||E'\n'||is(pg_temp.after('select pg_temp.wrote(3,pg_temp.as_page(3),''Late'')','select pg_temp.chats(4)||'' | ''||pg_temp.counts(4)'),'Estate open 3 Late, ben open 1 Salut | 2','and both count');
select is((select count(*)::integer from jsonb_array_elements((select public.read_my_requests(null) from pg_temp.as_user(4))->'rows')),0,'a page is never among the requests');

-- Who waits for what. A page's lock also holds the places on its team, and a person's lock what stands between two people. Here each wait for two people fails.
create function pg_temp.no_wait() returns void language plpgsql as $f$ begin
 create or replace function member_internal.lock_pair(p_actor uuid,p_member_id uuid) returns uuid language plpgsql volatile security definer set search_path='' as $l$ begin raise exception using errcode='55P03',message='WAITS_FOR_TWO';end $l$;end $f$;
select is(pg_temp.after('select pg_temp.no_wait()',q),want,w) from (values('select pg_temp.report(4,''Pic'')','done','a report of an answer doesn''t wait for who wrote it, which would tell who that is'),('select pg_temp.report(3,''Mine'')','WAITS_FOR_TWO','one of what the person wrote does'),
 ('select pg_temp.tried(''select pg_temp.send(4,pg_temp.to_page(4),''''x'''')'')','ok','nor does a message to a page wait for anybody on its team'),('select pg_temp.tried(''select pg_temp.send(2,pg_temp.as_page(2),''''x'''')'')','55P03 WAITS_FOR_TWO','an answer waits for the person')) v(q,want,w);
select is((select string_agg(x[1],' ') from pg_proc p,regexp_matches(p.prosrc,'(loop|for share|for update|lock_pair|lock_item|assert_page_act|assert_can_act|attach_media)','g') x where p.oid='member_internal.send_with_page(public.member_profiles,jsonb)'::regprocedure),
 'loop for share lock_pair lock_item for update loop assert_page_act for share assert_can_act attach_media','the locks of a message come in this order, and all is asked once more when they are held');

-- The undo.
select throws_ok($down$do $$begin
 if exists(select 1 from public.page_chats) then
  raise exception using errcode='55000',message='PAGE_CHATS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','PAGE_CHATS_DOWN_REQUIRES_NO_ROWS','the undo stops while there is a chat with a page');
select * from finish();
