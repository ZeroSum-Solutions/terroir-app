-- 0247: a room for each club, in the Inbox. The contract is src/domains/pilot/inbox/rooms.ts, with Room, Endings and Muted of clubs/port.ts and clubs/events.ts.
-- Additive: two tables, a third kind of conversation and a room for every club there is. Requires 0246. Replaces send_message, mark_chat_seen, read_chat, chat_list,
-- read_received_messages, message_opens, read_inbox_counts, is_party and keep_apart of 0246, club_now and end_club_place of 0235, and events_view of 0236.
--
-- WHO. Whoever is in the club, while can_see says yes to it. rooms_of asks both on every read and for every message, and nobody is listed here: room_marks only says how
-- far somebody has read, and opens nothing. FROM WHEN. What was written since they came in, so somebody who comes back starts again.
-- WHAT IS LEFT OUT. kept_apart says whose messages a reader doesn't find: a block, whoever made it, or their own mute. With a closed profile it is what stood when it
-- closed, in closed_apart of 0246, which is now kept for whoever wrote in a room too. Then whoever withdrew consent. Nothing says that something is left out.
-- REPORTS. Whoever was in the club when it was written, for 30 days after that stay ended: club_endings has since when and until when, also of somebody who came back.
-- TIME. club_now is later than every place in the club, every end of one and every message in its room, also when the clock steps back. Places, endings and messages all take it.
-- NOTES. A note on a wine of a tasting isn't shown to whoever muted its writer, until that profile closes. That is all that changes for tastings.
--
-- LOCKS. To write: the account, one's own profile, the club, the room, the writer, the switch, the photos. A mark locks nothing of anybody else, and its keys lead to
-- club_rooms and not to the row that a message holds. A profile that closes locks no room.
-- REFUSALS: those of 0216. A room is INBOX_NOT_FOUND to whoever isn't in it, and INBOX_CLOSED for a message once the club has closed.
do $$begin
 if to_regclass('public.page_chats') is null then
  raise exception using errcode='55000',message='CLUB_ROOMS_REQUIRES_0246';end if;
end $$;
-- Only the first lock waits. If another table is busy, the file stops with 55P03 before it changes anything: run it again.
do $$begin
 lock table public.conversations in access exclusive mode;
 lock table public.clubs,public.member_profiles,public.closed_apart in share row exclusive mode nowait;
end $$;

alter table public.conversations drop constraint conversations_kind_check,add constraint conversations_kind_check check(kind in ('members','page','room'));
create table public.club_rooms (
 chat_id uuid primary key references public.conversations(chat_id) on delete restrict,
 club_id uuid not null unique references public.clubs(club_id) on delete restrict
);
create table public.room_marks (
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 chat_id uuid not null references public.club_rooms(chat_id) on delete restrict,
 seen_at timestamptz not null,
 primary key(member_id,chat_id)
);
create index room_marks_chat_idx on public.room_marks(chat_id);
create index closed_apart_actor_idx on public.closed_apart(actor_id);
alter table public.club_rooms enable row level security;
alter table public.room_marks enable row level security;
revoke all on public.club_rooms,public.room_marks from public,anon,authenticated,service_role;

create function member_internal.give_room(p_club public.clubs) returns void language plpgsql volatile security definer set search_path='' as $$
declare made uuid;
begin
 insert into public.conversations(kind,at) values('room',p_club.started_at) returning chat_id into made;
 insert into public.club_rooms(chat_id,club_id) values(made,p_club.club_id);
end $$;
create function member_internal.open_room() returns trigger language plpgsql volatile security definer set search_path='' as $$ begin perform member_internal.give_room(new);return null;end $$;
create trigger clubs_open_room_trg after insert on public.clubs for each row execute function member_internal.open_room();
select member_internal.give_room(c) from public.clubs c;
create or replace function member_internal.club_now(p_club uuid) returns timestamptz language sql volatile security definer set search_path='' as $$
 select greatest(clock_timestamp(),(select max(m.since) from public.club_members m where m.club_id=p_club)+interval '1 microsecond',
  (select max(m.organiser_since) from public.club_members m where m.club_id=p_club and m.place='organiser')+interval '1 microsecond',
  (select max(e.ended_at) from public.club_endings e where e.club_id=p_club)+interval '1 microsecond',
  (select k.at from public.club_rooms r join public.conversations k on k.chat_id=r.chat_id where r.club_id=p_club)+interval '1 microsecond',(select c.private_since from public.clubs c where c.club_id=p_club)+interval '1 microsecond') $$;
create or replace function member_internal.end_club_place(m public.club_members,p_by text,p_new public.member_blocks default null) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 if not member_internal.club_apart(m.club_id,m.actor_id,p_new) then
  insert into public.club_endings(club_id,actor_id,member_id,place,since,ended_at,ended_by) values(m.club_id,m.actor_id,m.member_id,m.place,m.since,member_internal.club_now(m.club_id),p_by);end if;
 delete from public.club_members x where x.club_id=m.club_id and x.actor_id=m.actor_id;
 perform member_internal.forget_club_notices(m.club_id,m.member_id);
 delete from public.club_endings e where e.ending_id in (select o.ending_id from public.club_endings o where o.ended_at<now()-interval '30 days' order by o.ended_at limit 50 for update skip locked);
