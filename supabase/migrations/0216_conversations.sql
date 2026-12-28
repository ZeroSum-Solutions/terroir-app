-- 0216: private messages between two people. The contract is src/domains/pilot/inbox/port.ts, and its decisions are the plain functions
-- in inbox/rules.ts: chat_state and next_message are the same two, held to them by the suite's rows. Not here yet: notices, and open_chat.
-- Additive: three tables, one trigger on member_profiles, twelve functions for `authenticated`. Requires 0214, and replaces four of its own.
-- WHO READS A CHAT. Its two people, each through their own side, and nobody else. Every function finds a chat through chats_of, which
-- starts from the caller's own side: a stranger's id, a left chat and a blocked one all answer as one that does not exist.
-- A moderator reads one message, once somebody else reported it, and never one of a chat that they are in themselves.
-- STRICTER THAN THE PORT'S WORDS in three places: can_see also asks for the chat's state and a current age answer, as the views do; a report
-- of what was written after the reporter left is refused, because no view ever showed it to them; and both people are a party to a case.
-- A PROFILE THAT CLOSES, by any path, leaves its chats in the same transaction. What it wrote stays for the other person.
-- LOCKS: the account, one's own profile, the pair, the chat's row, then the person (assert_can_act) and the photos. A closing has its profile
-- first and then the rows of its chats in the order of their ids. A command holds both profiles before it takes a chat, so they never cross.
-- Refusals (SQLSTATE, message): 22023 INBOX_REQUEST_INVALID and INBOX_SELF, 23505 INBOX_KEY_CONFLICT, 42501 INBOX_NOT_FOUND and
-- INBOX_WINE_NOT_FOUND, PT409 INBOX_REQUEST_WAITS, INBOX_CLOSED, INBOX_PHOTOS_LATER, INBOX_ANSWERED and INBOX_PROFILE_CHANGED, and those of 0199 to 0206.
do $$begin
 if to_regprocedure('public.read_comments(uuid,text)') is null then
  raise exception using errcode='55000',message='CONVERSATIONS_REQUIRES_0214';end if;
end $$;

