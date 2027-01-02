-- 0216: private messages. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in
-- BEGIN ... ROLLBACK. The rows of s_state and s_next are read by src/test/contracts/pilot-message-matrix.test.ts too, which holds them
-- against chatState and nextMessage of the port: so the database and the rules can't drift apart unnoticed.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.listing_offers,public.listing_enquiries,public.page_chats,public.messages,public.conversation_members,public.room_marks,public.club_rooms,public.conversations;

-- 1 ana writes to 2 max. 3 fay follows ana. 4 ben is blocked by ana. 5 cleo, 6 ada (an old age answer), 7 mia moderates, 8 wes is nobody
-- to any of them, 9 has not joined, 10 dan, 11 eva, 12 gil and 13 hal are for the later parts.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2161000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2162000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.photo(i integer) returns uuid language sql immutable as $$ select ('f2163000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',case when i is null then '{}' else jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text end,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from pg_temp.s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(who);return (public.join_terroir(pg_temp.key(k),handle,initcap(handle),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
-- "ok" or the refusal.
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.letter(p_to jsonb,p_text text,p_more jsonb default '{}') returns jsonb language sql as $$
 select jsonb_build_object('kind','send','to',p_to,'text',p_text,'wine',null,'photos','[]'::jsonb)||p_more $$;
create function pg_temp.to_one(i integer,p_from integer default 1) returns jsonb language sql as $$ select jsonb_build_object('kind','member','memberId',pg_temp.member(i),'from',coalesce(pg_temp.member(p_from),pg_temp.key(998))) $$;
create function pg_temp.to_chat(p uuid) returns jsonb language sql as $$ select jsonb_build_object('kind','chat','chatId',p) $$;
create function pg_temp.send(who integer,k integer,p_command jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.send_message(pg_temp.key(k),p_command);end $$;
create function pg_temp.write(who integer,k integer,p_to integer,p_text text) returns jsonb language sql as $$ select pg_temp.send(who,k,pg_temp.letter(pg_temp.to_one(p_to,who),p_text)) $$;
-- accept, leave, no (a leave of a request only), delete and seen.
create function pg_temp.act(who integer,k integer,p_kind text,p_id uuid,p_message uuid default null) returns jsonb language plpgsql as $$
declare c jsonb:=jsonb_build_object('kind',p_kind)||case when p_kind='delete' then jsonb_build_object('messageId',p_id) when p_kind='seen' then jsonb_build_object('chatId',p_id,'messageId',p_message) else jsonb_build_object('chatId',p_id) end;
begin perform pg_temp.as_user(who);
 if p_kind in ('leave','no') then return public.leave_chat(pg_temp.key(k),c||jsonb_build_object('kind','leave','onlyRequest',p_kind='no'));end if;
 return case p_kind when 'accept' then public.accept_chat(pg_temp.key(k),c) when 'delete' then public.delete_message(pg_temp.key(k),c) else public.mark_chat_seen(pg_temp.key(k),c) end;end $$;
create function pg_temp.block(who integer,k integer,p_what text,p_other integer) returns jsonb language plpgsql as $$ begin perform pg_temp.as_user(who);return public.set_member_contact(pg_temp.key(k),p_what,pg_temp.member(p_other));end $$;
create function pg_temp.follow(a integer,b integer) returns void language sql as $$ insert into public.member_follows(follower_id,followed_id,state) values(pg_temp.member(a),pg_temp.member(b),'yes') $$;
-- One list, or what one chat shows: each message as its words, or - when it is removed, > in front of the reader's own.
create function pg_temp.line(m jsonb) returns text language sql as $$ select case when (m->>'mine')::boolean then '>' else '' end||case m->>'state' when 'shown' then coalesce(m->>'text','()') else '-' end $$;
create function pg_temp.list(who integer,p_view text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select coalesce(string_agg(concat_ws(' ',coalesce(split_part(r->'other'->>'handle','_',1),'['||(r->'other'->>'state')||']'),r->>'state',r->>'unread',pg_temp.line(r->'last')),', ' order by o),'none')
  from jsonb_array_elements((case p_view when 'chats' then public.read_my_chats(null) else public.read_my_requests(null) end)->'rows') with ordinality x(r,o));end $$;
create function pg_temp.chat(who integer,p_chat uuid) returns text language plpgsql as $$
declare j jsonb;
begin perform pg_temp.as_user(who);j:=public.read_chat(p_chat,null);
 return concat_ws(' ',j->'chat'->>'state',j->'chat'->>'unread')||' / '||(select coalesce(string_agg(pg_temp.line(m),' ' order by o),'none') from jsonb_array_elements(j->'messages') with ordinality x(m,o))
  ||case when j->>'seenByOther' is not null then ' / seen' else '' end;end $$;
create function pg_temp.counts(who integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return (select concat_ws(' ',j->>'chats',j->>'requests',j->>'notices') from public.read_inbox_counts() j);end $$;
create function pg_temp.way(who integer,p_other integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return (select concat_ws(' ',j->>'message',case when j->>'chatId' is null then 'none' else 'chat' end,j->'other'->>'state') from public.read_chat_with(pg_temp.member(p_other)) j);end $$;
create function pg_temp.received(who integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return (select count(*)||' '||count(r->>'memberId') from jsonb_array_elements(public.read_received_messages(null)->'rows') r);end $$;
create function pg_temp.report(who integer,k integer,p_message uuid) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'message',p_message,'spam',null)->>'outcome';end $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,13) i where i<>9;
insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select pg_temp.account(i),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','suite-0216-'||i||'@terroir.local','',now(),'{}','{}',now(),now() from generate_series(1,13) i;
insert into s_member select i,pg_temp.join_as(i,i,h||'_0216'),null from (values(1,'ana'),(2,'max'),(3,'fay'),(4,'ben'),(5,'cleo'),(6,'ada'),(7,'mia'),(8,'wes'),(10,'dan'),(11,'eva'),(12,'gil'),(13,'hal')) v(i,h);
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;
insert into public.actors(auth_user_id) values(pg_temp.account(9)) on conflict do nothing;
insert into s_member select 9,null,a.id from public.actors a where a.auth_user_id=pg_temp.account(9);
insert into public.moderator_grants(actor_id) values(pg_temp.actor(7));
select pg_temp.follow(3,1);
select pg_temp.block(1,20,'block',4);
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(6),'age-0','US','local-synthetic');
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.photo(n),pg_temp.actor(case when n=9 then 2 else 1 end),pg_temp.key(1000+n),repeat('a',64),9,'took_it','media-rights-test-1',now(),repeat('b',64),9,640,480 from generate_series(1,9) n;
create temporary table s_id(what text primary key,id uuid);
create function pg_temp.id(p_what text) returns uuid language sql as $$ select x.id from pg_temp.s_id x where x.what=p_what $$;

-- The two rules. Sides: joined and left of the reader, then of the other person; then blocked, unreachable.
create temporary table s_state(facts text primary key,state text);
insert into s_state values
 -- states
 ('yyyyyy',null),('yyyyyn',null),('yyyyny',null),('yyyynn',null),('yyynyy',null),('yyynyn',null),
 ('yyynny',null),('yyynnn',null),('yynyyy',null),('yynyyn',null),('yynyny',null),('yynynn',null),
 ('yynnyy',null),('yynnyn',null),('yynnny',null),('yynnnn',null),('ynyyyy',null),('ynyyyn',null),
 ('ynyyny','closed'),('ynyynn','closed'),('ynynyy',null),('ynynyn',null),('ynynny','closed'),('ynynnn','open'),
 ('ynnyyy',null),('ynnyyn',null),('ynnyny','closed'),('ynnynn','waiting'),('ynnnyy',null),('ynnnyn',null),
 ('ynnnny','closed'),('ynnnnn','waiting'),('nyyyyy',null),('nyyyyn',null),('nyyyny',null),('nyyynn',null),
 ('nyynyy',null),('nyynyn',null),('nyynny',null),('nyynnn',null),('nynyyy',null),('nynyyn',null),
 ('nynyny',null),('nynynn',null),('nynnyy',null),('nynnyn',null),('nynnny',null),('nynnnn',null),
 ('nnyyyy',null),('nnyyyn',null),('nnyyny',null),('nnyynn',null),('nnynyy',null),('nnynyn',null),
 ('nnynny',null),('nnynnn','request'),('nnnyyy',null),('nnnyyn',null),('nnnyny',null),('nnnynn',null),
 ('nnnnyy',null),('nnnnyn',null),('nnnnny',null),('nnnnnn','request');
 -- end of states
select is(member_internal.chat_state(f[1]='y',f[2]='y',f[3]='y',f[4]='y',f[5]='y',f[6]='y'),s.state,'a chat, '||s.facts) from s_state s cross join lateral string_to_array(s.facts,null) f;
-- The same sides; then taken back, follows me.
create temporary table s_next(facts text primary key,next text);
insert into s_next values
 -- next
 ('yyyyyy','new_request'),('yyyyyn','new_request'),('yyyyny','new_request'),('yyyynn','new_request'),('yyynyy','new_chat'),
 ('yyynyn','new_request'),('yyynny','new_chat'),('yyynnn','new_request'),('yynyyy','new_request'),('yynyyn','new_request'),
 ('yynyny','new_request'),('yynynn','new_request'),('yynnyy','new_request'),('yynnyn','new_request'),('yynnny','new_request'),
 ('yynnnn','new_request'),('ynyyyy','new_request'),('ynyyyn','new_request'),('ynyyny','new_request'),('ynyynn','new_request'),
 ('ynynyy','same_chat'),('ynynyn','same_chat'),('ynynny','same_chat'),('ynynnn','same_chat'),('ynnyyy','same_request'),
 ('ynnyyn','same_request'),('ynnyny','wait'),('ynnynn','wait'),('ynnnyy','same_request'),('ynnnyn','same_request'),
 ('ynnnny','wait'),('ynnnnn','wait'),('nyyyyy','new_request'),('nyyyyn','new_request'),('nyyyny','new_request'),
 ('nyyynn','new_request'),('nyynyy','same_chat'),('nyynyn','same_chat'),('nyynny','same_chat'),('nyynnn','same_chat'),
 ('nynyyy','same_request'),('nynyyn','same_request'),('nynyny','wait'),('nynynn','wait'),('nynnyy','same_request'),
 ('nynnyn','same_request'),('nynnny','wait'),('nynnnn','wait'),('nnyyyy','new_request'),('nnyyyn','new_request'),
 ('nnyyny','new_request'),('nnyynn','new_request'),('nnynyy','same_chat'),('nnynyn','same_chat'),('nnynny','same_chat'),
 ('nnynnn','same_chat'),('nnnyyy','same_request'),('nnnyyn','same_request'),('nnnyny','wait'),('nnnynn','wait'),
 ('nnnnyy','same_request'),('nnnnyn','same_request'),('nnnnny','wait'),('nnnnnn','wait');
 -- end of next
select is(member_internal.next_message(true,f[1]='y',f[2]='y',f[3]='y',f[4]='y',f[5]='y',f[6]='y'),s.next,'the next one, '||s.facts) from s_next s cross join lateral string_to_array(s.facts,null) f;
select is(member_internal.next_message(false,null,null,null,null,null,true)||' '||member_internal.next_message(false,null,null,null,null,null,false),'new_chat new_request','and when there was no chat');

-- Off until somebody turns it on.
select is((select is_on from public.surface_switches where kind='message'),false,'messages land switched off');
select is(pg_temp.said($$select pg_temp.write(1,40,2,'Hello')$$),'42501 SAFETY_NOT_OPEN','so a direct call is refused');
select is((select count(*)::integer from public.conversations)+(select count(*)::integer from public.messages),0,'and nothing is saved');
update public.surface_switches set is_on=true where kind='message';

-- Rights.
select is((select string_agg(r||':'||t||':'||p,' ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['conversations','conversation_members','messages']) t,unnest(array['select','insert','update','delete']) p
 where has_table_privilege(r,'public.'||t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class c where c.oid in ('public.conversations'::regclass,'public.conversation_members'::regclass,'public.messages'::regclass) and c.relrowsecurity),3,'row security is on');
select is((select count(*)||' '||string_agg(distinct r,',') from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('send_message','accept_chat','leave_chat','delete_message','mark_chat_seen','read_my_chats','read_my_requests','read_inbox_counts','read_chat','read_chat_with','read_received_messages','read_my_messages')
 and has_function_privilege(r,p.oid,'execute')),'12 authenticated','twelve functions, for a signed-in person only');
select is((select count(*)::integer from pg_proc p,unnest(array['anon','authenticated','service_role']) r where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute')),0,'and none of the inner ones');
select is((select string_agg(action||' '||hourly,', ' order by action) from public.write_allowances where action in ('message','message_request','accept_chat')),'accept_chat 120, message 300, message_request 20','the hourly allowances');

-- A request: ana writes to max, who doesn't follow her.
select is(pg_temp.way(1,2),'as_request none member','before writing');
create temporary table s_first as select pg_temp.write(1,41,2,'Hello max') j;
insert into s_id select 'chat',(j->>'chatId')::uuid from s_first union all select 'first',(j->>'messageId')::uuid from s_first;
select is((select j-'chatId'-'messageId'-'at' from s_first),jsonb_build_object('version',1,'operationKey',pg_temp.key(41),'replayed',false,'kind','send','state','waiting'),'the whole receipt');
select is(pg_temp.write(1,41,2,'Hello max'),(select j||'{"replayed":true}' from s_first),'the same key answers the same');
select is((select count(*)::integer from public.messages),1,'and writes nothing twice');
select is(pg_temp.said($$select pg_temp.write(1,41,2,'Other')$$),'23505 INBOX_KEY_CONFLICT','another command under it is refused');
select is((select count(*)::integer from member_internal.requests r where to_jsonb(r)::text like '%Hello max%'),0,'no stored answer holds the words');
select is(pg_temp.list(1,'chats')||' | '||pg_temp.list(1,'requests')||' | '||pg_temp.counts(1),'max waiting 0 >Hello max | none | 0 0 0','it waits for ana');
select is(pg_temp.list(2,'chats')||' | '||pg_temp.list(2,'requests')||' | '||pg_temp.counts(2),'none | ana request 0 Hello max | 0 1 0','max has a request, and nothing unread');
create function pg_temp.names(who integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return concat_ws(' ',public.read_inbox_counts()->>'me'=pg_temp.member(who)::text,public.read_chat(pg_temp.id('chat'),null)->>'me'=pg_temp.member(who)::text);end $$;
select is(pg_temp.names(1)||' '||pg_temp.names(2),'t t t t','a chat and the counts say which profile they are for');
select is(pg_temp.chat(1,pg_temp.id('chat'))||', '||pg_temp.chat(2,pg_temp.id('chat')),'waiting 0 / >Hello max, request 0 / Hello max','each may open it');
select is(pg_temp.said($$select pg_temp.write(1,42,2,'Again')$$)||', '||pg_temp.said($$select pg_temp.send(1,42,pg_temp.letter(pg_temp.to_chat(pg_temp.id('chat')),'Again'))$$),'PT409 INBOX_REQUEST_WAITS, PT409 INBOX_REQUEST_WAITS','one message until there is an answer');
select is(pg_temp.way(1,2)||', '||pg_temp.way(2,1),'wait chat member, at_once chat member','what each may do now');
select is(pg_temp.act(2,43,'seen',pg_temp.id('chat'),pg_temp.id('first'))->>'outcome','unchanged','a request has no read marks');
select is(pg_temp.chat(1,pg_temp.id('chat')),'waiting 0 / >Hello max','so ana learns nothing');
select is(pg_temp.act(1,44,'accept',pg_temp.id('chat'))->>'outcome','unchanged','who asked can''t say yes for the other');
select is(pg_temp.chat(2,pg_temp.id('chat')),'request 0 / Hello max','it is a request still');
select is(pg_temp.said(format('select pg_temp.send(1,45,pg_temp.letter(pg_temp.to_one(5),''Look'',jsonb_build_object(''photos'',jsonb_build_array(jsonb_build_object(''mediaId'',pg_temp.photo(1),''description'',null)))))')),'PT409 INBOX_PHOTOS_LATER','no photo in a request');
select is((select count(*)::integer from public.conversations),1,'and no chat stays behind');

-- A no looks the same as no answer.
create function pg_temp.view_of(who integer) returns text language sql as $$ select concat_ws(' | ',pg_temp.list(who,'chats'),pg_temp.chat(who,pg_temp.id('chat')),pg_temp.counts(who),pg_temp.way(who,2),pg_temp.said(format('select pg_temp.write(%s,46,2,''More'')',who)),pg_temp.received(who)) $$;
select is(pg_temp.after($$select pg_temp.act(2,50,'leave',pg_temp.id('chat'))$$,'select pg_temp.view_of(1)'),pg_temp.view_of(1),'ana can''t tell a no from waiting');
select is(pg_temp.after($$select pg_temp.block(2,50,'mute',1)$$,'select pg_temp.view_of(1)'),pg_temp.view_of(1),'or from a mute');
select is(pg_temp.after($$select pg_temp.act(2,50,'leave',pg_temp.id('chat'))$$,$$select concat_ws(' | ',pg_temp.list(2,'requests'),pg_temp.counts(2),pg_temp.said('select pg_temp.chat(2,pg_temp.id(''chat''))'),pg_temp.received(2))$$),'none | 0 0 0 | 42501 INBOX_NOT_FOUND | 1 1','for max it is gone, but still there to report');
select is(pg_temp.after($$select pg_temp.block(2,50,'mute',1)$$,$$select pg_temp.list(2,'requests')||' | '||pg_temp.counts(2)$$),'none | 0 0 0','a muted person''s request is not listed');
-- After a no, a second one reaches nobody.
select is(pg_temp.after($$select pg_temp.act(2,50,'leave',pg_temp.id('chat'));select pg_temp.act(1,51,'delete',pg_temp.id('first'));select pg_temp.write(1,52,2,'Please')$$,$$select concat_ws(' | ',pg_temp.chat(1,pg_temp.id('chat')),pg_temp.list(2,'requests'),pg_temp.counts(2),pg_temp.received(2),(select count(*) from public.conversations))$$),
 'waiting 0 / >- >Please | none | 0 0 0 | 0 0 | 1','taken back and written again: it stays with its writer');
select is(pg_temp.after($$select pg_temp.act(2,50,'leave',pg_temp.id('chat'));select pg_temp.act(1,51,'leave',pg_temp.id('chat'));select pg_temp.write(1,52,2,'Please')$$,$$select concat_ws(' | ',pg_temp.list(1,'chats'),pg_temp.list(2,'requests'),pg_temp.counts(2),pg_temp.received(2),(select count(*) from public.conversations))$$),
 'max waiting 0 >Please | none | 0 0 0 | 1 1 | 2','and in a new chat too');
select is(pg_temp.after($$select pg_temp.act(2,50,'leave',pg_temp.id('chat'));select pg_temp.write(2,51,1,'Well then')$$,$$select concat_ws(' | ',pg_temp.chat(1,pg_temp.id('chat')),pg_temp.chat(2,pg_temp.id('chat')))$$),'open 1 / >Hello max Well then | open 1 / Hello max >Well then','who said no may still write, and that is a yes');
select is(pg_temp.after($$select pg_temp.act(1,51,'delete',pg_temp.id('first'))$$,$$select concat_ws(' | ',pg_temp.list(2,'requests'),pg_temp.counts(2),pg_temp.way(1,2))$$),'none | 0 0 0 | as_request chat member','a request that was taken back is not listed');
select is(pg_temp.after($$select pg_temp.act(1,51,'delete',pg_temp.id('first'));select pg_temp.write(2,52,1,'Who are you?')$$,$$select concat_ws(' | ',pg_temp.chat(1,pg_temp.id('chat')),(select count(*) from public.conversations))$$),'open 1 / >- Who are you? | 1','who was asked can still write to that person, and that opens the chat');
-- Nobody says yes to nothing: a request with no message to see isn't there for who was asked, and still is for its writer.
create function pg_temp.hide(p_message uuid,p_author integer) returns void language sql as $$ insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values('message',p_message,1,'hide','spam','x',1,pg_temp.actor(7),pg_temp.member(7),pg_temp.actor(p_author)) $$;
select is(pg_temp.after(q,$$select concat_ws(' | ',pg_temp.said('select pg_temp.chat(2,pg_temp.id(''chat''))'),pg_temp.said('select pg_temp.act(2,53,''accept'',pg_temp.id(''chat''))'),
  pg_temp.said('select pg_temp.send(2,54,pg_temp.letter(pg_temp.to_chat(pg_temp.id(''chat'')),''Yes?''))'),pg_temp.said('select pg_temp.act(2,55,''seen'',pg_temp.id(''chat''),pg_temp.id(''first''))'),pg_temp.chat(1,pg_temp.id('chat')))$$),
 '42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND | waiting 0 / >-','no yes to a request that '||w)
 from (values($$select pg_temp.act(1,51,'delete',pg_temp.id('first'))$$,'was taken back'),($$select pg_temp.hide(pg_temp.id('first'),1)$$,'a moderator hid')) v(q,w);
select is(pg_temp.after($$select pg_temp.act(1,51,'delete',pg_temp.id('first'));select pg_temp.write(1,52,2,'Once more')$$,$$select pg_temp.list(2,'requests')||' | '||(pg_temp.act(2,53,'accept',pg_temp.id('chat'))->>'outcome')$$),'ana request 0 Once more | done','and there is one again with the next message');
select is(pg_temp.after($$select pg_temp.act(1,51,'leave',pg_temp.id('chat'));select pg_temp.write(1,52,2,'Second');select pg_temp.act(2,53,'leave',pg_temp.id('chat'))$$,$$select pg_temp.list(2,'requests')||' | '||pg_temp.list(1,'chats')$$),'none | max waiting 0 >Second','a no given on an older request goes for the newest');
select is(pg_temp.after($$select pg_temp.act(1,51,'leave',pg_temp.id('chat'));select pg_temp.write(1,52,2,'Second');select pg_temp.act(2,53,'no',pg_temp.id('chat'))$$,$$select concat_ws(' | ',pg_temp.act(2,53,'no',pg_temp.id('chat'))->>'replayed',pg_temp.list(2,'requests'),pg_temp.list(1,'chats'))$$),'true | none | max waiting 0 >Second','and so does one that is only for a request');

-- Yes.
select is(pg_temp.act(2,60,'accept',pg_temp.id('chat')),jsonb_build_object('version',1,'operationKey',pg_temp.key(60),'replayed',false,'kind','accept','chatId',pg_temp.id('chat'),'outcome','done'),'max says yes');
select is(pg_temp.act(2,60,'accept',pg_temp.id('chat'))->>'replayed','true','once');
select is(pg_temp.act(2,61,'accept',pg_temp.id('chat'))->>'outcome','unchanged','twice changes nothing');
select is(pg_temp.said($$select pg_temp.act(2,53,'no',pg_temp.id('chat'))$$)||' | '||pg_temp.chat(1,pg_temp.id('chat'))||' | '||pg_temp.chat(2,pg_temp.id('chat')),'PT409 INBOX_ANSWERED | open 0 / >Hello max | open 1 / Hello max','a no that comes after the yes of another device ends nothing');
select is(pg_temp.after($$select pg_temp.act(2,53,'leave',pg_temp.id('chat'))$$,$$select pg_temp.chat(1,pg_temp.id('chat'))$$),'closed 0 / >Hello max','leaving ends it');
select is(pg_temp.list(2,'chats')||' | '||pg_temp.list(2,'requests')||' | '||pg_temp.counts(2),'ana open 1 Hello max | none | 1 0 0','now it counts as unread');
select is(pg_temp.act(2,62,'seen',pg_temp.id('chat'),pg_temp.id('first'))->>'outcome','done','max has seen it');
select is(pg_temp.act(2,62,'seen',pg_temp.id('chat'),pg_temp.id('first')),jsonb_build_object('version',1,'operationKey',pg_temp.key(62),'replayed',false,'kind','seen','chatId',pg_temp.id('chat'),'outcome','unchanged'),'seeing it twice changes nothing');
select is(pg_temp.counts(2)||' | '||pg_temp.chat(1,pg_temp.id('chat')),'0 0 0 | open 0 / >Hello max / seen','and ana learns it');
insert into s_id select 'second',(pg_temp.send(2,63,pg_temp.letter(pg_temp.to_chat(pg_temp.id('chat')),'Hello ana'))->>'messageId')::uuid;
insert into s_id select 'third',(pg_temp.write(1,64,2,'How is the Barolo?')->>'messageId')::uuid;
select is(pg_temp.chat(1,pg_temp.id('chat'))||', '||pg_temp.chat(2,pg_temp.id('chat')),'open 1 / >Hello max Hello ana >How is the Barolo? / seen, open 1 / Hello max >Hello ana How is the Barolo?','both write');
select is(pg_temp.act(2,65,'seen',pg_temp.id('chat'),pg_temp.id('third'))->>'outcome'||' '||(pg_temp.act(2,66,'seen',pg_temp.id('chat'),pg_temp.id('first'))->>'outcome'),'done unchanged','a mark never goes back');
select is(pg_temp.said($$select pg_temp.act(2,66,'seen',pg_temp.id('chat'),pg_temp.key(999))$$),'42501 INBOX_NOT_FOUND','a message of no chat is no mark');
select is((select count(*)::integer from (select t.written_at,lag(t.written_at) over(order by t.written_at) b from public.messages t) x where x.b>=x.written_at),0,'each message is later than the one before');

-- Following is a yes beforehand.
select is(pg_temp.way(1,3)||' | '||(pg_temp.write(1,70,3,'Hello fay')->>'state'),'at_once none member | open','to somebody who follows ana it goes at once');
select is(pg_temp.list(3,'chats')||' | '||pg_temp.counts(3),'ana open 1 Hello fay | 1 0 0','fay has it among her chats');
insert into s_id select 'fay',c.chat_id from public.conversation_members c where c.member_id=pg_temp.member(3);

-- Shapes.
select is(pg_temp.said(format('select pg_temp.send(1,80,%L)',c)),'22023 INBOX_REQUEST_INVALID',w) from (values
 (pg_temp.letter(pg_temp.to_one(2),null),'nothing in it'),(pg_temp.letter(pg_temp.to_one(2),'  '),'only spaces'),(pg_temp.letter(pg_temp.to_one(2),repeat('x',2001)),'too long'),(pg_temp.letter(pg_temp.to_one(2),'a'||chr(7)),'a control character'),
 (pg_temp.letter(pg_temp.to_one(2),'x','{"text":5}'),'a number for words'),(pg_temp.letter(pg_temp.to_one(2),'x','{"more":1}'),'one field too many'),(pg_temp.letter(pg_temp.to_one(2),'x')-'photos','no photos field'),
 (pg_temp.letter(pg_temp.to_one(2),'x','{"photos":null}'),'null for photos'),(pg_temp.letter(pg_temp.to_one(2),'x','{"photos":[1,2,3,4,5]}'),'five photos'),(pg_temp.letter(pg_temp.to_one(2),'x','{"wine":"x"}'),'a word for a wine'),
 (pg_temp.letter(pg_temp.to_one(2),'x','{"wine":{"wineId":"x","editionId":null}}'),'a wine without an id'),(pg_temp.letter(pg_temp.to_one(2),'x','{"wine":{"wineId":"f2163000-0000-4000-8000-000000000001"}}'),'a wine without its vintage field'),
 (pg_temp.letter('"x"','x'),'a word for whom'),(pg_temp.letter('null','x'),'nobody'),(pg_temp.letter('{"kind":"member"}','x'),'a member without an id'),(pg_temp.letter(pg_temp.to_one(2)-'from','x'),'nobody it is from'),(pg_temp.letter(pg_temp.to_one(2)||'{"from":null}','x'),'null for whom it is from'),(pg_temp.letter('{"kind":"club","clubId":"x"}','x'),'a club'),
 (pg_temp.letter(pg_temp.to_one(2)||'{"chatId":"x"}','x'),'both a member and a chat'),(pg_temp.letter(pg_temp.to_one(2),'x','{"kind":"leave"}'),'another kind'),('[]'::jsonb,'no object'),(null,'nothing')) v(c,w);
select is(pg_temp.said(format('select pg_temp.as_user(1);select public.%s(pg_temp.key(80),%L)',f,c)),'22023 INBOX_REQUEST_INVALID',f||' '||coalesce(c::text,'null'))
 from unnest(array['accept_chat','leave_chat','delete_message','mark_chat_seen']) f,unnest(array[null,'[]','{}','{"kind":"send"}','{"kind":"accept","chatId":"x"}','{"kind":"leave","chatId":7,"onlyRequest":true}','{"kind":"leave","chatId":"f2163000-0000-4000-8000-000000000001"}','{"kind":"leave","chatId":"f2163000-0000-4000-8000-000000000001","onlyRequest":null}','{"kind":"leave","chatId":"f2163000-0000-4000-8000-000000000001","onlyRequest":"true"}','{"kind":"delete","messageId":null}','{"kind":"seen","chatId":"f2163000-0000-4000-8000-000000000001"}','{"kind":"leave","chatId":"f2163000-0000-4000-8000-000000000001","onlyRequest":true,"more":1}']::jsonb[]) c;
select is(pg_temp.said($$select public.send_message(null,pg_temp.letter(pg_temp.to_one(2),'x'))$$),'22023 INBOX_REQUEST_INVALID','no key');
select is(pg_temp.said(format('select pg_temp.as_user(1);select public.%s(%L)',f,c)),'22023 INBOX_REQUEST_INVALID',f||' '||c) from unnest(array['read_my_chats','read_my_requests','read_received_messages','read_my_messages']) f,
 unnest(array['x','','2026-13-40T00:00:00.000000Z f2163000-0000-4000-8000-000000000001','2026-01-01T00:00:00Z f2163000-0000-4000-8000-000000000001']) c;
select is(pg_temp.said($$select pg_temp.write(1,80,1,'Me')$$)||', '||pg_temp.said('select pg_temp.way(1,1)'),'22023 INBOX_SELF, 42501 INBOX_NOT_FOUND','nobody writes to themselves');

-- Somebody who is not in a chat finds nothing in it, and no more than with an id that never was.
create function pg_temp.probe(who integer,p_chat uuid,p_message uuid) returns text language sql as $$
 select string_agg(pg_temp.said(q),', ' order by o) from unnest(array[
  format('select pg_temp.chat(%s,%L)',who,p_chat),format('select pg_temp.send(%s,90,pg_temp.letter(pg_temp.to_chat(%L),''x''))',who,p_chat),format('select pg_temp.act(%s,90,''accept'',%L)',who,p_chat),
  format('select pg_temp.act(%s,90,''leave'',%L)',who,p_chat),format('select pg_temp.act(%s,90,''seen'',%L,%L)',who,p_chat,p_message),format('select pg_temp.act(%s,90,''delete'',%L)',who,p_message),
  format('select pg_temp.report(%s,90,%L)',who,p_message),format('select 1/(1-member_internal.can_see(pg_temp.actor(%s),''message'',%L)::integer)',who,p_message)]) with ordinality x(q,o) $$;
select is(pg_temp.probe(i,pg_temp.id('chat'),pg_temp.id('first')),pg_temp.probe(i,pg_temp.key(901),pg_temp.key(902)),w||' reads the ids of others like ids that are not there') from (values(8,'a member'),(3,'a follower'),(7,'a moderator'),(4,'a blocked person'),(6,'an old age answer'),(9,'who has not joined'),(null,'nobody')) v(i,w);
select is(pg_temp.probe(8,pg_temp.id('chat'),pg_temp.id('first')),concat_ws(', ',n,n,n,n,n,n,'42501 SAFETY_NOT_FOUND','ok'),'which is a no each time') from (select '42501 INBOX_NOT_FOUND' n) x;
select is(pg_temp.said($$select pg_temp.act(2,90,'delete',pg_temp.id('first'))$$),'42501 INBOX_NOT_FOUND','the other person can''t delete it');
select is(pg_temp.list(8,'chats')||' '||pg_temp.list(8,'requests')||' '||pg_temp.received(8)||' '||pg_temp.counts(8),'none none 0 0 0 0 0','and has nothing');

-- Who may write at all.
select is(pg_temp.said(format('select pg_temp.write(%s,95,%s,''x'')',coalesce(i::text,'null'),t)),a,w) from (values
 (null,2,'42501 SETUP_AUTH_REQUIRED','nobody'),(9,2,'42501 PEOPLE_NOT_JOINED','who has not joined'),(6,2,'42501 PEOPLE_AGE_NEEDED','an old age answer'),(4,1,'42501 INBOX_NOT_FOUND','who is blocked'),(1,4,'42501 INBOX_NOT_FOUND','and who blocked')) v(i,t,a,w);
select is(pg_temp.said($$select pg_temp.send(1,95,pg_temp.letter(pg_temp.to_one(2)||jsonb_build_object('memberId',pg_temp.key(903)),'x'))$$),'42501 INBOX_NOT_FOUND','a member id that is not there');
select is(pg_temp.said(format('select pg_temp.%s',q)),a,q) from (values('list(null,''chats'')','42501 SETUP_AUTH_REQUIRED'),('counts(null)','42501 SETUP_AUTH_REQUIRED'),('list(9,''chats'')','42501 PEOPLE_NOT_JOINED'),('counts(9)','42501 PEOPLE_NOT_JOINED'),
 ('list(6,''requests'')','42501 PEOPLE_AGE_NEEDED'),('counts(6)','42501 PEOPLE_AGE_NEEDED'),('received(6)','42501 PEOPLE_AGE_NEEDED'),('way(6,1)','42501 PEOPLE_AGE_NEEDED'),('way(1,4)','42501 INBOX_NOT_FOUND'),('way(4,1)','42501 INBOX_NOT_FOUND')) v(q,a);
select is(pg_temp.after(format('insert into member_internal.allowance_uses(actor_id,action) select pg_temp.actor(1),%L from generate_series(1,%s)',a,n),format('select pg_temp.said(%L)',q)),'54000 SAFETY_SLOW_DOWN',a||' has its limit') from (values
 ('message',300,'select pg_temp.write(1,96,2,''x'')'),('message_request',20,'select pg_temp.write(1,96,5,''x'')')) v(a,n,q);
select is(pg_temp.after($$insert into member_internal.allowance_uses(actor_id,action) select pg_temp.actor(1),'message_request' from generate_series(1,20)$$,$$select pg_temp.write(1,96,2,'x')->>'state'$$),'open','no more requests, but the chats go on');
-- Nor does a spent allowance tell who has blocked the writer: whoever can't be written to is like nobody, before it is counted.
select is(pg_temp.after(format($$insert into member_internal.allowance_uses(actor_id,action) select pg_temp.actor(1),'message_request' from generate_series(1,20);%s$$,first),format('select pg_temp.said(%L)',q)),a,'with no requests left, '||w) from (values
 ('select 1','select pg_temp.write(1,96,5,''x'')','54000 SAFETY_SLOW_DOWN','a member who can be written to'),
 ('select 1','select pg_temp.send(1,96,pg_temp.letter(pg_temp.to_one(2)||jsonb_build_object(''memberId'',pg_temp.key(903)),''x''))','42501 INBOX_NOT_FOUND','a member id that is not there'),
 ('update public.member_profiles set audience=''only_me'' where member_id=pg_temp.member(5)','select pg_temp.write(1,96,5,''x'')','42501 INBOX_NOT_FOUND','a private member'),
 ('update public.member_profiles set audience=''only_me'' where member_id=pg_temp.member(5);select pg_temp.block(5,195,''block'',1)','select pg_temp.write(1,96,5,''x'')','42501 INBOX_NOT_FOUND','a private member who blocked the writer'),
 ('insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id) values(''member_profile'',pg_temp.member(5),1,''hide'',''spam'',''x'',1,pg_temp.actor(7),pg_temp.member(7),pg_temp.actor(5))',
  'select pg_temp.write(1,96,5,''x'')','42501 INBOX_NOT_FOUND','a member whose name is hidden')) v(first,q,a,w);
-- Suspended: reads, leaves, says no and deletes, and writes or accepts nothing.
insert into s_id select 'held',(pg_temp.write(5,97,10,'Hello dan')->>'chatId')::uuid;
insert into s_id select 'held_first',t.message_id from public.messages t where t.chat_id=pg_temp.id('held');
create function pg_temp.suspend(i integer) returns void language sql as $$ insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,until,moderator_actor_id,moderator_member_id,author_actor_id)
 values('member_profile',pg_temp.member(i),1,'suspend','spam','x',1,now()+interval '7 days',pg_temp.actor(7),pg_temp.member(7),pg_temp.actor(i)) $$;
select is(pg_temp.after('select pg_temp.suspend(10)',$$select concat_ws(' | ',pg_temp.list(10,'requests'),pg_temp.said('select pg_temp.act(10,98,''accept'',pg_temp.id(''held''))'),pg_temp.said('select pg_temp.write(10,98,5,''x'')'),pg_temp.act(10,98,'leave',pg_temp.id('held'))->>'outcome')$$),
 'cleo request 0 Hello dan | 42501 SAFETY_SUSPENDED | 42501 SAFETY_SUSPENDED | done','a suspended person reads and says no');
-- Whoever may not write learns nothing about anybody else: one answer for a person who is there, one who blocked them, one who doesn't exist, and any chat.
create function pg_temp.writes(who integer) returns text[] language sql as $$ select array[format('select pg_temp.send(%s,196,pg_temp.letter(pg_temp.to_one(1,%s)||jsonb_build_object(''memberId'',pg_temp.key(903)),''x''))',who,who),
 format('select pg_temp.write(%s,196,1,''x'')',who)] $$;
create function pg_temp.accepts(who integer) returns text[] language sql as $$ select array_agg(format('select pg_temp.act(%s,196,''accept'',%s)',who,id)) from unnest(array['pg_temp.id(''held'')','pg_temp.id(''chat'')','pg_temp.key(903)']) id $$;
create function pg_temp.answers(q text[]) returns text language sql as $$ select string_agg(distinct pg_temp.said(one),', ') from unnest(q) one $$;
select is(pg_temp.after(v.first,'select pg_temp.answers(pg_temp.writes(10))'),v.a,'who may write hears the difference, '||v.w) from (values('select 1','42501 INBOX_NOT_FOUND, ok','so these rows would show it'),
 ('select pg_temp.block(1,195,''block'',10)','42501 INBOX_NOT_FOUND','and a block is like nobody')) v(first,a,w);
select is(pg_temp.after(b.first||v.first,format('select pg_temp.answers(pg_temp.writes(%s)%s)',v.i,case when v.a<>'42501 SAFETY_NOT_OPEN' then format('||pg_temp.accepts(%s)',v.i) end)),v.a,'one answer to everything'||b.w||': '||v.a)
 from (values('select 1',6,'42501 PEOPLE_AGE_NEEDED'),('select pg_temp.suspend(10)',10,'42501 SAFETY_SUSPENDED'),('update public.surface_switches set is_on=false where kind=''message''',10,'42501 SAFETY_NOT_OPEN'),
  ('select pg_temp.as_user(10);select public.set_member_consent(pg_temp.key(99),false,''membership-test-1'')',10,'42501 PEOPLE_CONSENT_NEEDED')) v(first,i,a)
 cross join lateral (values('',''),(format('select pg_temp.block(1,195,''block'',%s);',v.i),', also from one who blocked them')) b(first,w);
select is(pg_temp.after('select pg_temp.suspend(5)',$$select pg_temp.act(5,98,'delete',pg_temp.id('held_first'))->>'outcome'$$),'done','and deletes what they wrote');
select is(pg_temp.after($$select pg_temp.as_user(5);select public.set_member_consent(pg_temp.key(99),false,'membership-test-1')$$,$$select concat_ws(' | ',pg_temp.said('select pg_temp.write(5,98,2,''x'')'),pg_temp.act(5,98,'leave',pg_temp.id('held'))->>'outcome',pg_temp.act(5,197,'delete',pg_temp.id('held_first'))->>'outcome')$$),'42501 PEOPLE_CONSENT_NEEDED | done | done','so does who withdrew consent');
select is(pg_temp.after($$insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(5),'age-0','US','local-synthetic')$$,$$select concat_ws(' | ',pg_temp.act(5,98,'leave',pg_temp.id('held'))->>'outcome',pg_temp.act(5,197,'delete',pg_temp.id('held_first'))->>'outcome')$$),'done | done','and an old age answer');
select is(pg_temp.after($$update public.surface_switches set is_on=false where kind='message'$$,$$select concat_ws(' | ',pg_temp.chat(1,pg_temp.id('chat')),pg_temp.said('select pg_temp.write(1,98,2,''x'')'),pg_temp.act(1,98,'delete',pg_temp.id('third'))->>'outcome',pg_temp.act(2,98,'leave',pg_temp.id('chat'))->>'outcome')$$),
 'open 1 / >Hello max Hello ana >How is the Barolo? / seen | 42501 SAFETY_NOT_OPEN | done | done','switched off again: read, delete and leave, but not write');

-- Photos and a wine, for both of them and nobody else.
create function pg_temp.pictures(p integer[]) returns jsonb language sql as $$ select jsonb_build_object('photos',(select jsonb_agg(jsonb_build_object('mediaId',pg_temp.photo(n),'description','Photo '||n) order by o) from unnest(p) with ordinality x(n,o))) $$;
insert into s_id select 'pictures',(pg_temp.send(1,100,pg_temp.letter(pg_temp.to_one(2),null,pg_temp.pictures(array[2,1])))->>'messageId')::uuid;
create function pg_temp.shown(who integer,p_message uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return (select m from jsonb_array_elements(public.read_chat(pg_temp.id('chat'),null)->'messages') m where m->>'messageId'=p_message::text);end $$;
select is(pg_temp.shown(2,pg_temp.id('pictures'))-'at',jsonb_build_object('messageId',pg_temp.id('pictures'),'mine',false,'state','shown','text',null,'wine',null,'photos',
 jsonb_build_array(jsonb_build_object('mediaId',pg_temp.photo(2),'description','Photo 2','width',640,'height',480),jsonb_build_object('mediaId',pg_temp.photo(1),'description','Photo 1','width',640,'height',480))),'two photos in their order');
select is(pg_temp.said($$select pg_temp.send(1,101,pg_temp.letter(pg_temp.to_one(2),'x',pg_temp.pictures(array[9])))$$),'42501 MEDIA_NOT_FOUND','not somebody else''s photo');
select is((select count(*)::integer from public.messages t where t.text='x'),0,'and then nothing is sent');
select is(pg_temp.after($$select pg_temp.act(1,102,'delete',pg_temp.id('pictures'))$$,$$select concat_ws(' ',pg_temp.shown(2,pg_temp.id('pictures'))->>'state',(select count(*) from public.member_media_uses u where u.kind='message'),(select count(*) from public.member_media m where m.media_id in (pg_temp.photo(1),pg_temp.photo(2)) and m.deleted_at is not null))$$),'removed 0 2','a deleted message takes its photos with it');
update public.surface_switches set is_on=true where kind='wine_page';
insert into s_id select 'wine',(public.add_wine_page(pg_temp.key(103),'{"kind":"add_wine","wine":{"producer":"Zz Suite Estate","name":"Hill Red","style":"red","country":null,"region":null,"grapes":[]},"vintage":2019,"notThese":[]}')#>>'{result,wine,wineId}')::uuid from pg_temp.as_user(1);
insert into s_id select 'edition',e.edition_id from public.wine_page_editions e where e.wine_id=pg_temp.id('wine');
insert into s_id select 'bottle',(pg_temp.send(1,104,pg_temp.letter(pg_temp.to_one(2),'This one',jsonb_build_object('wine',jsonb_build_object('wineId',pg_temp.id('wine'),'editionId',pg_temp.id('edition')))))->>'messageId')::uuid;
select is(pg_temp.shown(2,pg_temp.id('bottle'))->'wine',jsonb_build_object('wineId',pg_temp.id('wine'),'editionId',pg_temp.id('edition'),'producer','Zz Suite Estate','name','Hill Red','vintage',2019,'style','red'),'a wine with its name');
select is(pg_temp.said($$select pg_temp.send(1,105,pg_temp.letter(pg_temp.to_one(2),'x','{"wine":{"wineId":"f2163000-0000-4000-8000-000000000001","editionId":null}}'))$$),'42501 INBOX_WINE_NOT_FOUND','a wine that is not there');

-- Blocks.
create function pg_temp.both(p text) returns text language sql as $$ select pg_temp.after(p,$q$select concat_ws(' | ',pg_temp.list(1,'chats') like '%max%',pg_temp.list(2,'chats'),pg_temp.said('select pg_temp.chat(1,pg_temp.id(''chat''))'),pg_temp.said('select pg_temp.chat(2,pg_temp.id(''chat''))'),
 pg_temp.said('select pg_temp.write(1,110,2,''x'')'),pg_temp.said('select pg_temp.send(1,110,pg_temp.letter(pg_temp.to_chat(pg_temp.id(''chat'')),''x''))'),pg_temp.said('select pg_temp.act(2,110,''seen'',pg_temp.id(''chat''),pg_temp.id(''third''))'),pg_temp.received(1),pg_temp.received(2))$q$) $$;
select is(pg_temp.both(q),'f | none | 42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND | 1 1 | 4 4',w) from (values
 ($$select pg_temp.block(1,111,'block',2)$$,'a block closes the chat for both'),($$select pg_temp.block(2,111,'block',1)$$,'whoever blocked')) v(q,w);
select is(pg_temp.after($$select pg_temp.block(2,111,'block',1)$$,$$select concat_ws(' | ',pg_temp.write(1,64,2,'How is the Barolo?')->>'replayed',pg_temp.act(1,112,'delete',pg_temp.id('third'))->>'outcome',pg_temp.act(1,113,'leave',pg_temp.id('chat'))->>'outcome')$$),'true | done | done','a message sent before the block is answered as before, and delete and leave still work');
select is(pg_temp.after($$select pg_temp.block(2,111,'block',1);select pg_temp.block(2,112,'unblock',1)$$,$$select pg_temp.chat(2,pg_temp.id('chat')) like 'open 2 / Hello max%'$$),'true','after an unblock it is back');
select is(pg_temp.after($$select pg_temp.block(2,111,'mute',1);select pg_temp.write(1,112,2,'Still there?')$$,$$select concat_ws(' | ',pg_temp.counts(2),split_part(pg_temp.chat(2,pg_temp.id('chat')),' /',1),pg_temp.write(2,113,1,'Yes')->>'state')$$),'0 0 0 | open 0 | open','a muted person''s messages count nowhere, and the chat goes on');

-- Leaving.
select is(pg_temp.after($$select pg_temp.act(2,120,'leave',pg_temp.id('chat'))$$,$$select concat_ws(' | ',split_part(pg_temp.chat(1,pg_temp.id('chat')),' /',1),pg_temp.said('select pg_temp.chat(2,pg_temp.id(''chat''))'),pg_temp.said('select pg_temp.send(1,121,pg_temp.letter(pg_temp.to_chat(pg_temp.id(''chat'')),''x''))'),pg_temp.said('select pg_temp.send(2,121,pg_temp.letter(pg_temp.to_chat(pg_temp.id(''chat'')),''x''))'),pg_temp.way(1,2),pg_temp.act(2,122,'leave',pg_temp.id('chat'))->>'outcome')$$),
 'closed 1 | 42501 INBOX_NOT_FOUND | PT409 INBOX_CLOSED | 42501 INBOX_NOT_FOUND | as_request none member | unchanged','who stays can read it and write only a new request');
select is(pg_temp.after($$select pg_temp.act(2,120,'leave',pg_temp.id('chat'));select pg_temp.write(1,121,2,'Once more')$$,$$select concat_ws(' | ',(select count(*) from public.conversation_members m where m.member_id=pg_temp.member(2) and m.other_id=pg_temp.member(1)),pg_temp.list(2,'requests'),pg_temp.received(2),pg_temp.received(1))$$),
 '2 | ana request 0 Once more | 4 4 | 0 0','the next one is a new request, and the old one stays gone for who left');
select is(pg_temp.after($$select pg_temp.act(3,120,'leave',pg_temp.id('fay'))$$,'select pg_temp.way(1,3)'),'as_request none member','after leaving, a follower is asked again');

-- Withdrawn consent, an account that is off, and a profile that closes.
select is(pg_temp.after($$select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(130),false,'membership-test-1')$$,$$select concat_ws(' | ',pg_temp.list(2,'chats'),pg_temp.chat(2,pg_temp.id('chat')),pg_temp.said('select pg_temp.write(2,131,1,''x'')'),pg_temp.received(2),pg_temp.counts(2))$$),
 '[hidden] closed 0 >Hello ana | closed 0 / >Hello ana | 42501 INBOX_NOT_FOUND | 4 4 | 0 0 0','who withdrew consent is not read');
select is(pg_temp.after('update public.actors set disabled_at=now() where id=pg_temp.actor(1)',$$select concat_ws(' | ',split_part(pg_temp.chat(2,pg_temp.id('chat')),' /',1),pg_temp.said('select pg_temp.write(2,131,1,''x'')'),pg_temp.said('select pg_temp.list(1,''chats'')'),pg_temp.said('select pg_temp.as_user(1);select public.read_my_messages(null)'))$$),
 'closed 2 | 42501 INBOX_NOT_FOUND | 42501 SETUP_ACTOR_DISABLED | 42501 SETUP_ACTOR_DISABLED','an account that is turned off');
create function pg_temp.close(i integer,k integer) returns void language sql as $$ select pg_temp.as_user(i);select public.close_membership(pg_temp.key(k)); $$;
select is(pg_temp.after('select pg_temp.close(1,132)',$$select concat_ws(' | ',pg_temp.list(2,'chats') like '%closed 0%',pg_temp.chat(2,pg_temp.id('chat')) like 'closed 0 / Hello max >Hello ana How is the Barolo?%',pg_temp.said('select pg_temp.write(2,133,1,''x'')'),(select bool_and(m.left_at is not null) from public.conversation_members m where m.member_id=pg_temp.member(1)),pg_temp.counts(2))$$),
 't | t | 42501 INBOX_NOT_FOUND | t | 0 0 0','a closed profile has left, and what it wrote stays');
select is(pg_temp.after($$select pg_temp.block(2,132,'block',1);select pg_temp.close(1,133)$$,$$select pg_temp.list(2,'chats')||' | '||pg_temp.received(2)$$),'none | 4 0','with a block, the other has left it too');
-- A closed profile takes its keys along. A message that went off from it goes out no more from the next one, under any key.
select pg_temp.as_user(3);
select is((public.read_chat_with(pg_temp.member(1))->>'from')::uuid,pg_temp.member(3),'the page of a first message knows whom it is from');
select is(pg_temp.said(format('select pg_temp.send(1,136,%L)',pg_temp.letter(pg_temp.to_one(2,3),'x'))),'PT409 INBOX_PROFILE_CHANGED','nobody writes from somebody else''s profile');
select is(pg_temp.after($$select pg_temp.follow(10,11);select pg_temp.write(11,137,10,'Hello from eva');select pg_temp.close(11,138);select pg_temp.join_as(11,139,'eva_again')$$,
 $$select concat_ws(' | ',pg_temp.said('select pg_temp.write(11,137,10,''Hello from eva'')'),pg_temp.said('select pg_temp.write(11,140,10,''Hello from eva'')'),pg_temp.list(10,'chats'),(select count(*) from public.messages t where t.text='Hello from eva'))$$),
 'PT409 INBOX_PROFILE_CHANGED | PT409 INBOX_PROFILE_CHANGED | [former] closed 0 Hello from eva | 1','the same try after closing and joining again');
select is(pg_temp.after('select pg_temp.close(1,132)',$$select pg_temp.list(3,'chats')||' | '||pg_temp.said('select pg_temp.join_as(1,134,''ana_again'')')||' | '||pg_temp.list(1,'chats')||' | '||jsonb_array_length(public.read_my_messages(null)->'messages')$$),'[former] closed 0 Hello fay | ok | none | 5','joining again brings none back, but the record of what was written');
select is(pg_temp.after('delete from auth.users where id=pg_temp.account(1)',$$select split_part(pg_temp.chat(2,pg_temp.id('chat')),' /',1)||' | '||pg_temp.said('select pg_temp.write(2,133,1,''x'')')$$),'closed 0 | 42501 INBOX_NOT_FOUND','so does an account that is deleted');
select is(pg_temp.after('select pg_temp.close(5,132)',$$select pg_temp.list(10,'requests')||' | '||pg_temp.counts(10)||' | '||pg_temp.received(10)$$),'none | 0 0 0 | 1 0','a request of a closed profile is gone, but can be reported');

-- can_see and could_open of ana's first message, for ana and for max.
create function pg_temp.opens() returns text language sql as $$ select string_agg(case when a then 'y' else 'n' end,'' order by o) from unnest(array[member_internal.can_see(pg_temp.actor(1),'message',pg_temp.id('first')),member_internal.can_see(pg_temp.actor(2),'message',pg_temp.id('first')),
 member_internal.could_open(pg_temp.actor(1),'message',pg_temp.id('first')),member_internal.could_open(pg_temp.actor(2),'message',pg_temp.id('first')),
 member_internal.can_see(pg_temp.actor(8),'message',pg_temp.id('first')) or member_internal.could_open(pg_temp.actor(8),'message',pg_temp.id('first')) or member_internal.can_see(pg_temp.actor(7),'message',pg_temp.id('first')) or member_internal.could_open(pg_temp.actor(7),'message',pg_temp.id('first'))
  or member_internal.can_see(null,'message',pg_temp.id('first')) or member_internal.could_open(null,'message',pg_temp.id('first'))]) with ordinality x(a,o) $$;
select is(pg_temp.after(q,'select pg_temp.opens()'),a,w) from (values
 ('select 1','yyyyn','both people, and no one else'),($$select pg_temp.hide(pg_temp.id('first'),1)$$,'nnnnn','hidden by a moderator'),($$select pg_temp.act(1,140,'delete',pg_temp.id('first'))$$,'nnnnn','deleted'),
 ($$select pg_temp.act(2,140,'leave',pg_temp.id('chat'))$$,'ynyyn','max left'),($$select pg_temp.act(1,140,'leave',pg_temp.id('chat'))$$,'nyyyn','ana left'),($$select pg_temp.block(2,140,'block',1)$$,'nnyyn','blocked'),
 ($$select pg_temp.as_user(1);select public.set_member_consent(pg_temp.key(140),false,'membership-test-1')$$,'ynyyn','ana withdrew consent'),('select pg_temp.close(1,140)','nyyyn','ana''s profile closed'),
 ($$select pg_temp.close(2,140);select pg_temp.join_as(2,141,'max_again')$$,'ynyyn','max closed and joined again, and may still report it'),
 ($$insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(2),'age-0','US','local-synthetic')$$,'ynyyn','an old age answer of max')) v(q,a,w);
select is(pg_temp.after($$select pg_temp.hide(pg_temp.id('first'),1)$$,$$select pg_temp.chat(1,pg_temp.id('chat')) like '%/ >- Hello ana%' and pg_temp.chat(2,pg_temp.id('chat')) like '%/ - >Hello ana%'$$),'true','a hidden message shows its place to both, and nothing else');

-- Reports and the desk.
select is(pg_temp.said($$select pg_temp.as_user(7);select public.read_case('message',pg_temp.id('first'),null)$$)<>'ok',true,'a moderator opens no message that nobody reported');
select is(pg_temp.said($$select pg_temp.report(1,150,pg_temp.id('first'))$$)<>'ok',true,'nobody reports their own');
select is(pg_temp.after(q,$$select pg_temp.said('select pg_temp.report(2,151,pg_temp.id(''first''))')$$),a,w) from (values
 ('select 1','ok','max reports it'),($$select pg_temp.block(1,152,'block',2)$$,'ok','also after ana blocked him'),($$select pg_temp.act(2,152,'leave',pg_temp.id('chat'))$$,'ok','after he left'),('select pg_temp.close(1,152)','ok','after her profile closed'),
 ($$select pg_temp.act(1,152,'delete',pg_temp.id('first'))$$,'42501 SAFETY_NOT_FOUND','but not once it is deleted')) v(q,a,w);
select is(pg_temp.after($$select pg_temp.act(5,151,'leave',pg_temp.id('held'));select pg_temp.act(10,152,'leave',pg_temp.id('held'));select pg_temp.write(5,153,10,'Unseen')$$,$$select pg_temp.said(format('select pg_temp.report(10,154,%L)',(select t.message_id from public.messages t where t.text='Unseen')))$$),'42501 SAFETY_NOT_FOUND','what was sent after a no was never shown, so there is nothing to report');
select pg_temp.report(2,155,pg_temp.id('bottle'));
select is((select r.item_text||'/'||(r.author_actor_id=pg_temp.actor(1))||'/'||r.shared from public.content_reports r where r.kind='message'),E'This one\nZz Suite Estate Hill Red 2019/true/false','the report keeps the words and the wine');
select pg_temp.report(2,156,pg_temp.id('pictures'));
select is((select r.item_text||'/'||jsonb_array_length(r.photos) from public.content_reports r where r.item_id=pg_temp.id('pictures')),'/2','or the photos, with an empty text');
select is(pg_temp.said($$select pg_temp.as_user(7);select public.read_case('message',pg_temp.id('bottle'),null)$$),'ok','now a moderator opens that one');
select is(member_internal.can_see(pg_temp.actor(7),'message',pg_temp.id('bottle')),false,'by the case, and not as a reader');
select is(pg_temp.said($$select pg_temp.as_user(7);select public.read_case('message',pg_temp.id('first'),null)$$)<>'ok',true,'and no other of the same chat');
select is(pg_temp.said($$select pg_temp.as_user(8);select public.read_case('message',pg_temp.id('bottle'),null)$$)<>'ok',true,'nobody else does');
select is(pg_temp.after('insert into public.moderator_grants(actor_id) select pg_temp.actor(i) from (values(1),(2)) v(i)',$$select member_internal.is_party(pg_temp.actor(1),'message',pg_temp.id('bottle'))||' '||member_internal.is_party(pg_temp.actor(2),'message',pg_temp.id('bottle'))||' '||member_internal.is_party(pg_temp.actor(7),'message',pg_temp.id('bottle'))
 ||' '||(pg_temp.said('select pg_temp.as_user(2);select public.read_case(''message'',pg_temp.id(''bottle''),null)')='ok')$$),'true true false false','a moderator who is in the chat leaves it to another');
select is(pg_temp.after($$select pg_temp.as_user(7);select public.decide_case(pg_temp.key(157),'message',pg_temp.id('bottle'),'hide','spam',null,'Judged',c.reports,c.decisions,c.suspensions) from member_internal.case_facts('message',pg_temp.id('bottle')) c$$,$$select concat_ws(' ',pg_temp.shown(1,pg_temp.id('bottle'))->>'state',pg_temp.shown(2,pg_temp.id('bottle'))->>'state',pg_temp.shown(2,pg_temp.id('bottle')) ? 'text')$$),'removed removed f','hidden by a decision, for both');

-- Records: one's own words only.
create function pg_temp.own(who integer) returns text language plpgsql as $$ begin perform pg_temp.as_user(who);
 return (select coalesce(string_agg(coalesce(m->>'text','()'),' ' order by o),'none') from jsonb_array_elements(public.read_my_messages(null)->'messages') with ordinality x(m,o));end $$;
select is(pg_temp.own(1),'Hello max How is the Barolo? Hello fay () This one','ana''s own words, oldest first');
select is(pg_temp.own(9),'none','none for who never joined');
select is(pg_temp.said($$select pg_temp.as_user(null);select public.read_my_messages(null)$$),'42501 SETUP_AUTH_REQUIRED','and nobody signed out');

-- Names of a private person: a request doesn't show how their profile goes on.
select pg_temp.write(11,160,12,'Hello gil');
update public.member_profiles set audience='only_me' where member_id=pg_temp.member(12);
select is(pg_temp.list(11,'chats'),'[hidden] waiting 0 >Hello gil','a waiting request to a profile that turned private');

-- Pages of fifty, in chats and messages.
with c as (insert into public.conversations(at) select now()+n*interval '1 second' from generate_series(1,1) n returning chat_id),
 s as (insert into public.conversation_members(chat_id,member_id,other_id,joined) select c.chat_id,pg_temp.member(a),pg_temp.member(b),true from c,(values(12,13),(13,12)) v(a,b) returning chat_id)
 insert into s_id select distinct 'long',chat_id from s;
insert into public.messages(chat_id,writer_id,text,written_at) select pg_temp.id('long'),pg_temp.member(case when n%2=0 then 12 else 13 end),'m'||n,now()+n*interval '1 microsecond' from generate_series(1,120) n;
create function pg_temp.walk() returns text language plpgsql as $$
declare j jsonb;place text;pages integer:=0;ids text[]:='{}';
begin perform pg_temp.as_user(12);
 loop j:=public.read_chat(pg_temp.id('long'),place);pages:=pages+1;ids:=(select array_agg(m->>'text' order by o) from jsonb_array_elements(j->'messages') with ordinality x(m,o))||ids;place:=j->>'next';exit when place is null or pages>9;end loop;
 return pages||' '||cardinality(ids)||' '||(ids=(select array_agg('m'||n order by n) from generate_series(1,120) n));end $$;
select is(pg_temp.walk(),'3 120 true','a long chat in three pages, nothing twice');
select is(split_part(pg_temp.chat(12,pg_temp.id('long')),' /',1),'open 60','sixty unread');
create function pg_temp.walk_mine() returns text language plpgsql as $$
declare j jsonb;place text;pages integer:=0;ids text[]:='{}';
begin perform pg_temp.as_user(12);
 loop j:=public.read_my_messages(place);pages:=pages+1;ids:=ids||(select array_agg(m->>'text' order by o) from jsonb_array_elements(j->'messages') with ordinality x(m,o));place:=j->>'next';exit when place is null or pages>9;end loop;
 return pages||' '||cardinality(ids)||' '||(select count(distinct x) from unnest(ids) x);end $$;
select is(pg_temp.walk_mine(),'2 60 60','the records too');

-- Order of the locks and checks, which one session can't show.
select is((select p.prosrc ~ 'writer_profile.*replay.*assert_standing.*surface_switches.*can_reach.*hold_pair.*can_reach.*next_with.*profile_access.*assert_can_act.*insert into public.conversations.*insert into public.messages.*attach_media.*remember' from pg_proc p where p.oid='public.send_message(uuid,jsonb)'::regprocedure),true,'a message asks before it waits and again under the locks');
select is((select p.prosrc ~ 'for share.*lock_pair.*for update' from pg_proc p where p.proname='hold_pair'),true,'one''s profile, the pair, then the chats');

-- To delete and to leave, once without an undo: the down file finds an answer of each.
select is(pg_temp.act(12,980,'delete',(select m.message_id from public.messages m where m.chat_id=pg_temp.id('long') and m.writer_id=pg_temp.member(12) limit 1))->>'kind','delete','one message is taken back');
select is(pg_temp.act(12,981,'leave',pg_temp.id('long'))->>'kind','leave','and its writer leaves');

-- The down file. First nothing is there, then each reason alone.
-- Every side has its other side: the key that waits for the end of a transaction is asked here.
set constraints all immediate;
set local session_replication_role=replica;
truncate public.listing_offers,public.listing_enquiries,public.page_chats,public.messages,public.conversation_members,public.room_marks,public.club_rooms,public.conversations;
delete from public.moderation_actions where kind='message';
delete from public.content_reports where kind='message';
select lives_ok($down$do $$begin
 if exists(select 1 from public.conversations) or exists(select 1 from public.content_reports where kind='message') then raise exception using errcode='55000',message='CONVERSATIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with nothing left it may go');
insert into public.conversations(at) values(now());
select throws_ok($down$do $$begin
 if exists(select 1 from public.conversations) or exists(select 1 from public.content_reports where kind='message') then raise exception using errcode='55000',message='CONVERSATIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','CONVERSATIONS_DOWN_REQUIRES_NO_ROWS','only a chat');
delete from public.conversations;
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('message',pg_temp.key(998),1,pg_temp.actor(10),pg_temp.actor(12),pg_temp.member(12),false,'spam','x','[]','{}',repeat('0',64));
select throws_ok($down$do $$begin
 if exists(select 1 from public.conversations) or exists(select 1 from public.content_reports where kind='message') then raise exception using errcode='55000',message='CONVERSATIONS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','CONVERSATIONS_DOWN_REQUIRES_NO_ROWS','only a report of a message');
set local session_replication_role=origin;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('send_message','accept_chat','leave_chat','delete_message')),4,'an answer of each kind is there');
delete from member_internal.requests where kind in ('send_message','accept_chat','leave_chat','delete_message');
select is((select count(*)::integer from member_internal.requests r where r.kind in ('send_message','accept_chat','leave_chat','delete_message')),0,'and none after the down file');
select * from finish();