end $$;
create or replace function member_internal.keep_apart() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.page_chats c where c.member_id=new.member_id)
  or exists(select 1 from public.messages t join public.club_rooms r on r.chat_id=t.chat_id where t.writer_id=new.member_id) then
  insert into public.closed_apart(member_id,actor_id,blocked_since,muted) select new.member_id,x.actor_id,min(x.since),bool_or(x.muted)
   from (select b.blocked_actor_id actor_id,b.created_at since,false muted from public.member_blocks b where b.blocker_actor_id=new.actor_id
    union all select b.blocker_actor_id,b.created_at,false from public.member_blocks b where b.blocked_actor_id=new.actor_id
    union all select m.muter_actor_id,null,true from public.member_mutes m where m.muted_actor_id=new.actor_id) x group by x.actor_id;end if;
 return null;
end $$;

-- Whose messages a reader doesn't find in a room, by the member id that wrote them, and since when a block. for_good: a mute of a profile that has closed since, which nobody can take back.
create function member_internal.kept_apart(p_actor uuid) returns table(member_id uuid,blocked_since timestamptz,for_good boolean)
language sql stable security definer set search_path='' as $$
 select p.member_id,min(x.since),false from (select b.blocked_actor_id actor_id,b.created_at since from public.member_blocks b where b.blocker_actor_id=p_actor
   union all select b.blocker_actor_id,b.created_at from public.member_blocks b where b.blocked_actor_id=p_actor union all select m.muted_actor_id,null from public.member_mutes m where m.muter_actor_id=p_actor) x
  join public.member_profiles p on p.actor_id=x.actor_id and p.closed_at is null group by p.member_id
 union all select x.member_id,x.blocked_since,x.muted from public.closed_apart x where x.actor_id=p_actor $$;
-- The rooms that are there for this person, or one of them (`roomState`). since: when they came in. seen_at: how far they have read.
create function member_internal.rooms_of(p_mine public.member_profiles,p_chat uuid) returns table(chat_id uuid,club_id uuid,name text,state text,since timestamptz,seen_at timestamptz)
language plpgsql stable security definer set search_path='' as $$ begin return query
 with held as materialized (select r.chat_id,m.club_id,m.actor_id,m.member_id from public.club_members m join public.club_rooms r on r.club_id=m.club_id where m.member_id=p_mine.member_id and (p_chat is null or r.chat_id=p_chat))
 select h.chat_id,c.club_id,c.name,case when c.closed_at is null then 'open' else 'closed' end,p.since,k.seen_at
 from held h join public.clubs c on c.club_id=h.club_id cross join lateral member_internal.club_place(h.actor_id,h.club_id) p left join public.room_marks k on k.chat_id=h.chat_id and k.member_id=h.member_id
 where p.place in ('member','organiser') and not member_internal.is_hidden('club',c.club_id);end $$;
-- What a reader finds in a room (`showsInRoom`), newest first. p_outs: whose messages are left out. p_new: only what counts as unread.
create function member_internal.room_finds(p_mine public.member_profiles,p_chat uuid,p_outs uuid[],p_from timestamptz,p_before timestamptz,p_new boolean,p_most integer) returns setof public.messages
language plpgsql stable security definer set search_path='' as $$ begin return query
 select t.* from public.messages t where t.chat_id=p_chat and t.written_at>=p_from and t.written_at<coalesce(p_before,'infinity')
  and (t.writer_id=p_mine.member_id or (t.writer_id<>all(p_outs)
   and not coalesce((select not c.agreed from public.member_consents c where c.member_id=t.writer_id and c.purpose='membership' order by c.id desc limit 1),false)))
  and not (p_new and (t.writer_id=p_mine.member_id or t.deleted_at is not null or member_internal.is_hidden('message',t.message_id)))
 order by t.written_at desc limit p_most;end $$;
-- The same for one message.
create function member_internal.room_has(p_mine public.member_profiles,t public.messages,p_outs uuid[]) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from member_internal.rooms_of(p_mine,t.chat_id) r
  cross join lateral member_internal.room_finds(p_mine,r.chat_id,p_outs,greatest(r.since,t.written_at),t.written_at+interval '1 microsecond',false,1)) $$;
create function member_internal.room_message(p_mine public.member_profiles,t public.messages) returns jsonb language sql stable security definer set search_path='' as $$
 select member_internal.message_view(p_mine,t)||jsonb_build_object('by',member_internal.person(t.writer_id)) $$;