-- `opened` says which chat of two people is the newest. `at` is the time of its newest message.
create table public.conversations (
 chat_id uuid primary key default gen_random_uuid(),
 kind text not null default 'members' check(kind='members'),
 opened bigint generated always as identity unique,
 at timestamptz not null
);
-- One side of a chat. `other_id` is the other side, which the second key proves to be there.
create table public.conversation_members (
 chat_id uuid not null references public.conversations(chat_id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 other_id uuid not null check(other_id<>member_id),
 joined boolean not null,
 left_at timestamptz,
 seen_at timestamptz,
 primary key(chat_id,member_id),
 unique(chat_id,other_id),
 foreign key(chat_id,other_id) references public.conversation_members(chat_id,member_id) on delete restrict deferrable initially deferred
);
create index conversation_members_member_idx on public.conversation_members(member_id,other_id);
create table public.messages (
 message_id uuid primary key default gen_random_uuid(),
 chat_id uuid not null,
 writer_id uuid not null,
 text text check(text is null or member_internal.words_ok(text,2000)),
 wine_id uuid references public.wine_pages(wine_id) on delete restrict,
 edition_id uuid references public.wine_page_editions(edition_id) on delete restrict,
 written_at timestamptz not null,
 deleted_at timestamptz,
 unique(chat_id,written_at),
 foreign key(chat_id,writer_id) references public.conversation_members(chat_id,member_id) on delete restrict,
 check(edition_id is null or wine_id is not null),
 check(deleted_at is null or (text is null and wine_id is null))
);
create index messages_writer_idx on public.messages(writer_id,written_at);

insert into public.surface_switches(kind,is_on) values('message',false);
insert into public.write_allowances(action,hourly) values('message',300),('message_request',20),('accept_chat',120);

-- chatState of inbox/rules.ts. Null: it answers as one that does not exist.
create function member_internal.chat_state(p_joined boolean,p_left boolean,p_other_joined boolean,p_other_left boolean,p_blocked boolean,p_unreachable boolean) returns text
language sql immutable set search_path='' as $$
 select case when p_left or p_blocked then null when not p_joined then case when not (p_other_left or p_unreachable) then 'request' end
  when p_unreachable or (p_other_joined and p_other_left) then 'closed' when p_other_joined then 'open' else 'waiting' end $$;
-- nextMessage of inbox/rules.ts. p_there: these two had a chat before, and the sides are those of the newest one.
create function member_internal.next_message(p_there boolean,p_joined boolean,p_left boolean,p_other_joined boolean,p_other_left boolean,p_taken_back boolean,p_follows_me boolean) returns text
language sql immutable set search_path='' as $$
 select case when not p_there then case when p_follows_me then 'new_chat' else 'new_request' end
  when (p_joined and p_left) or (p_other_joined and p_other_left) then case when p_follows_me and p_other_joined and not p_other_left then 'new_chat' else 'new_request' end
  when p_other_joined then 'same_chat' when p_taken_back then 'same_request' else 'wait' end $$;

-- Every chat that has a side for this member id, or one of them, as that person finds it. `silent`: the other person's consent is
-- withdrawn, so nothing they wrote is read. A block is asked only while both profiles are open. A request is there while its message can be seen: nobody says yes to nothing.
create function member_internal.chats_of(p_member uuid,p_chat uuid) returns table(chat_id uuid,at timestamptz,opened bigint,other_id uuid,other_actor uuid,joined boolean,left_at timestamptz,
 seen_at timestamptz,other_joined boolean,other_left_at timestamptz,other_seen_at timestamptz,other_open boolean,silent boolean,state text)
language sql stable security definer set search_path='' as $$
 select c.chat_id,c.at,c.opened,m.other_id,them.actor_id,m.joined,m.left_at,m.seen_at,o.joined,o.left_at,o.seen_at,them.closed_at is null,s.consent_withdrawn,
  case when m.joined or exists(select 1 from public.messages t where t.chat_id=c.chat_id and t.deleted_at is null and not member_internal.is_hidden('message',t.message_id))
   then member_internal.chat_state(m.joined,m.left_at is not null,o.joined,o.left_at is not null,
    me.closed_at is null and them.closed_at is null and member_internal.blocked_between(me.actor_id,them.actor_id),not s.joined or s.consent_withdrawn) end
 from public.conversation_members m join public.conversations c on c.chat_id=m.chat_id join public.conversation_members o on o.chat_id=m.chat_id and o.member_id=m.other_id
  join public.member_profiles me on me.member_id=m.member_id join public.member_profiles them on them.member_id=m.other_id
  cross join lateral member_internal.standing(m.other_id) s
 where m.member_id=p_member and (p_chat is null or m.chat_id=p_chat) $$;

-- can_see and could_open for one message. A report looks past a block, a withdrawn consent and having left, but not at what came after.
create function member_internal.message_opens(p_viewer uuid,p_message uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select t.deleted_at is null and not member_internal.is_hidden('message',t.message_id)
   and case when p_report then p.member_id=t.writer_id or c.left_at is null or t.written_at<=c.left_at
    else c.state is not null and (p.member_id=t.writer_id or not c.silent) and v.joined and v.age_confirmed end
  from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id and p.actor_id=p_viewer
   cross join lateral member_internal.chats_of(p.member_id,t.chat_id) c cross join lateral member_internal.actor_standing(p_viewer) v
  where t.message_id=p_message),false) $$;

-- 0214's item_facts, can_see, could_open and is_party, with messages. The words of one are its text, and the wine on its own line.
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item
 union all
 select a.member_id,a.actor_id,true,w.merged_into is not null,w.added_at,
  concat_ws(E'\n',w.producer,w.name,'Style: '||w.style,'Country: '||w.country,'Region: '||w.region,'Grapes: '||nullif(array_to_string(w.grapes,', '),'')),'[]'::jsonb
 from public.wine_pages w join public.member_profiles a on a.member_id=w.added_by where p_kind='wine_page' and w.wine_id=p_item
 union all
 select a.member_id,a.actor_id,false,t.deleted_at is not null,t.posted_at,coalesce(t.text,''),member_internal.item_photos_for_report('post',t.post_id)
 from public.posts t join public.member_profiles a on a.member_id=t.author_member_id where p_kind='post' and t.post_id=p_item
 union all
 select a.member_id,a.actor_id,false,c.deleted_at is not null,c.written_at,coalesce(c.text,''),'[]'::jsonb
 from public.comments c join public.member_profiles a on a.member_id=c.author_member_id where p_kind='comment' and c.comment_id=p_item
 union all
 select a.member_id,a.actor_id,false,m.deleted_at is not null,m.written_at,coalesce(nullif(concat_ws(E'\n',m.text,(select concat_ws(' ',n.w->>'producer',n.w->>'name',n.w->>'vintage')
   from (select member_internal.name_wine(m.wine_id,m.edition_id) w) n where n.w is not null)),''),''),member_internal.item_photos_for_report('message',m.message_id)
 from public.messages m join public.member_profiles a on a.member_id=m.writer_id where p_kind='message' and m.message_id=p_item $$;