-- A room as its reader has it: in a list with the newest message that they find. No room: INBOX_NOT_FOUND.
create function member_internal.room_view(p_mine public.member_profiles,p_chat uuid,p_outs uuid[],p_listed boolean) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r record;t public.messages%rowtype;
begin
 select x.* into r from member_internal.rooms_of(p_mine,p_chat) x where x.chat_id=p_chat;
 if not found then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 select x.* into t from member_internal.room_finds(p_mine,p_chat,p_outs,r.since,null,false,1) x;
 return jsonb_build_object('chatId',p_chat,'other',jsonb_build_object('state','club','clubId',r.club_id,'name',r.name),'state',r.state,'at',member_internal.moment(coalesce(t.written_at,r.since)),
   'unread',(select count(*) from member_internal.room_finds(p_mine,p_chat,p_outs,greatest(r.since,r.seen_at+interval '1 microsecond'),null,true,100)))
  ||case when p_listed then jsonb_build_object('last',member_internal.room_message(p_mine,t)) else '{}' end;
end $$;
-- The target `room` of send_message. Whether the room is there is asked before any wait, and again under the locks.
create function member_internal.send_to_room(p_mine public.member_profiles,p jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare chat uuid:=(p->'to'->>'chatId')::uuid;wine jsonb:=p->'wine';r record;stamp timestamptz;made uuid;
begin
 for turn in 1..2 loop
  select x.* into r from member_internal.rooms_of(p_mine,chat) x;
  if not found then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
  if r.state='closed' then raise exception using errcode='PT409',message='INBOX_CLOSED';end if;
  exit when turn=2;
  perform member_internal.hold_profile(p_mine.member_id);
  perform member_internal.lock_item('club',r.club_id);
  perform 1 from public.conversations k where k.chat_id=chat for no key update;
 end loop;
 perform member_internal.assert_can_act(p_mine.actor_id,'message','message');
 if wine<>'null' and member_internal.name_wine((wine->>'wineId')::uuid,(wine->>'editionId')::uuid) is null then raise exception using errcode='42501',message='INBOX_WINE_NOT_FOUND';end if;
 update public.conversations k set at=member_internal.club_now(r.club_id) where k.chat_id=chat returning k.at into stamp;
 insert into public.messages(chat_id,writer_id,text,wine_id,edition_id,written_at) values(chat,p_mine.member_id,p->>'text',(wine->>'wineId')::uuid,(wine->>'editionId')::uuid,stamp) returning message_id into made;
 if p->'photos'<>'[]' then perform member_internal.attach_media(p_mine.actor_id,'message',made,jsonb_build_object('photos',p->'photos','shown','[]'::jsonb));end if;
 return jsonb_build_object('chatId',chat,'messageId',made,'at',member_internal.moment(stamp),'state','open');
end $$;
-- One page of messages of a room.
create function member_internal.read_room_chat(p_mine public.member_profiles,p_chat uuid,p_before timestamptz) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare outs uuid[]:=array(select k.member_id from member_internal.kept_apart(p_mine.actor_id) k);room jsonb:=member_internal.room_view(p_mine,p_chat,outs,false);
begin
 return (with found as (select t.* from member_internal.rooms_of(p_mine,p_chat) r cross join lateral member_internal.room_finds(p_mine,p_chat,outs,r.since,p_before,false,51) t),
  page as (select * from found g order by g.written_at desc limit 50)
 select jsonb_build_object('chat',room,'messages',(select coalesce(jsonb_agg(member_internal.room_message(p_mine,g::public.messages) order by g.written_at),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.written_at)||' '||g.message_id from page g order by g.written_at limit 1) end,'seenByOther',null));
end $$;
-- can_see and could_open for a message in a room. A mute hides nothing from a report. could_open is `wasThere`: it looks past a block, a withdrawn consent and a hidden club.
create function member_internal.room_message_opens(p_viewer uuid,t public.messages,p_club uuid,p_report boolean) returns boolean language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;v record;
begin
 if t.deleted_at is not null or member_internal.is_hidden('message',t.message_id) then return false;end if;
 if p_report then return exists(select 1 from public.club_members m where m.club_id=p_club and m.actor_id=p_viewer and m.place in ('member','organiser') and m.since<=t.written_at)
  or exists(select 1 from public.club_endings e where e.club_id=p_club and e.actor_id=p_viewer and e.place in ('member','organiser') and t.written_at>=e.since and t.written_at<e.ended_at and e.ended_at>now()-interval '30 days');end if;
 select * into mine from public.member_profiles p where p.actor_id=p_viewer and p.closed_at is null;
 v:=member_internal.standing(mine.member_id);
 return v.joined and v.age_confirmed and member_internal.room_has(mine,t,array(select k.member_id from member_internal.kept_apart(p_viewer) k where k.blocked_since is not null));
end $$;

-- The rest is as it was, and knows rooms as well.
create or replace function public.send_message(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;goes jsonb;wine jsonb;pictures jsonb;
 them uuid;chat uuid;stands text;n record;asks boolean;stamp timestamptz;made uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','to','text','wine','photos']
 or p_command-array['kind','to','text','wine','photos']<>'{}' or p_command->'kind'<>'"send"' then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 goes:=p_command->'to';wine:=p_command->'wine';pictures:=p_command->'photos';
 if not coalesce(case goes->>'kind' when 'member' then goes-array['kind','memberId','from']='{}' and (goes->'memberId')::text ~ uuid_shape and (goes->'from')::text ~ uuid_shape
   when 'page' then goes-array['kind','pageId','from']='{}' and (goes->'pageId')::text ~ uuid_shape and (goes->'from')::text ~ uuid_shape
   when 'as_page' then goes-array['kind','chatId','from']='{}' and (goes->'chatId')::text ~ uuid_shape and (goes->'from')::text ~ uuid_shape
   when 'room' then goes-array['kind','chatId','from']='{}' and (goes->'chatId')::text ~ uuid_shape and (goes->'from')::text ~ uuid_shape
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
 if goes->>'kind'='room' then return member_internal.remember(mine.actor_id,'send_message',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','send')||member_internal.send_to_room(mine,p_command));end if;
 if goes->>'kind' in ('page','as_page') or exists(select 1 from public.page_chats c where c.chat_id=(goes->>'chatId')::uuid) then
  if not exists(select 1 from public.surface_switches w where w.kind='producer_page' and w.is_on) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
  return member_internal.remember(mine.actor_id,'send_message',p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','send')||member_internal.send_with_page(mine,p_command));
 end if;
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
 if n.next<>'same_chat' and member_internal.profile_access(mine.actor_id,them) is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 perform member_internal.assert_can_act(mine.actor_id,case when asks then 'message_request' else 'message' end,'message');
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
create or replace function public.mark_chat_seen(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;chat uuid;c record;upto timestamptz;done boolean:=false;p public.page_chats%rowtype;f record;
begin
 perform member_internal.inbox_command(p_operation_key,p_command,'seen',array['chatId','messageId']);
 mine:=member_internal.writer_profile();
 chat:=(p_command->>'chatId')::uuid;
 if exists(select 1 from public.club_rooms x where x.chat_id=chat) then
  select t.written_at into upto from public.messages t where t.message_id=(p_command->>'messageId')::uuid and t.chat_id=chat
   and member_internal.room_has(mine,t,array(select k.member_id from member_internal.kept_apart(mine.actor_id) k));
  if not found then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
  insert into public.room_marks as k(member_id,chat_id,seen_at) values(mine.member_id,chat,upto) on conflict (member_id,chat_id) do update set seen_at=excluded.seen_at where k.seen_at<excluded.seen_at;
  return member_internal.inbox_done(p_operation_key,'seen','chatId',chat,found)||'{"replayed":false}';
 end if;
 if exists(select 1 from public.page_chats x where x.chat_id=chat) then
  perform 1 from public.member_profiles x where x.member_id=mine.member_id and x.closed_at is null for share;
  perform 1 from public.conversations x where x.chat_id=chat for update;
  select * into p from public.page_chats x where x.chat_id=chat;
  f:=member_internal.page_chat_for(mine,p);
  if f.state is not null and f.side='team' and member_internal.is_suspended(mine.actor_id) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
  select t.written_at into upto from public.messages t where t.message_id=(p_command->>'messageId')::uuid and t.chat_id=chat and (f.side='person' or f.finds or t.writer_id<>p.member_id);
  if f.state is null or upto is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
  update public.page_chats x set seen_at=case f.side when 'person' then upto else x.seen_at end,team_seen_at=case f.side when 'team' then upto else x.team_seen_at end
   where x.chat_id=chat and upto>coalesce(case f.side when 'team' then x.team_seen_at else x.seen_at end,'-infinity');
  return member_internal.inbox_done(p_operation_key,'seen','chatId',chat,found)||'{"replayed":false}';
 end if;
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
create or replace function public.read_chat(p_chat_id uuid,p_before text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;c record;body jsonb;p public.page_chats%rowtype;
begin
 if p_chat_id is null then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 select * into place from member_internal.inbox_place(p_before);
 mine:=member_internal.inbox_reader();
 if exists(select 1 from public.club_rooms x where x.chat_id=p_chat_id) then
  return member_internal.inbox_answer('chat',jsonb_build_object('me',mine.member_id)||member_internal.read_room_chat(mine,p_chat_id,place.at));end if;
 select * into p from public.page_chats x where x.chat_id=p_chat_id;
 if found then return member_internal.inbox_answer('chat',jsonb_build_object('me',mine.member_id)||member_internal.read_page_chat(mine,p,place.at,place.id));end if;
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
create or replace function member_internal.chat_list(p_view text,p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;body jsonb;outs uuid[];
begin
 select * into place from member_internal.inbox_place(p_after);
 mine:=member_internal.inbox_reader();
 outs:=array(select k.member_id from member_internal.kept_apart(mine.actor_id) k);
 with found as (select l.* from (select x.chat_id,x.at,x.silent,null::public.page_chats c from member_internal.listed_chats(mine,p_view='requests') x
    union all select k.chat_id,k.at,false,c from public.page_chats c join public.conversations k on k.chat_id=c.chat_id where p_view='chats' and c.member_id=mine.member_id and c.left_at is null
    -- A room stands there by the newest message that this reader finds.
    union all select r.chat_id,t.written_at,false,null from member_internal.rooms_of(mine,null) r cross join lateral member_internal.room_finds(mine,r.chat_id,outs,r.since,null,false,1) t where p_view='chats') l where p_after is null or (l.at,l.chat_id)<(place.at,place.id) order by l.at desc,l.chat_id desc limit 51),
  page as (select * from found f order by f.at desc,f.chat_id desc limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(case when exists(select 1 from public.club_rooms x where x.chat_id=g.chat_id) then member_internal.room_view(mine,g.chat_id,outs,true) when (g.c).chat_id is not null then member_internal.page_chat_view(mine,g.c,true) else member_internal.chat_view(mine,g.chat_id)||jsonb_build_object('last',(select member_internal.message_view(mine,t) from public.messages t
    where t.chat_id=g.chat_id and (t.writer_id=mine.member_id or not g.silent) order by t.written_at desc limit 1)) end order by g.at desc,g.chat_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.at)||' '||g.chat_id from page g order by g.at,g.chat_id limit 1) end) into body;
 return member_internal.inbox_answer(p_view,body);
end $$;
create or replace function public.read_received_messages(p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;body jsonb;
begin
 select * into place from member_internal.inbox_place(p_after);
 mine:=member_internal.inbox_reader();
 with taken as (select t.message_id,c.other_id,null::uuid page_id from member_internal.chats_of(mine.member_id,null) c join public.messages t on t.chat_id=c.chat_id and t.writer_id=c.other_id
   where (c.state is null or c.silent) and (c.left_at is null or t.written_at<=c.left_at)
   -- isKeptFromPage of inbox/pages.ts. An answer names its page and nobody else.
   union all select t.message_id,null,c.page_id from public.page_chats c join public.messages t on t.chat_id=c.chat_id and t.writer_id<>c.member_id
    where c.member_id=mine.member_id and (c.left_at is not null or not member_internal.page_shows(mine.actor_id,c.page_id,c.team_id))
   -- To the team what was written before the block or the withdrawal that stands, and only when they were there before it too.
   union all select t.message_id,c.member_id,null from public.producer_places s join public.page_chats c on c.team_id=s.team_id join public.conversations k on k.chat_id=c.chat_id and k.at>=clock_timestamp()-interval '30 days' join public.member_profiles w on w.member_id=c.member_id and w.actor_id<>mine.actor_id
     cross join lateral (select least((member_internal.apart(mine.actor_id,c.member_id)).blocked_since,member_internal.withdrawn_since(c.member_id)) since) e
     join public.messages t on t.chat_id=c.chat_id and t.writer_id=c.member_id and t.written_at<e.since
    where s.member_id=mine.member_id and s.until is null and s.since<e.since and not member_internal.is_suspended(mine.actor_id)
   -- isKeptForReport of inbox/rooms.ts. What somebody else took away with the place, or a block, a withdrawal or a hidden club while the place lasts.
   union all select t.message_id,t.writer_id,null from (select m.club_id,m.since,'infinity'::timestamptz until,member_internal.is_hidden('club',m.club_id) lost from public.club_members m where m.member_id=mine.member_id and m.place in ('member','organiser')
      union all select e.club_id,e.since,e.ended_at,true from public.club_endings e where e.member_id=mine.member_id and e.place in ('member','organiser') and e.ended_by='other') s
     join public.club_rooms r on r.club_id=s.club_id join public.messages t on t.chat_id=r.chat_id and t.writer_id<>mine.member_id and t.written_at>=greatest(s.since,clock_timestamp()-interval '30 days') and t.written_at<s.until
     left join member_internal.kept_apart(mine.actor_id) k on k.member_id=t.writer_id
    where (k.blocked_since is null or t.written_at<=k.blocked_since) and (s.lost or k.blocked_since is not null or k.for_good or (select not c.agreed from public.member_consents c where c.member_id=t.writer_id and c.purpose='membership' order by c.id desc limit 1))),
  found as (select t.message_id,t.written_at,x.other_id,x.page_id from taken x join public.messages t on t.message_id=x.message_id where t.deleted_at is null and t.written_at>=clock_timestamp()-interval '30 days' and not member_internal.is_hidden('message',t.message_id) and (p_after is null or (t.written_at,t.message_id)<(place.at,place.id)) order by t.written_at desc,t.message_id desc limit 51),
  page as (select * from found f order by f.written_at desc,f.message_id desc limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(jsonb_build_object('messageId',g.message_id,'at',member_internal.moment(g.written_at),
    'memberId',case when (member_internal.standing(g.other_id)).joined then g.other_id end)||case when g.page_id is null then '{}' else jsonb_build_object('page',member_internal.page_name(g.page_id)) end order by g.written_at desc,g.message_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.written_at)||' '||g.message_id from page g order by g.written_at,g.message_id limit 1) end) into body;
 return member_internal.inbox_answer('received',body);
end $$;
create or replace function member_internal.message_opens(p_viewer uuid,p_message uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select member_internal.page_message_opens(p_viewer,t,c,p_report) from public.messages t join public.page_chats c on c.chat_id=t.chat_id where t.message_id=p_message),
  (select member_internal.room_message_opens(p_viewer,t,r.club_id,p_report) from public.messages t join public.club_rooms r on r.chat_id=t.chat_id where t.message_id=p_message),(select t.deleted_at is null and not member_internal.is_hidden('message',t.message_id)
   and case when p_report then p.member_id=t.writer_id or c.left_at is null or t.written_at<=c.left_at
    else c.state is not null and (p.member_id=t.writer_id or not c.silent) and v.joined and v.age_confirmed end
  from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id and p.actor_id=p_viewer
   cross join lateral member_internal.chats_of(p.member_id,t.chat_id) c cross join lateral member_internal.actor_standing(p_viewer) v
  where t.message_id=p_message),false) $$;
create or replace function public.read_inbox_counts() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.inbox_reader();outs uuid[]:=array(select k.member_id from member_internal.kept_apart(mine.actor_id) k);
begin
 return member_internal.inbox_answer('counts',jsonb_build_object('me',mine.member_id,
  'notices',(select cardinality(s.ones) from member_internal.shown_notices(mine.actor_id,mine.member_id,null,null,member_internal.notices_seen_to(mine.member_id),100) s),
  'chats',(select count(*) from (select 1 from member_internal.listed_chats(mine,false) l where member_internal.unread(mine,l.chat_id)>0
    union all select 1 from public.page_chats c cross join lateral member_internal.page_chat_for(mine,c) f where c.member_id=mine.member_id and f.state is not null and member_internal.page_unread(c,f.side,f.finds)>0
    union all select 1 from member_internal.rooms_of(mine,null) r where exists(select 1 from member_internal.room_finds(mine,r.chat_id,outs,greatest(r.since,r.seen_at+interval '1 microsecond'),null,true,1)) limit 100) x),
  'pages',(select coalesce(jsonb_agg(member_internal.own_page(g.page_id)||jsonb_build_object('chats',(select count(*) from (select 1 from (select c from public.page_chats c join public.conversations k on k.chat_id=c.chat_id
      where c.team_id=s.team_id and k.at>coalesce(c.team_seen_at,'-infinity') and member_internal.page_unread(c,'team',true)>0 offset 0) u cross join lateral member_internal.page_chat_for(mine,u.c) f
     where f.side='team' and f.state is not null and f.finds and not f.quiet limit 100) y)) order by g.name_key collate "C",g.page_id),'[]')
    from public.producer_places s join public.producer_claims t on t.claim_id=s.team_id join public.producer_pages g on g.page_id=t.page_id
    where s.member_id=mine.member_id and s.until is null and not member_internal.is_suspended(mine.actor_id)),
  'requests',(select count(*) from (select 1 from member_internal.listed_chats(mine,true) limit 100) x)));
end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare club uuid;
begin
 if p_kind='producer_page' then return member_internal.page_party(p_actor,p_item)
  or exists(select 1 from public.producer_pages g join public.member_profiles a on a.member_id=g.added_by where g.page_id=p_item and a.actor_id=p_actor)
  or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 -- Whoever is in the club or was in it in the last 30 days, for its room too.
 if p_kind in ('club','club_event','event_note') then
  club:=case p_kind when 'club' then p_item else (select e.club_id from public.club_events e where e.event_id=case p_kind when 'club_event' then p_item else (select n.event_id from public.event_notes n where n.note_id=p_item) end) end;
  return exists(select 1 from public.club_members m where m.club_id=club and m.actor_id=p_actor and m.place in ('member','organiser'))
   or exists(select 1 from public.club_endings e where e.club_id=club and e.actor_id=p_actor and e.place in ('member','organiser') and not e.came_back and e.ended_at>now()-interval '30 days')
   or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
   or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 if p_kind='wine_page' and exists(select 1 from public.wine_page_checks c join public.member_profiles a on a.member_id=c.checked_by where c.wine_id=p_item and a.actor_id=p_actor) then return true;end if;
 if p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and member_internal.page_party(p_actor,t.page_id)) then return true;end if;
 if p_kind='lesson' and exists(select 1 from public.lessons l where l.lesson_id=p_item and member_internal.page_party(p_actor,l.page_id)) then return true;end if;
 if p_kind='message' then
  club:=(select r.club_id from public.messages t join public.club_rooms r on r.chat_id=t.chat_id where t.message_id=p_item);
  if club is not null and member_internal.is_party(p_actor,'club',club) then return true;end if;end if;
 -- In a chat with a page, the person, and everybody who is or was with the page.
 if p_kind='message' and exists(select 1 from public.messages t join public.page_chats c on c.chat_id=t.chat_id join public.member_profiles a on a.member_id=c.member_id
  where t.message_id=p_item and (a.actor_id=p_actor or member_internal.page_party(p_actor,c.page_id))) then return true;end if;
 return member_internal.is_party_but_pages(p_actor,p_kind,p_item);
end $$;
create or replace function member_internal.events_view(mine public.member_profiles,p jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare view text:=p->>'view';list text:=p->>'list';past boolean:=coalesce(p->>'when'='past',false);c public.clubs%rowtype;e public.club_events%rowtype;w public.event_wines%rowtype;
 me record;mark record;ids uuid[];is_in boolean;answer jsonb;
begin
 if view<>'event' then
  mark:=member_internal.page_after('EVENTS',p->>'after');
  if not p ? 'after' and (view in ('guests','notes') or p->>'when'='coming') then mark.at:='-infinity';end if;
 end if;
 if p ? 'eventId' then
  select * into e from public.club_events x where x.event_id=(p->>'eventId')::uuid;
  me:=member_internal.event_standing(e,mine.actor_id);
  if not me.opens then perform member_internal.refuse_event('EVENTS_NOT_FOUND');end if;
  select * into c from public.clubs x where x.club_id=e.club_id;
 end if;
 if view='event' then
  answer:=member_internal.event_card(e)||jsonb_build_object('about',e.about,'blind',e.blind,'eventVersion',e.version,
   'address',case when e.cancelled_at is null and (me.place='organiser' or (me.seat='going' and not me.ended)) then e.address end,
   'wines',(select coalesce(jsonb_agg(jsonb_build_object('pourId',x.pour_id,'shownAt',member_internal.moment(x.shown_at),
     'wine',case when x.shown_at is not null or me.place='organiser' then member_internal.name_wine(x.wine_id,x.edition_id) end) order by x.position),'[]') from public.event_wines x where x.event_id=e.event_id),
   'me',case when mine.member_id is not null then jsonb_build_object('memberId',mine.member_id,'place',case me.place when 'removed' then 'none' else me.place end,
    'seat',case when me.seat in ('going','waiting') then me.seat else 'none' end,'since',case when me.seat in ('going','waiting') then member_internal.moment(me.since) end,'can',me.can) end);
 elsif view in ('club_events','my_events') then
  if view='club_events' then
   select * into c from public.clubs x where x.club_id=(p->>'clubId')::uuid;
   if not found or not member_internal.club_opens(mine.actor_id,c) then perform member_internal.refuse_club('CLUBS_NOT_FOUND');end if;
   is_in:=(member_internal.club_place(mine.actor_id,c.club_id)).place in ('member','organiser');
   ids:=array(select x.event_id from public.club_events x where x.club_id=c.club_id and (is_in or x.audience='everyone'));
  else ids:=array(select x.event_id from public.event_rsvps x where x.actor_id=mine.actor_id union select x.event_id from public.event_notes x where x.actor_id=mine.actor_id and x.deleted_at is null);end if;
  -- One person's rows or one club's, sorted first, so that each is asked only until the page is full.
  with found as (select o.e,o.n,s.seat from (select x e,row_number() over(order by x.starts_at,x.event_id)*case when past then -1 else 1 end n from public.club_events x
    where x.event_id=any(ids) and (x.ends_at<=clock_timestamp())=past and case when past then (x.starts_at,x.event_id)<(mark.at,mark.id) else (x.starts_at,x.event_id)>(mark.at,mark.id) end order by 2 offset 0) o
   cross join lateral member_internal.event_standing(o.e,mine.actor_id) s where s.opens and (view='club_events' or s.seat in ('going','waiting')
    or exists(select 1 from public.event_notes t where t.event_id=(o.e).event_id and t.actor_id=mine.actor_id and t.deleted_at is null)) order by o.n limit 51)
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark((f.e).starts_at,(f.e).event_id),'r',case when view='club_events' then member_internal.event_card(f.e)
    else jsonb_build_object('event',member_internal.event_card(f.e),'seat',case when f.seat in ('going','waiting') then f.seat else 'none' end) end) order by f.n)) into answer from found f;
 elsif view='wine_events' then
  -- The clubs are asked first in one go, only to pass over the many that this reader can't open.
  with found as (select o.w,o.e,n.wine from (select x w,t e from public.event_wines x join public.club_events t on t.event_id=x.event_id join public.clubs k on k.club_id=t.club_id
     where x.wine_id=any(member_internal.wine_ids((p->>'wine')::uuid)) and (not p ? 'edition' or x.edition_id=any(member_internal.wine_edition_ids((p->>'edition')::uuid))) and x.shown_at is not null and t.cancelled_at is null
      and (x.shown_at,x.pour_id)<(mark.at,mark.id) and ((t.audience='everyone' and k.access<>'private' and k.closed_at is null) or exists(select 1 from public.club_members m where m.club_id=k.club_id and m.actor_id=mine.actor_id))
     order by x.shown_at desc,x.pour_id desc offset 0) o cross join lateral (select member_internal.name_wine((o.w).wine_id,(o.w).edition_id) wine) n
   where n.wine is not null and (member_internal.event_standing(o.e,mine.actor_id)).opens limit 51)
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark((f.w).shown_at,(f.w).pour_id),'r',jsonb_build_object('event',member_internal.event_card(f.e),'pourId',(f.w).pour_id,
    'shownAt',member_internal.moment((f.w).shown_at),'wine',f.wine)) order by (f.w).shown_at desc,(f.w).pour_id desc)) into answer from found f;
 elsif view='guests' then
  if me.place<>'organiser' and not (list='going' and me.seat='going') then perform member_internal.refuse_event(case when list='going' then 'EVENTS_NOT_GUEST' else 'EVENTS_NOT_ORGANISER' end);end if;
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.since,x.member_id),'r',jsonb_build_object('person',member_internal.person(x.member_id),'since',member_internal.moment(x.since),
    'canChange',me.place='organiser' and x.place='member' and c.closed_at is null)) order by x.since,x.member_id)) into answer
   from (select r.member_id,r.since,m.place from public.event_rsvps r join public.club_members m on m.club_id=e.club_id and m.actor_id=r.actor_id and m.place in ('member','organiser')
    where r.event_id=e.event_id and r.seat=list and not (list='kept_out' and m.place='organiser') and (r.since,r.member_id)>(mark.at,mark.id) and not member_internal.blocked_between(r.actor_id,mine.actor_id)
     and (member_internal.standing(r.member_id)).joined order by r.since,r.member_id limit 51) x;
 elsif view='notes' then
  select * into w from public.event_wines x where x.event_id=e.event_id and x.pour_id=(p->>'pourId')::uuid;
  if not found then perform member_internal.refuse_event('EVENTS_WINE_NOT_FOUND');end if;
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.written_at,x.note_id),'r',jsonb_build_object('noteId',x.note_id,'words',x.words,'halfStars',x.half_stars,
    'writtenAt',member_internal.moment(x.written_at),'person',member_internal.person(x.member_id),'mine',x.actor_id=mine.actor_id)) order by x.written_at,x.note_id)) into answer
   from (select * from public.event_notes n where n.pour_id=w.pour_id and (n.written_at,n.note_id)>(mark.at,mark.id) and (n.actor_id=mine.actor_id or (w.shown_at is not null and me.takes_part and not member_internal.is_hidden('event_note',n.note_id)
     and not member_internal.blocked_between(n.actor_id,mine.actor_id) and (select not s.consent_withdrawn and not (s.joined and member_internal.has_muted(mine.actor_id,n.actor_id)) from member_internal.standing(n.member_id) s)))
     order by n.written_at,n.note_id limit 51) x;
 else
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.written_at,x.note_id),'r',jsonb_build_object('noteId',x.note_id,'words',x.words,'halfStars',x.half_stars,'writtenAt',member_internal.moment(x.written_at),
    'eventId',x.event_id,'title',case when not (member_internal.is_hidden('club_event',x.event_id) or member_internal.is_hidden('club',t.club_id)) then t.title end,'time',member_internal.event_time(t),'pourId',x.pour_id,
    'wine',case when o.shown_at is not null then member_internal.name_wine(o.wine_id,o.edition_id) end)) order by x.written_at desc,x.note_id desc)) into answer
   from (select * from public.event_notes n where n.actor_id=mine.actor_id and n.deleted_at is null and (n.written_at,n.note_id)<(mark.at,mark.id) order by n.written_at desc,n.note_id desc limit 51) x
    join public.club_events t on t.event_id=x.event_id join public.event_wines o on o.pour_id=x.pour_id;
 end if;
 return member_internal.safety_answer(view,answer);
end $$;

-- The club's page knows the club and not the chat.
create function public.read_room(p_club_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;
begin
 if p_club_id is null then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 mine:=member_internal.inbox_reader();
 return member_internal.inbox_answer('room',jsonb_build_object('me',mine.member_id,'room',member_internal.room_view(mine,(select r.chat_id from public.club_rooms r where r.club_id=p_club_id),
  array(select k.member_id from member_internal.kept_apart(mine.actor_id) k),false)));
end $$;

revoke all on function member_internal.give_room(public.clubs),member_internal.open_room(),member_internal.kept_apart(uuid),member_internal.rooms_of(public.member_profiles,uuid),
 member_internal.room_finds(public.member_profiles,uuid,uuid[],timestamptz,timestamptz,boolean,integer),member_internal.room_has(public.member_profiles,public.messages,uuid[]),
 member_internal.room_message(public.member_profiles,public.messages),member_internal.room_view(public.member_profiles,uuid,uuid[],boolean),member_internal.send_to_room(public.member_profiles,jsonb),
 member_internal.read_room_chat(public.member_profiles,uuid,timestamptz),member_internal.room_message_opens(uuid,public.messages,uuid,boolean),public.read_room(uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_room(uuid) to authenticated;
notify pgrst,'reload schema';