create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
  return not member_internal.is_hidden(p_kind,p_item) and (
   coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false));
 end if;
 -- Everyone, while the page itself stands. One that was merged is gone: a lane asks wine_now first.
 if p_kind='wine_page' then return exists(select 1 from member_internal.wine_now(p_item,null) n where n.wine_id=p_item);end if;
 -- Its owner, on the same terms as the commands and the reads. Anyone else gets a no: the photo may be on a post too.
 if p_kind='storage_unit' then return exists(select 1 from public.storage_units u join public.personal_contexts c on c.id=u.owner_tenant_id
  join public.tenants t on t.id=c.id and t.archived_at is null join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id
  and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null where u.unit_id=p_item and c.owner_actor_id=p_viewer);end if;
 if p_kind='post' then return exists(select 1 from public.posts t where t.post_id=p_item and t.deleted_at is null) and member_internal.post_opens(p_viewer,p_item,false);end if;
 if p_kind='comment' then return coalesce((select member_internal.post_opens(p_viewer,c.post_id,false) and member_internal.comment_opens(p_viewer,c,false) from public.comments c where c.comment_id=p_item),false);end if;
 if p_kind='message' then return member_internal.message_opens(p_viewer,p_item,false);end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;

create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true)
  when 'comment' then coalesce((select member_internal.post_opens(p_actor,c.post_id,true) and member_internal.comment_opens(p_actor,c,true) from public.comments c where c.comment_id=p_item),false)
  when 'message' then member_internal.message_opens(p_actor,p_item,true) else false end $$;

-- Both people of a chat are a party: a moderator who is one of them leaves the case to another.
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post','comment','message'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor)
  or (p_kind='message' and exists(select 1 from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id
   where t.message_id=p_item and p.actor_id=p_actor));
end $$;

create function member_internal.end_chats() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.conversations c where c.chat_id in (select m.chat_id from public.conversation_members m where m.member_id=new.member_id) order by c.chat_id for update;
 -- Somebody on either side of a block has left it too, so that no later unblock brings it back or tells whose the closed profile was.
 update public.conversation_members m set left_at=greatest(clock_timestamp(),c.at) from public.conversations c,public.member_profiles o
  where c.chat_id=m.chat_id and m.chat_id in (select x.chat_id from public.conversation_members x where x.member_id=new.member_id) and o.member_id=m.member_id and m.left_at is null
   and (m.member_id=new.member_id or (m.other_id=new.member_id and member_internal.blocked_between(new.actor_id,o.actor_id)));
 return null;
end $$;
create trigger member_profiles_end_chats_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_chats();

-- The caller's side of one chat, with the pair and its row held: everything after this call reads what stands. The first look waits for nobody.
create function member_internal.hold_chat(p_mine public.member_profiles,p_chat uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare other uuid;
begin
 select m.other_id into other from public.conversation_members m where m.chat_id=p_chat and m.member_id=p_mine.member_id;
 if not found then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 perform member_internal.hold_pair(p_mine,other);
end $$;
create function member_internal.hold_pair(p_mine public.member_profiles,p_other uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 perform 1 from public.member_profiles p where p.member_id=p_mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 perform member_internal.lock_pair(p_mine.actor_id,p_other);
 perform 1 from public.conversations c where c.chat_id in (select m.chat_id from public.conversation_members m where m.member_id=p_mine.member_id and m.other_id=p_other) order by c.chat_id for update;
end $$;

-- A person who can be written to at all. Their page is asked later, and only for a first message.
create function member_internal.can_reach(p_actor uuid,p_member uuid) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select s.joined and not s.consent_withdrawn and not member_internal.blocked_between(p_actor,p.actor_id)
  from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p.member_id=p_member),false) $$;
-- What a message from one profile to another does now, with the newest chat of the two.
create function member_internal.next_with(p_mine public.member_profiles,p_other uuid,out next text,out chat_id uuid,out state text,out other_joined boolean,out other_left_at timestamptz,out at timestamptz)
language sql stable security definer set search_path='' as $$
 select member_internal.next_message(n.chat_id is not null,n.joined,n.left_at is not null,n.other_joined,n.other_left_at is not null,
   not exists(select 1 from public.messages t where t.chat_id=n.chat_id and t.writer_id=p_mine.member_id and t.deleted_at is null),
   member_internal.relation(p_mine.actor_id,p_other)->>'followsMe'='yes'),n.chat_id,n.state,coalesce(n.other_joined,false),n.other_left_at,n.at
 from (select 1) x left join lateral (select c.* from (select m.chat_id from public.conversation_members m join public.conversations k on k.chat_id=m.chat_id
   where m.member_id=p_mine.member_id and m.other_id=p_other order by k.opened desc limit 1) l cross join lateral member_internal.chats_of(p_mine.member_id,l.chat_id) c) n on true $$;

create function member_internal.inbox_command(p_key uuid,p_command jsonb,p_kind text,p_ids text[]) returns void
language plpgsql immutable set search_path='' as $$
begin
 if p_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& (p_ids||'kind'::text) or p_command-(p_ids||'kind'::text)<>'{}' or p_command->>'kind' is distinct from p_kind
 or exists(select 1 from unnest(p_ids) i where (p_command->i)::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$') then
  raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
end $$;
create function member_internal.inbox_done(p_key uuid,p_kind text,p_id text,p_value uuid,p_done boolean) returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('version',1,'operationKey',p_key,'kind',p_kind,p_id,p_value,'outcome',case when p_done then 'done' else 'unchanged' end) $$;

create function public.send_message(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;goes jsonb;wine jsonb;pictures jsonb;
 them uuid;chat uuid;stands text;n record;asks boolean;stamp timestamptz;made uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','to','text','wine','photos']
 or p_command-array['kind','to','text','wine','photos']<>'{}' or p_command->'kind'<>'"send"' then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 goes:=p_command->'to';wine:=p_command->'wine';pictures:=p_command->'photos';
 if not coalesce(case goes->>'kind' when 'member' then goes-array['kind','memberId','from']='{}' and (goes->'memberId')::text ~ uuid_shape and (goes->'from')::text ~ uuid_shape
   when 'chat' then goes-array['kind','chatId']='{}' and (goes->'chatId')::text ~ uuid_shape end,false)
 or not (p_command->'text'='null' or (jsonb_typeof(p_command->'text')='string' and member_internal.words_ok(p_command->>'text',2000)))
 or not coalesce(case jsonb_typeof(wine) when 'null' then true when 'object' then wine-array['wineId','editionId']='{}' and (wine->'wineId')::text ~ uuid_shape
   and (wine->'editionId'='null' or (wine->'editionId')::text ~ uuid_shape) end,false)
 or jsonb_typeof(pictures)<>'array' then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 if jsonb_array_length(pictures)>4 or (p_command->'text'='null' and wine='null' and pictures='[]') then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('INBOX',mine.actor_id,'send_message',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 -- A closed profile took its keys with it, so what it may have sent already doesn't go out again under the next one.
 if (goes->>'from')::uuid<>mine.member_id then raise exception using errcode='PT409',message='INBOX_PROFILE_CHANGED';end if;
 -- The writer's own standing and the switch say nothing about anybody else. Then whoever is not there for them, before any wait. The locks ask all again.
 perform member_internal.assert_standing(mine.actor_id);
 if not exists(select 1 from public.surface_switches w where w.kind='message' and w.is_on) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if goes->>'kind'='member' then
  them:=(goes->>'memberId')::uuid;
  if exists(select 1 from public.member_profiles p where p.member_id=them and p.actor_id=mine.actor_id) then raise exception using errcode='22023',message='INBOX_SELF';end if;
  if not member_internal.can_reach(mine.actor_id,them) then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 else
  chat:=(goes->>'chatId')::uuid;
  select c.other_id into them from member_internal.chats_of(mine.member_id,chat) c where c.state is not null;
  if not found then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 end if;
 perform member_internal.hold_pair(mine,them);
 if chat is null then
  if not member_internal.can_reach(mine.actor_id,them) then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 else
  select c.state into stands from member_internal.chats_of(mine.member_id,chat) c;
  if stands is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
  if stands='closed' then raise exception using errcode='PT409',message='INBOX_CLOSED';end if;
 end if;
 select * into n from member_internal.next_with(mine,them);
 -- A chat that is not closed is the newest one of the two. Were it ever not, nothing may go anywhere else than where the writer looked.
 if chat is not null and (n.chat_id<>chat or n.next like 'new%') then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 if n.next='wait' then raise exception using errcode='PT409',message='INBOX_REQUEST_WAITS';end if;
 asks:=n.next in ('new_request','same_request');
 perform member_internal.assert_can_act(mine.actor_id,case when asks then 'message_request' else 'message' end,'message');
 if n.next<>'same_chat' and member_internal.profile_access(mine.actor_id,them) is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 if asks and pictures<>'[]' then raise exception using errcode='PT409',message='INBOX_PHOTOS_LATER';end if;
 if wine<>'null' and member_internal.name_wine((wine->>'wineId')::uuid,(wine->>'editionId')::uuid) is null then raise exception using errcode='42501',message='INBOX_WINE_NOT_FOUND';end if;
 -- Later than every message before it, and than a no, also when the clock steps back.
 stamp:=greatest(clock_timestamp(),n.at+interval '1 microsecond',n.other_left_at+interval '1 microsecond');
 if n.next like 'new%' then
  insert into public.conversations(at) values(stamp) returning conversations.chat_id into chat;
  -- A no to the chat before goes on in this one.
  insert into public.conversation_members(chat_id,member_id,other_id,joined,left_at) values(chat,mine.member_id,them,true,null),
   (chat,them,mine.member_id,not asks,case when asks and not n.other_joined then n.other_left_at end);
 else
  chat:=n.chat_id;
  update public.conversations c set at=stamp where c.chat_id=chat;
  if not asks then update public.conversation_members m set joined=true,left_at=null where m.chat_id=chat and (not m.joined or m.left_at is not null);end if;
 end if;
 insert into public.messages(chat_id,writer_id,text,wine_id,edition_id,written_at) values(chat,mine.member_id,p_command->>'text',(wine->>'wineId')::uuid,(wine->>'editionId')::uuid,stamp)
  returning message_id into made;
 if pictures<>'[]' then perform member_internal.attach_media(mine.actor_id,'message',made,jsonb_build_object('photos',pictures,'shown','[]'::jsonb));end if;
 return member_internal.remember(mine.actor_id,'send_message',p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','send',
  'chatId',chat,'messageId',made,'at',member_internal.moment(stamp),'state',case when asks then 'waiting' else 'open' end));
end $$;

create function public.accept_chat(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;chat uuid;stands text;
begin
 perform member_internal.inbox_command(p_operation_key,p_command,'accept',array['chatId']);
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('INBOX',mine.actor_id,'accept_chat',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 chat:=(p_command->>'chatId')::uuid;
 perform member_internal.assert_standing(mine.actor_id);
 if not exists(select 1 from member_internal.chats_of(mine.member_id,chat) c where c.state is not null) then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 perform member_internal.hold_chat(mine,chat);
 select c.state into stands from member_internal.chats_of(mine.member_id,chat) c;
 if stands is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 if stands='request' then
  perform member_internal.assert_can_act(mine.actor_id,'accept_chat',null);
  update public.conversation_members m set joined=true where m.chat_id=chat and m.member_id=mine.member_id;
 end if;
 return member_internal.remember(mine.actor_id,'accept_chat',p_operation_key,p_command,member_internal.inbox_done(p_operation_key,'accept','chatId',chat,stands='request'));
end $$;

-- Never refused for a block, age, consent or suspension. `onlyRequest` is a no: it ends no chat that was said yes to meanwhile.
create function public.leave_chat(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;chat uuid;side public.conversation_members%rowtype;gone timestamptz;
begin
 if jsonb_typeof(p_command->'onlyRequest') is distinct from 'boolean' then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 perform member_internal.inbox_command(p_operation_key,p_command-'onlyRequest','leave',array['chatId']);
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('INBOX',mine.actor_id,'leave_chat',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 chat:=(p_command->>'chatId')::uuid;
 perform member_internal.hold_chat(mine,chat);
 select * into side from public.conversation_members m where m.chat_id=chat and m.member_id=mine.member_id;
 if side.left_at is null then
  if side.joined and p_command->'onlyRequest'='true' then raise exception using errcode='PT409',message='INBOX_ANSWERED';end if;
  select greatest(clock_timestamp(),max(c.at)) into gone from public.conversations c join public.conversation_members m on m.chat_id=c.chat_id where m.member_id=mine.member_id and m.other_id=side.other_id;
  update public.conversation_members m set left_at=gone where m.chat_id=chat and m.member_id=mine.member_id;
  -- A no goes for what that person asked since as well. The page it was given on may not have shown that yet.
  if not side.joined then update public.conversation_members m set left_at=gone where m.member_id=mine.member_id and m.left_at is null and not m.joined
   and m.chat_id=(select l.chat_id from public.conversation_members l join public.conversations c on c.chat_id=l.chat_id where l.member_id=mine.member_id and l.other_id=side.other_id order by c.opened desc limit 1);end if;
 end if;
 return member_internal.remember(mine.actor_id,'leave_chat',p_operation_key,p_command,member_internal.inbox_done(p_operation_key,'leave','chatId',chat,side.left_at is null));
end $$;

-- One's own message, under any profile of the account, also with none open.
create function public.delete_message(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a uuid;prior jsonb;gone uuid;done boolean;
begin
 perform member_internal.inbox_command(p_operation_key,p_command,'delete',array['messageId']);
 perform member_internal.lock_account();
 perform 1 from public.actors x where x.auth_user_id=auth.uid() for share;
 a:=member_internal.own_actor();
 if a is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 perform setup_internal.caller_actor(false);
 prior:=member_internal.replay('INBOX',a,'delete_message',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 gone:=(p_command->>'messageId')::uuid;
 if not exists(select 1 from public.messages t join public.member_profiles p on p.member_id=t.writer_id where t.message_id=gone and p.actor_id=a) then
  raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 perform member_internal.lock_item('message',gone);
 update public.messages t set text=null,wine_id=null,edition_id=null,deleted_at=clock_timestamp() where t.message_id=gone and t.deleted_at is null;
 done:=found;
 if done then perform member_internal.detach_media('message',gone);end if;
 return member_internal.remember(a,'delete_message',p_operation_key,p_command,member_internal.inbox_done(p_operation_key,'delete','messageId',gone,done));
end $$;

-- Keeps no key: doing it twice changes nothing.
create function public.mark_chat_seen(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;chat uuid;c record;upto timestamptz;done boolean:=false;
begin
 perform member_internal.inbox_command(p_operation_key,p_command,'seen',array['chatId','messageId']);
 mine:=member_internal.writer_profile();
 chat:=(p_command->>'chatId')::uuid;
 if not exists(select 1 from member_internal.chats_of(mine.member_id,chat) x where x.state is not null) then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 perform member_internal.hold_chat(mine,chat);
 select * into c from member_internal.chats_of(mine.member_id,chat);
 select t.written_at into upto from public.messages t where t.message_id=(p_command->>'messageId')::uuid and t.chat_id=chat and (t.writer_id=mine.member_id or not c.silent);
 if c.state is null or upto is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 if c.joined and c.other_joined then
  update public.conversation_members m set seen_at=upto where m.chat_id=chat and m.member_id=mine.member_id and (m.seen_at is null or m.seen_at<upto);
  done:=found;
 end if;
 return member_internal.inbox_done(p_operation_key,'seen','chatId',chat,done)||'{"replayed":false}';
end $$;

-- READS. All but the records ask for a joined member with a current age answer.
create function member_internal.inbox_reader() returns public.member_profiles language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();
begin
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return mine;
end $$;
create function member_internal.inbox_answer(p_view text,p_body jsonb) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('version',1,'accountId',auth.uid(),'view',p_view)||p_body $$;
-- The place of a page: the time and the id of the last row before it. Whoever asks for the first page has neither.
create function member_internal.inbox_place(p_after text,out at timestamptz,out id uuid) returns record language plpgsql stable set search_path='' as $$
begin
 if p_after is null then return;end if;
 if p_after !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z [0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 at:=split_part(p_after,' ',1)::timestamptz;id:=split_part(p_after,' ',2)::uuid;
exception when data_exception then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';
end $$;

create function member_internal.message_view(p_mine public.member_profiles,t public.messages) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('messageId',t.message_id,'mine',t.writer_id=p_mine.member_id,'at',member_internal.moment(t.written_at))||
  case when t.deleted_at is not null or member_internal.is_hidden('message',t.message_id) then '{"state":"removed"}'::jsonb
   else jsonb_build_object('state','shown','text',t.text,'wine',member_internal.name_wine(t.wine_id,t.edition_id),'photos',member_internal.item_photos(p_mine.actor_id,'message',t.message_id)) end $$;
-- The other person's messages after the reader's mark. None in a request, from somebody muted, or from a profile that closed.
create function member_internal.unread(p_mine public.member_profiles,p_chat uuid) returns integer language sql stable security definer set search_path='' as $$
 select count(*)::integer from (select 1 from public.conversation_members m join public.conversation_members o on o.chat_id=m.chat_id and o.member_id=m.other_id
   join public.member_profiles them on them.member_id=m.other_id join public.messages t on t.chat_id=m.chat_id and t.writer_id=m.other_id
  where m.chat_id=p_chat and m.member_id=p_mine.member_id and m.joined and o.joined and them.closed_at is null and t.written_at>coalesce(m.seen_at,'-infinity') and t.deleted_at is null
   and not member_internal.has_muted(p_mine.actor_id,them.actor_id) and not (member_internal.standing(them.member_id)).consent_withdrawn and not member_internal.is_hidden('message',t.message_id) limit 100) x $$;
-- Until somebody has said yes, their name is only for those who can open their page: a request must not show how a private profile goes on.
create function member_internal.name_in_chat(p_actor uuid,p_other uuid,p_said_yes boolean) returns jsonb language sql stable security definer set search_path='' as $$
 select case when p_said_yes or not (member_internal.standing(p_other)).joined or member_internal.profile_access(p_actor,p_other) is not null then member_internal.person(p_other)
  else jsonb_build_object('state','hidden','memberId',p_other) end $$;
create function member_internal.chat_view(p_mine public.member_profiles,p_chat uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('chatId',c.chat_id,'other',member_internal.name_in_chat(p_mine.actor_id,c.other_id,c.other_joined),'state',c.state,'at',member_internal.moment(c.at),
  'unread',member_internal.unread(p_mine,c.chat_id)) from member_internal.chats_of(p_mine.member_id,p_chat) c $$;

-- The ids behind one of the two lists. No request from somebody muted is in there.
create function member_internal.listed_chats(p_mine public.member_profiles,p_requests boolean) returns table(chat_id uuid,at timestamptz,silent boolean)
language sql stable security definer set search_path='' as $$
 select c.chat_id,c.at,c.silent from member_internal.chats_of(p_mine.member_id,null) c where c.state is not null and (c.state='request')=p_requests
  and not (p_requests and member_internal.has_muted(p_mine.actor_id,c.other_actor)) $$;
create function member_internal.chat_list(p_view text,p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;body jsonb;
begin
 select * into place from member_internal.inbox_place(p_after);
 mine:=member_internal.inbox_reader();
 with found as (select l.* from member_internal.listed_chats(mine,p_view='requests') l where p_after is null or (l.at,l.chat_id)<(place.at,place.id) order by l.at desc,l.chat_id desc limit 51),
  page as (select * from found f order by f.at desc,f.chat_id desc limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.chat_view(mine,g.chat_id)||jsonb_build_object('last',(select member_internal.message_view(mine,t) from public.messages t
    where t.chat_id=g.chat_id and (t.writer_id=mine.member_id or not g.silent) order by t.written_at desc limit 1)) order by g.at desc,g.chat_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.at)||' '||g.chat_id from page g order by g.at,g.chat_id limit 1) end) into body;
 return member_internal.inbox_answer(p_view,body);
end $$;
create function public.read_my_chats(p_after text) returns jsonb language sql stable security definer set search_path='' as $$select member_internal.chat_list('chats',p_after)$$;
create function public.read_my_requests(p_after text) returns jsonb language sql stable security definer set search_path='' as $$select member_internal.chat_list('requests',p_after)$$;

create function public.read_inbox_counts() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.inbox_reader();
begin
 return member_internal.inbox_answer('counts',jsonb_build_object('me',mine.member_id,'notices',0,
  'chats',(select count(*) from (select 1 from member_internal.listed_chats(mine,false) l where member_internal.unread(mine,l.chat_id)>0 limit 100) x),
  'requests',(select count(*) from (select 1 from member_internal.listed_chats(mine,true) limit 100) x)));
end $$;

create function public.read_chat(p_chat_id uuid,p_before text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;c record;body jsonb;
begin
 if p_chat_id is null then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 select * into place from member_internal.inbox_place(p_before);
 mine:=member_internal.inbox_reader();
 select * into c from member_internal.chats_of(mine.member_id,p_chat_id);
 if c.state is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 with found as (select t.* from public.messages t where t.chat_id=p_chat_id and (t.writer_id=mine.member_id or not c.silent)
   and (p_before is null or (t.written_at,t.message_id)<(place.at,place.id)) order by t.written_at desc limit 51),
  page as (select * from found f order by f.written_at desc limit 50)
 select jsonb_build_object('me',mine.member_id,'chat',member_internal.chat_view(mine,p_chat_id),
  'messages',(select coalesce(jsonb_agg(member_internal.message_view(mine,g::public.messages) order by g.written_at),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.written_at)||' '||g.message_id from page g order by g.written_at limit 1) end,
  'seenByOther',case when c.joined and c.other_joined and member_internal.person(c.other_id)->>'state'='member' then
   (select t.message_id from public.messages t where t.chat_id=p_chat_id and t.writer_id=mine.member_id and t.written_at<=c.other_seen_at order by t.written_at desc limit 1) end) into body;
 return member_internal.inbox_answer('chat',body);
end $$;

create function public.read_chat_with(p_member_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;n record;
begin
 if p_member_id is null then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 mine:=member_internal.inbox_reader();
 if exists(select 1 from public.member_profiles p where p.member_id=p_member_id and p.actor_id=mine.actor_id) or not member_internal.can_reach(mine.actor_id,p_member_id) then
  raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 select * into n from member_internal.next_with(mine,p_member_id);
 if n.next not in ('same_chat','wait') and member_internal.profile_access(mine.actor_id,p_member_id) is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 return member_internal.inbox_answer('with',jsonb_build_object('from',mine.member_id,'other',member_internal.name_in_chat(mine.actor_id,p_member_id,n.other_joined),
  'chatId',case when n.state in ('open','waiting','request') then n.chat_id end,
  'message',case when n.next='wait' then 'wait' when n.next in ('new_request','same_request') then 'as_request' else 'at_once' end));
end $$;

-- What somebody wrote to the reader and no view shows them now. Only ids and times, for a report or a block after the fact.
create function public.read_received_messages(p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;body jsonb;
begin
 select * into place from member_internal.inbox_place(p_after);
 mine:=member_internal.inbox_reader();
 with found as (select t.message_id,t.written_at,c.other_id from member_internal.chats_of(mine.member_id,null) c join public.messages t on t.chat_id=c.chat_id and t.writer_id=c.other_id
   where (c.state is null or c.silent) and t.deleted_at is null and t.written_at>=clock_timestamp()-interval '30 days' and (c.left_at is null or t.written_at<=c.left_at)
    and not member_internal.is_hidden('message',t.message_id) and (p_after is null or (t.written_at,t.message_id)<(place.at,place.id)) order by t.written_at desc,t.message_id desc limit 51),
  page as (select * from found f order by f.written_at desc,f.message_id desc limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(jsonb_build_object('messageId',g.message_id,'at',member_internal.moment(g.written_at),
    'memberId',case when (member_internal.standing(g.other_id)).joined then g.other_id end) order by g.written_at desc,g.message_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.written_at)||' '||g.message_id from page g order by g.written_at,g.message_id limit 1) end) into body;
 return member_internal.inbox_answer('received',body);
end $$;

-- A copy of one's own messages, under every profile. Only an account that is turned off is refused.
create function public.read_my_messages(p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a uuid;place record;body jsonb;
begin
 select * into place from member_internal.inbox_place(p_after);
 perform setup_internal.require_session();
 a:=member_internal.own_actor();
 if exists(select 1 from public.actors x where x.id=a and x.disabled_at is not null) then raise exception using errcode='42501',message='SETUP_ACTOR_DISABLED';end if;
 with found as (select t.* from public.member_profiles p join public.messages t on t.writer_id=p.member_id where p.actor_id=a and t.deleted_at is null
   and (p_after is null or (t.written_at,t.message_id)>(place.at,place.id)) order by t.written_at,t.message_id limit 51),
  page as (select * from found f order by f.written_at,f.message_id limit 50)
 select jsonb_build_object('messages',(select coalesce(jsonb_agg(jsonb_build_object('messageId',g.message_id,'chatId',g.chat_id,'at',member_internal.moment(g.written_at),'text',g.text,
    'wine',case when g.wine_id is not null then jsonb_build_object('wineId',g.wine_id,'editionId',g.edition_id) end,
    'photoIds',(select coalesce(jsonb_agg(u.media_id order by u.position,u.media_id),'[]') from public.member_media_uses u where u.kind='message' and u.item_id=g.message_id)) order by g.written_at,g.message_id),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.written_at)||' '||g.message_id from page g order by g.written_at desc,g.message_id desc limit 1) end) into body;
 return member_internal.inbox_answer('records',body);
end $$;

alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
revoke all on public.conversations,public.conversation_members,public.messages from public,anon,authenticated,service_role;
revoke all on sequence public.conversations_opened_seq from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.send_message(uuid,jsonb),public.accept_chat(uuid,jsonb),public.leave_chat(uuid,jsonb),public.delete_message(uuid,jsonb),public.mark_chat_seen(uuid,jsonb),
 public.read_my_chats(text),public.read_my_requests(text),public.read_inbox_counts(),public.read_chat(uuid,text),public.read_chat_with(uuid),public.read_received_messages(text),public.read_my_messages(text)
 from public,anon,authenticated,service_role;
grant execute on function public.send_message(uuid,jsonb),public.accept_chat(uuid,jsonb),public.leave_chat(uuid,jsonb),public.delete_message(uuid,jsonb),public.mark_chat_seen(uuid,jsonb),
 public.read_my_chats(text),public.read_my_requests(text),public.read_inbox_counts(),public.read_chat(uuid,text),public.read_chat_with(uuid),public.read_received_messages(text),public.read_my_messages(text)
 to authenticated;
notify pgrst,'reload schema';
