-- 0246: chats between a person and the team that runs a producer's page. The contract is src/domains/pilot/inbox/pages.ts, with CHATS and WHO ACTED of
-- producers/port.ts and the rule on photos in media/port.ts. Additive: two tables, and a second kind of conversation. Requires 0245.
-- Replaces send_message, mark_chat_seen, leave_chat, read_chat, chat_list, read_received_messages and message_opens of 0216, read_inbox_counts of 0229, lock_case of 0232,
-- is_unsigned of 0241, written_as and is_party of 0243, and attach_media of 0206.
--
-- ONE FOR A PERSON AND A TEAM. The person's first message makes it, and the page never writes first. After they left, or under another team, their next message
-- makes a new one. Nobody has a row in conversation_members for it, so a message names its chat and its writer, each by a key of its own.
-- WHO. The person, and whoever is on that team while it runs the page. That is asked on every read and for every message, and written down nowhere.
-- WHO ANSWERED. The person is never told, nor that it was another one. An answer is a message whose writer isn't the person of the chat: written_as_page says so,
-- and with it no report waits for a lock of the writer, nobody else sees a suspension over an answer, and its photos have no other use.
-- A CLOSED PROFILE. Blocks and mutes are kept by account. One made later would tell whose profile it was, and so would undoing one. So when somebody who wrote to a
-- page closes their profile, closed_apart keeps who stood in a block with them, since when, and who had muted them.
--
-- LOCKS. To a page: the account, one's own profile, the page, the person's chat with it, the switch of pages, the person, the switch of messages. As the page: the account, one's own
-- profile, the two people, the page, the chat, the switch of pages, the writer, the switch of messages, the photos. A mark takes one's own profile and the chat, and leaving the chat alone.
-- A profile that closes locks no chat with a page, and nothing of anybody else.
-- REFUSALS, besides those of 0216: 42501 PRODUCER_NOT_FOUND, PRODUCER_NOT_ON_TEAM, PRODUCER_HIDDEN and SAFETY_SUSPENDED, PT409 PRODUCER_NO_TEAM.
do $$begin
 if to_regclass('public.listing_history') is null then
  raise exception using errcode='55000',message='PAGE_CHATS_REQUIRES_0245';end if;
end $$;
-- Only the first lock waits. Readers hold the first tables in either order, so a second wait could end in a deadlock with one of them. If another is busy, the file stops with 55P03
-- before it changes anything: run it again.
do $$begin
 lock table public.messages in access exclusive mode;
 lock table public.conversations,public.conversation_members in access exclusive mode nowait;
 lock table public.member_profiles,public.producer_pages,public.producer_claims in share row exclusive mode nowait;
end $$;

alter table public.conversations drop constraint conversations_kind_check,add constraint conversations_kind_check check(kind in ('members','page'));
-- The keys say what the one they replace said, without the side of a chat of two.
alter table public.messages drop constraint messages_chat_id_writer_id_fkey,add constraint messages_chat_id_fkey foreign key(chat_id) references public.conversations(chat_id) on delete restrict,
 add constraint messages_writer_id_fkey foreign key(writer_id) references public.member_profiles(member_id) on delete restrict;
-- team_id: the accepted claim it was begun with. `answered`: somebody on the team has written in it, whatever became of that. Two marks: the person's, and one for the whole team.
create table public.page_chats (
 chat_id uuid primary key references public.conversations(chat_id) on delete restrict,
 page_id uuid not null references public.producer_pages(page_id) on delete restrict,
 team_id uuid not null references public.producer_claims(claim_id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 answered boolean not null default false,
 left_at timestamptz,
 seen_at timestamptz,
 team_seen_at timestamptz
);
create unique index page_chats_going_idx on public.page_chats(member_id,team_id) where left_at is null;
create index page_chats_member_idx on public.page_chats(member_id);
create index page_chats_team_idx on public.page_chats(team_id);
create index page_chats_page_idx on public.page_chats(page_id);
-- actor_id has no key: that would hold the other person's row, and two accounts that are deleted at once would wait for each other. A row of `actors` is never removed.
create table public.closed_apart (
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 actor_id uuid not null,
 blocked_since timestamptz,
 muted boolean not null,
 primary key(member_id,actor_id),
 check(muted or blocked_since is not null)
);
alter table public.page_chats enable row level security;
alter table public.closed_apart enable row level security;
revoke all on public.page_chats,public.closed_apart from public,anon,authenticated,service_role;

create function member_internal.keep_apart() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.page_chats c where c.member_id=new.member_id) then
  insert into public.closed_apart(member_id,actor_id,blocked_since,muted) select new.member_id,x.actor_id,min(x.since),bool_or(x.muted)
   from (select b.blocked_actor_id actor_id,b.created_at since,false muted from public.member_blocks b where b.blocker_actor_id=new.actor_id
    union all select b.blocker_actor_id,b.created_at,false from public.member_blocks b where b.blocked_actor_id=new.actor_id
    union all select m.muter_actor_id,null,true from public.member_mutes m where m.muted_actor_id=new.actor_id) x group by x.actor_id;end if;
 return null;
end $$;
create trigger member_profiles_end_page_chats_trg after update of closed_at on public.member_profiles for each row when (old.closed_at is null and new.closed_at is not null)
 execute function member_internal.keep_apart();
-- What stands between a reader and somebody else: since when a block, whoever made it, and whether the reader muted them. With a closed profile: what stood when it closed.
create function member_internal.apart(p_actor uuid,p_member uuid,out blocked_since timestamptz,out muted boolean) language plpgsql stable security definer set search_path='' as $$
declare them uuid;
begin
 select p.actor_id into them from public.member_profiles p where p.member_id=p_member and p.closed_at is null;
 if found then
  blocked_since:=(select min(b.created_at) from public.member_blocks b where (b.blocker_actor_id=p_actor and b.blocked_actor_id=them) or (b.blocker_actor_id=them and b.blocked_actor_id=p_actor));
  muted:=member_internal.has_muted(p_actor,them);
 else
  select x.blocked_since,x.muted into blocked_since,muted from public.closed_apart x where x.member_id=p_member and x.actor_id=p_actor;
  muted:=coalesce(muted,false);
 end if;
end $$;
-- Since when this member id has withdrawn consent, if it has.
create function member_internal.withdrawn_since(p_member uuid) returns timestamptz language sql stable security definer set search_path='' as $$
 select min(c.recorded_at) from public.member_consents c where c.member_id=p_member and c.purpose='membership' and not c.agreed
  and c.id>coalesce((select max(a.id) from public.member_consents a where a.member_id=p_member and a.purpose='membership' and a.agreed),0) $$;

-- Whether readers see a page on it in place of a person. Of a message its chat and its writer say so: the person in a chat with a page writes as themselves.
create function member_internal.written_as_page(p_kind text,p_item uuid) returns boolean language plpgsql stable security definer set search_path='' as $$ begin
 return case p_kind when 'producer_page' then true when 'post' then exists(select 1 from public.posts t where t.post_id=p_item and t.page_id is not null)
  when 'message' then exists(select 1 from public.messages t join public.page_chats c on c.chat_id=t.chat_id and c.member_id<>t.writer_id where t.message_id=p_item) else false end;end $$;
-- To the team, who read its name while a moderator hides it too.
create function member_internal.own_page(p_page uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('pageId',g.page_id,'name',g.name,'hidden',member_internal.is_hidden('producer_page',g.page_id)) from public.producer_pages g where g.page_id=p_page $$;

-- personsPageChat and teamsPageChat of inbox/pages.ts. No `state`: it answers as one that does not exist. `finds`: whether this reader finds what the other side wrote.
-- `quiet`: the reader muted the person. `closed`: what send answers in it then. That a suspended person reads nothing of a team is for the caller to say.
create function member_internal.page_chat_for(p_mine public.member_profiles,c public.page_chats,out side text,out state text,out finds boolean,out quiet boolean,out closed text)
language plpgsql stable security definer set search_path='' as $$
declare same boolean:=c.team_id is not distinct from member_internal.page_team(c.page_id);hid boolean:=member_internal.is_hidden('producer_page',c.page_id);them record;a record;
begin
 if c.member_id=p_mine.member_id then
  side:='person';quiet:=false;finds:=member_internal.page_shows(p_mine.actor_id,c.page_id,c.team_id);closed:=case when hid or not same then 'PRODUCER_NO_TEAM' else 'INBOX_CLOSED' end;
  state:=case when c.left_at is not null then null when not same or hid or member_internal.page_role(c.member_id,c.page_id) is not null then 'closed' when c.answered then 'open' else 'waiting' end;
  return;
 end if;
 if not same or member_internal.page_role(p_mine.member_id,c.page_id) is null then return;end if;
 select p.actor_id,s.joined,s.consent_withdrawn into them from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p.member_id=c.member_id;
 a:=member_internal.apart(p_mine.actor_id,c.member_id);
 if them.actor_id=p_mine.actor_id or a.blocked_since is not null then return;end if;
 finds:=not them.consent_withdrawn;
 if not c.answered and not (finds and exists(select 1 from public.messages t where t.chat_id=c.chat_id and t.writer_id=c.member_id and t.deleted_at is null and not member_internal.is_hidden('message',t.message_id))) then return;end if;
 side:='team';quiet:=a.muted;closed:=case when hid then 'PRODUCER_HIDDEN' else 'INBOX_CLOSED' end;
 state:=case when hid or c.left_at is not null or not them.joined or them.consent_withdrawn or member_internal.page_role(c.member_id,c.page_id) is not null then 'closed' when c.answered then 'open' else 'waiting' end;
end $$;
-- What the other side wrote after the reader's mark, or after the team's, and the reader finds.
create function member_internal.page_unread(c public.page_chats,p_side text,p_counts boolean) returns integer language plpgsql stable security definer set search_path='' as $$ begin
 if not p_counts then return 0;end if;
 return (select count(*) from (select 1 from public.messages t where t.chat_id=c.chat_id and (t.writer_id=c.member_id)=(p_side='team') and t.written_at>coalesce(case p_side when 'team' then c.team_seen_at else c.seen_at end,'-infinity')
  and t.deleted_at is null and not member_internal.is_hidden('message',t.message_id) limit 100) x);end $$;
-- To the person an answer of a page that doesn't show to them is `removed`. The team reads who wrote each answer.
create function member_internal.page_message(p_mine public.member_profiles,c public.page_chats,p_side text,p_finds boolean,t public.messages) returns jsonb language sql stable security definer set search_path='' as $$
 select case when p_side='team' then member_internal.message_view(p_mine,t)||jsonb_build_object('by',case when t.writer_id<>c.member_id then member_internal.person(t.writer_id) end)
  when p_finds or t.writer_id=c.member_id then member_internal.message_view(p_mine,t)
  else jsonb_build_object('messageId',t.message_id,'mine',false,'at',member_internal.moment(t.written_at),'state','removed') end $$;
-- A chat as its reader has it: in a list with the newest message that they find, and on its own, to the team, with the page that they write as.
create function member_internal.page_chat_view(p_mine public.member_profiles,c public.page_chats,p_listed boolean) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('chatId',c.chat_id,'state',f.state,'at',member_internal.moment(k.at),'unread',member_internal.page_unread(c,f.side,f.finds and not f.quiet),
   'other',case f.side when 'team' then member_internal.person(c.member_id) else member_internal.page_name(c.page_id) end)
  ||case when p_listed then jsonb_build_object('last',(select member_internal.page_message(p_mine,c,f.side,f.finds,t) from public.messages t
    where t.chat_id=c.chat_id and (f.side='person' or f.finds or t.writer_id<>c.member_id) order by t.written_at desc limit 1))
   when f.side='team' then jsonb_build_object('as',member_internal.own_page(c.page_id)) else '{}' end
 from public.conversations k cross join lateral member_internal.page_chat_for(p_mine,c) f where k.chat_id=c.chat_id $$;

-- Whether a first message to a page goes out, for read_chat_with_page and for send_message. It answers the chat that goes on, or an empty row.
create function member_internal.chat_with_page(p_mine public.member_profiles,p_page uuid) returns public.page_chats language plpgsql stable security definer set search_path='' as $$
declare team uuid:=member_internal.page_team(p_page);c public.page_chats%rowtype;
begin
 if not exists(select 1 from public.producer_pages g where g.page_id=p_page) or member_internal.is_hidden('producer_page',p_page) then raise exception using errcode='42501',message='PRODUCER_NOT_FOUND';end if;
 if team is null then raise exception using errcode='PT409',message='PRODUCER_NO_TEAM';end if;
 if member_internal.page_role(p_mine.member_id,p_page) is not null then raise exception using errcode='22023',message='INBOX_SELF';end if;
 select * into c from public.page_chats x where x.member_id=p_mine.member_id and x.team_id=team and x.left_at is null;
 return c;
end $$;
-- The targets `page` and `as_page` of send_message, and `chat` for a chat with a page. Everything that can refuse is asked before any wait, and again under the locks.
create function member_internal.send_with_page(p_mine public.member_profiles,p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare what text:=p->'to'->>'kind';page uuid:=(p->'to'->>'pageId')::uuid;wine jsonb:=p->'wine';c public.page_chats%rowtype;f record;asks boolean;stamp timestamptz;made uuid;
begin
 for turn in 1..2 loop
  if what='page' then c:=member_internal.chat_with_page(p_mine,page);
  else
   select * into c from public.page_chats x where x.chat_id=(p->'to'->>'chatId')::uuid;
   f:=member_internal.page_chat_for(p_mine,c);page:=c.page_id;
   if f.state is null or (f.side='team')<>(what='as_page') then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
   if f.state='closed' then raise exception using errcode=case f.closed when 'PRODUCER_HIDDEN' then '42501' else 'PT409' end,message=f.closed;end if;
  end if;
  exit when turn=2;
  perform 1 from public.member_profiles m where m.member_id=p_mine.member_id and m.closed_at is null for share;
  if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
  if what='as_page' then perform member_internal.lock_pair(p_mine.actor_id,c.member_id);end if;
  perform member_internal.lock_item('producer_page',page);
  perform 1 from public.conversations k where k.chat_id=c.chat_id for update;
 end loop;
 asks:=what<>'as_page' and not coalesce(c.answered,false);
 if what='as_page' then perform member_internal.assert_page_act(p_mine.member_id,page,'message');
 else
  perform 1 from public.surface_switches w where w.kind='producer_page' and w.is_on for share;
  if not found then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 end if;
 perform member_internal.assert_can_act(p_mine.actor_id,case when asks then 'message_request' else 'message' end,'message');
 if asks and p->'photos'<>'[]' then raise exception using errcode='PT409',message='INBOX_PHOTOS_LATER';end if;
 if wine<>'null' and member_internal.name_wine((wine->>'wineId')::uuid,(wine->>'editionId')::uuid) is null then raise exception using errcode='42501',message='INBOX_WINE_NOT_FOUND';end if;
 if c.chat_id is null then
  insert into public.conversations(kind,at) values('page',clock_timestamp()) returning chat_id,at into c.chat_id,stamp;
  insert into public.page_chats(chat_id,page_id,team_id,member_id) values(c.chat_id,page,member_internal.page_team(page),p_mine.member_id);
 else
  -- Later than every message before it, also when the clock steps back.
  update public.conversations k set at=greatest(clock_timestamp(),k.at+interval '1 microsecond') where k.chat_id=c.chat_id returning k.at into stamp;
  if what='as_page' then update public.page_chats x set answered=true where x.chat_id=c.chat_id and not x.answered;end if;
 end if;
 insert into public.messages(chat_id,writer_id,text,wine_id,edition_id,written_at) values(c.chat_id,p_mine.member_id,p->>'text',(wine->>'wineId')::uuid,(wine->>'editionId')::uuid,stamp) returning message_id into made;
 if p->'photos'<>'[]' then perform member_internal.attach_media(p_mine.actor_id,'message',made,jsonb_build_object('photos',p->'photos','shown','[]'::jsonb));end if;
 return jsonb_build_object('chatId',c.chat_id,'messageId',made,'at',member_internal.moment(stamp),'state',case when asks then 'waiting' else 'open' end);
end $$;
-- One page of messages of a chat with a page, to either side.
create function member_internal.read_page_chat(p_mine public.member_profiles,c public.page_chats,p_at timestamptz,p_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare f record:=member_internal.page_chat_for(p_mine,c);
begin
 if f.state is null then raise exception using errcode='42501',message='INBOX_NOT_FOUND';end if;
 if f.side='team' and member_internal.is_suspended(p_mine.actor_id) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
 return (with found as (select t.* from public.messages t where t.chat_id=c.chat_id and (f.side='person' or f.finds or t.writer_id<>c.member_id) and (p_at is null or (t.written_at,t.message_id)<(p_at,p_id)) order by t.written_at desc limit 51),
  page as (select * from found g order by g.written_at desc limit 50)
 select jsonb_build_object('chat',member_internal.page_chat_view(p_mine,c,false),
  'messages',(select coalesce(jsonb_agg(member_internal.page_message(p_mine,c,f.side,f.finds,g::public.messages) order by g.written_at),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.written_at)||' '||g.message_id from page g order by g.written_at limit 1) end,
  'seenByOther',case when f.side='team' and member_internal.person(c.member_id)->>'state'='member' then
   (select t.message_id from public.messages t where t.chat_id=c.chat_id and t.writer_id<>c.member_id and t.written_at<=c.seen_at order by t.written_at desc limit 1) end));
end $$;
-- can_see and could_open for a message in a chat with a page. A report looks past leaving, a block, a withdrawn consent, a hidden page and a claim that was false.
create function member_internal.page_message_opens(p_viewer uuid,t public.messages,c public.page_chats,p_report boolean) returns boolean language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;f record;v record:=member_internal.actor_standing(p_viewer);
begin
 if t.deleted_at is not null or member_internal.is_hidden('message',t.message_id) then return false;end if;
 select * into mine from public.member_profiles p where p.actor_id=p_viewer and p.closed_at is null;
 if p_report then return exists(select 1 from public.member_profiles p where p.actor_id=p_viewer and p.member_id in (c.member_id,t.writer_id))
  or (t.writer_id=c.member_id and c.team_id=member_internal.page_team(c.page_id) and member_internal.page_role(mine.member_id,c.page_id) is not null);end if;
 f:=member_internal.page_chat_for(mine,c);
 return coalesce(f.state is not null and v.joined and v.age_confirmed and (f.finds or (t.writer_id=c.member_id)=(f.side='person')) and not (f.side='team' and member_internal.is_suspended(p_viewer)),false);
end $$;

-- The rest is as it was, and knows these chats as well.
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
create or replace function public.leave_chat(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;chat uuid;side public.conversation_members%rowtype;gone timestamptz;p public.page_chats%rowtype;
begin
 if jsonb_typeof(p_command->'onlyRequest') is distinct from 'boolean' then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 perform member_internal.inbox_command(p_operation_key,p_command-'onlyRequest','leave',array['chatId']);
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('INBOX',mine.actor_id,'leave_chat',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 chat:=(p_command->>'chatId')::uuid;
 -- A chat with a page is the person's to leave. To its team, as to everybody else, it isn't there.
 select * into p from public.page_chats x where x.chat_id=chat and x.member_id=mine.member_id;
 if found then
  perform 1 from public.conversations x where x.chat_id=chat for update;
  if p.left_at is null and p_command->'onlyRequest'='true' then raise exception using errcode='PT409',message='INBOX_ANSWERED';end if;
  update public.page_chats x set left_at=greatest(clock_timestamp(),c.at) from public.conversations c where c.chat_id=x.chat_id and x.chat_id=chat and x.left_at is null;
  return member_internal.remember(mine.actor_id,'leave_chat',p_operation_key,p_command,member_internal.inbox_done(p_operation_key,'leave','chatId',chat,found));
 end if;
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
create or replace function public.read_chat(p_chat_id uuid,p_before text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;c record;body jsonb;p public.page_chats%rowtype;
begin
 if p_chat_id is null then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 select * into place from member_internal.inbox_place(p_before);
 mine:=member_internal.inbox_reader();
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
declare mine public.member_profiles%rowtype;place record;body jsonb;
begin
 select * into place from member_internal.inbox_place(p_after);
 mine:=member_internal.inbox_reader();
 with found as (select l.* from (select x.chat_id,x.at,x.silent,null::public.page_chats c from member_internal.listed_chats(mine,p_view='requests') x
    union all select k.chat_id,k.at,false,c from public.page_chats c join public.conversations k on k.chat_id=c.chat_id where p_view='chats' and c.member_id=mine.member_id and c.left_at is null) l where p_after is null or (l.at,l.chat_id)<(place.at,place.id) order by l.at desc,l.chat_id desc limit 51),
  page as (select * from found f order by f.at desc,f.chat_id desc limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(case when (g.c).chat_id is not null then member_internal.page_chat_view(mine,g.c,true) else member_internal.chat_view(mine,g.chat_id)||jsonb_build_object('last',(select member_internal.message_view(mine,t) from public.messages t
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
    where s.member_id=mine.member_id and s.until is null and s.since<e.since and not member_internal.is_suspended(mine.actor_id)),
  found as (select t.message_id,t.written_at,x.other_id,x.page_id from taken x join public.messages t on t.message_id=x.message_id where t.deleted_at is null and t.written_at>=clock_timestamp()-interval '30 days' and not member_internal.is_hidden('message',t.message_id) and (p_after is null or (t.written_at,t.message_id)<(place.at,place.id)) order by t.written_at desc,t.message_id desc limit 51),
  page as (select * from found f order by f.written_at desc,f.message_id desc limit 50)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(jsonb_build_object('messageId',g.message_id,'at',member_internal.moment(g.written_at),
    'memberId',case when (member_internal.standing(g.other_id)).joined then g.other_id end)||case when g.page_id is null then '{}' else jsonb_build_object('page',member_internal.page_name(g.page_id)) end order by g.written_at desc,g.message_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.written_at)||' '||g.message_id from page g order by g.written_at,g.message_id limit 1) end) into body;
 return member_internal.inbox_answer('received',body);
end $$;
create or replace function member_internal.message_opens(p_viewer uuid,p_message uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select member_internal.page_message_opens(p_viewer,t,c,p_report) from public.messages t join public.page_chats c on c.chat_id=t.chat_id where t.message_id=p_message),(select t.deleted_at is null and not member_internal.is_hidden('message',t.message_id)
   and case when p_report then p.member_id=t.writer_id or c.left_at is null or t.written_at<=c.left_at
    else c.state is not null and (p.member_id=t.writer_id or not c.silent) and v.joined and v.age_confirmed end
  from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id and p.actor_id=p_viewer
   cross join lateral member_internal.chats_of(p.member_id,t.chat_id) c cross join lateral member_internal.actor_standing(p_viewer) v
  where t.message_id=p_message),false) $$;
create or replace function public.read_inbox_counts() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.inbox_reader();
begin
 return member_internal.inbox_answer('counts',jsonb_build_object('me',mine.member_id,
  'notices',(select cardinality(s.ones) from member_internal.shown_notices(mine.actor_id,mine.member_id,null,null,member_internal.notices_seen_to(mine.member_id),100) s),
  'chats',(select count(*) from (select 1 from member_internal.listed_chats(mine,false) l where member_internal.unread(mine,l.chat_id)>0
    union all select 1 from public.page_chats c cross join lateral member_internal.page_chat_for(mine,c) f where c.member_id=mine.member_id and f.state is not null and member_internal.page_unread(c,f.side,f.finds)>0 limit 100) x),
  'pages',(select coalesce(jsonb_agg(member_internal.own_page(g.page_id)||jsonb_build_object('chats',(select count(*) from (select 1 from (select c from public.page_chats c join public.conversations k on k.chat_id=c.chat_id
      where c.team_id=s.team_id and k.at>coalesce(c.team_seen_at,'-infinity') and member_internal.page_unread(c,'team',true)>0 offset 0) u cross join lateral member_internal.page_chat_for(mine,u.c) f
     where f.side='team' and f.state is not null and f.finds and not f.quiet limit 100) y)) order by g.name_key collate "C",g.page_id),'[]')
    from public.producer_places s join public.producer_claims t on t.claim_id=s.team_id join public.producer_pages g on g.page_id=t.page_id
    where s.member_id=mine.member_id and s.until is null and not member_internal.is_suspended(mine.actor_id)),
  'requests',(select count(*) from (select 1 from member_internal.listed_chats(mine,true) limit 100) x)));
end $$;
create or replace function member_internal.lock_case(p_actor uuid,p_kind text,p_item uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare writer uuid:=(member_internal.case_facts(p_kind,p_item)).author_member_id;
begin
 if p_kind='comment' then
  perform member_internal.lock_people(array(select p.member_id from public.member_profiles p where p.actor_id=p_actor and p.closed_at is null)||writer||case when t.page_id is null then t.author_member_id end)
   from public.comments c join public.posts t on t.post_id=c.post_id where c.comment_id=p_item;
  perform member_internal.lock_item('post',c.post_id) from public.comments c where c.comment_id=p_item;
 elsif writer is not null and not (p_kind in ('post','message') and member_internal.review_refusal(p_actor,p_kind,p_item) is not null and member_internal.written_as_page(p_kind,p_item)) then
  perform member_internal.lock_pair(p_actor,writer);end if;
 perform member_internal.lock_item(p_kind,p_item);
end $$;
create or replace function member_internal.is_unsigned(p_kind text,p_item uuid,p_at timestamptz) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 return p_kind='wine_price' or (p_kind in ('post','message') and member_internal.written_as_page(p_kind,p_item))
  or exists(select 1 from public.content_reports r join public.member_profiles w on w.member_id=r.author_member_id where r.kind=p_kind and r.item_id=p_item and w.closed_at<=p_at);
end $$;
create or replace function member_internal.written_as(p_kind text,p_item uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('pageId',g.page_id,'name',g.name) from public.producer_pages g where g.page_id=case p_kind
  when 'post' then (select t.page_id from public.posts t where t.post_id=p_item) when 'message' then (select c.page_id from public.messages t join public.page_chats c on c.chat_id=t.chat_id and c.member_id<>t.writer_id where t.message_id=p_item)
  when 'lesson' then (select l.page_id from public.lessons l where l.lesson_id=p_item) end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare club uuid;
begin
 if p_kind='producer_page' then return member_internal.page_party(p_actor,p_item)
  or exists(select 1 from public.producer_pages g join public.member_profiles a on a.member_id=g.added_by where g.page_id=p_item and a.actor_id=p_actor)
  or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 -- Whoever is in the club or was in it in the last 30 days.
 if p_kind in ('club','club_event','event_note') then
  club:=case p_kind when 'club' then p_item else (select e.club_id from public.club_events e where e.event_id=case p_kind when 'club_event' then p_item else (select n.event_id from public.event_notes n where n.note_id=p_item) end) end;
  return exists(select 1 from public.club_members m where m.club_id=club and m.actor_id=p_actor and m.place in ('member','organiser'))
   or exists(select 1 from public.club_endings e where e.club_id=club and e.actor_id=p_actor and e.place in ('member','organiser') and not e.came_back and e.ended_at>now()-interval '30 days')
   or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
   or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 if p_kind='wine_page' and exists(select 1 from public.wine_page_checks c join public.member_profiles a on a.member_id=c.checked_by where c.wine_id=p_item and a.actor_id=p_actor) then return true;end if;
 if p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and member_internal.page_party(p_actor,t.page_id)) then return true;end if;
 if p_kind='lesson' and exists(select 1 from public.lessons l where l.lesson_id=p_item and member_internal.page_party(p_actor,l.page_id)) then return true;end if;
 -- In a chat with a page, the person, and everybody who is or was with the page.
 if p_kind='message' and exists(select 1 from public.messages t join public.page_chats c on c.chat_id=t.chat_id join public.member_profiles a on a.member_id=c.member_id
  where t.message_id=p_item and (a.actor_id=p_actor or member_internal.page_party(p_actor,c.page_id))) then return true;end if;
 return member_internal.is_party_but_pages(p_actor,p_kind,p_item);
end $$;
create or replace function member_internal.attach_media(p_actor uuid,p_kind text,p_item_id uuid,p_photos jsonb) returns void
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';wanted uuid[];shown uuid[];unseen uuid[];
begin
 if p_actor is null or coalesce(p_kind not in ('storage_unit','post','message','producer_page','club'),true) or p_item_id is null or jsonb_typeof(p_photos) is distinct from 'object' or p_photos-array['photos','shown']<>'{}'
 or jsonb_typeof(p_photos->'photos') is distinct from 'array' or jsonb_typeof(p_photos->'shown') is distinct from 'array' then
  raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 if jsonb_array_length(p_photos->'photos')>10 then raise exception using errcode='PT409',message='MEDIA_ITEM_FULL';end if;
 if exists(select 1 from jsonb_array_elements(p_photos->'photos') x where jsonb_typeof(x)<>'object' or not x ?& array['mediaId','description'] or x-array['mediaId','description']<>'{}'
   or coalesce(x->>'mediaId' !~ uuid_shape,true) or jsonb_typeof(x->'description') not in ('null','string')
   or (x->>'description' is not null and not member_internal.photo_text_ok(x->>'description')))
 or exists(select 1 from jsonb_array_elements_text(p_photos->'shown') x where coalesce(x !~ uuid_shape,true)) or jsonb_array_length(p_photos->'shown')>10
 or (select count(distinct x->>'mediaId')<count(*) from jsonb_array_elements(p_photos->'photos') x) then raise exception using errcode='22023',message='MEDIA_REQUEST_INVALID';end if;
 wanted:=array(select (x->>'mediaId')::uuid from jsonb_array_elements(p_photos->'photos') with ordinality l(x,n) order by n);
 shown:=array(select x::uuid from jsonb_array_elements_text(p_photos->'shown') x);
 -- Somebody else's photo that isn't on the item is not waited for: the wait would tell that it exists.
 perform 1 from public.member_media m where m.media_id in (select w.media_id from public.member_media w where w.media_id=any(wanted) and w.owner_actor_id=p_actor
  union select u.media_id from public.member_media_uses u where u.kind=p_kind and u.item_id=p_item_id) order by m.media_id for update;
 -- What stays unseen: each with how many of the ones p_actor can't see come from it on, so the last of those go first.
 unseen:=array(select x.media_id from (select u.media_id,u.position,h.hidden,count(*) filter(where h.hidden) over(order by u.position desc,u.media_id desc) from_here,count(*) over() most
   from public.member_media_uses u join public.member_media m on m.media_id=u.media_id
    cross join lateral (select m.owner_actor_id is distinct from p_actor and member_internal.has_withdrawn(m.owner_actor_id) hidden) h
   where u.kind=p_kind and u.item_id=p_item_id and not u.media_id=any(wanted||shown)) x
  where not (x.hidden and x.from_here<=cardinality(wanted)+x.most-10) order by x.position,x.media_id);
 if exists(select 1 from unnest(wanted) w where not exists(select 1 from public.member_media_uses u where u.kind=p_kind and u.item_id=p_item_id and u.media_id=w)
  and not exists(select 1 from public.member_media m where m.media_id=w and m.owner_actor_id=p_actor and m.stored_at is not null and m.deleted_at is null)) then
  raise exception using errcode='42501',message='MEDIA_NOT_FOUND';end if;
 -- A photo on something that a page says has no other use, on an item of any kind: the other use would name who wrote for the page. Asked now that the photos are held.
 if exists(select 1 from unnest(wanted) w join public.member_media_uses u on u.media_id=w where not exists(select 1 from public.member_media_uses h where h.kind=p_kind and h.item_id=p_item_id and h.media_id=w)
  and (member_internal.written_as_page(p_kind,p_item_id) or member_internal.written_as_page(u.kind,u.item_id))) then raise exception using errcode='42501',message='MEDIA_NOT_FOUND';end if;
 if cardinality(wanted)+cardinality(unseen)>10 then raise exception using errcode='PT409',message='MEDIA_ITEM_FULL';end if;
 insert into public.member_media_uses as u(kind,item_id,media_id,position,description)
  select p_kind,p_item_id,(x->>'mediaId')::uuid,n,x->>'description' from jsonb_array_elements(p_photos->'photos') with ordinality l(x,n)
  on conflict (kind,item_id,media_id) do update set position=excluded.position,description=excluded.description;
 update public.member_media_uses u set position=cardinality(wanted)+k.n from unnest(unseen) with ordinality k(id,n) where u.kind=p_kind and u.item_id=p_item_id and u.media_id=k.id;
 update public.member_media m set used_at=clock_timestamp() where m.media_id=any(wanted) and m.used_at is null;
 perform member_internal.take_off(p_kind,p_item_id,wanted||unseen);
end $$;

-- Before writing to a page. It refuses where a first message would.
create function public.read_chat_with_page(p_page_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;c public.page_chats%rowtype;
begin
 if p_page_id is null then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 mine:=member_internal.inbox_reader();
 c:=member_internal.chat_with_page(mine,p_page_id);
 return member_internal.inbox_answer('with_page',jsonb_build_object('from',mine.member_id,'other',member_internal.page_name(p_page_id),'chatId',c.chat_id,'message',case when c.answered then 'at_once' else 'as_request' end));
end $$;
-- The chats of a page with the team that runs it now, newest first. Of each chat it asks what the reader finds only until the page of answers is full.
create function public.read_page_chats(p_page_id uuid,p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;place record;team uuid;body jsonb;
begin
 if p_page_id is null then raise exception using errcode='22023',message='INBOX_REQUEST_INVALID';end if;
 select * into place from member_internal.inbox_place(p_after);
 mine:=member_internal.inbox_reader();
 if member_internal.is_suspended(mine.actor_id) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
 if member_internal.page_role(mine.member_id,p_page_id) is null then
  raise exception using errcode='42501',message=case when exists(select 1 from public.producer_pages g where g.page_id=p_page_id) and not member_internal.is_hidden('producer_page',p_page_id) then 'PRODUCER_NOT_ON_TEAM' else 'PRODUCER_NOT_FOUND' end;end if;
 team:=member_internal.page_team(p_page_id);
 with found as materialized (select x.c,x.at,x.chat_id from (select c,k.at,k.chat_id from public.page_chats c join public.conversations k on k.chat_id=c.chat_id where c.team_id=team
    and (p_after is null or (k.at,k.chat_id)<(place.at,place.id)) order by k.at desc,k.chat_id desc offset 0) x cross join lateral member_internal.page_chat_for(mine,x.c) f
   where f.side='team' and f.state is not null and ((x.c).answered or not f.quiet) order by x.at desc,x.chat_id desc limit 51),
  page as (select * from found g order by g.at desc,g.chat_id desc limit 50)
 select jsonb_build_object('me',mine.member_id,'as',member_internal.own_page(p_page_id),'rows',(select coalesce(jsonb_agg(member_internal.page_chat_view(mine,g.c,true) order by g.at desc,g.chat_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>50 then (select member_internal.moment(g.at)||' '||g.chat_id from page g order by g.at,g.chat_id limit 1) end) into body;
 return member_internal.inbox_answer('page_chats',body);
end $$;

revoke all on function member_internal.keep_apart(),member_internal.apart(uuid,uuid),member_internal.withdrawn_since(uuid),member_internal.written_as_page(text,uuid),member_internal.own_page(uuid),
 member_internal.page_chat_for(public.member_profiles,public.page_chats),member_internal.page_unread(public.page_chats,text,boolean),member_internal.page_message(public.member_profiles,public.page_chats,text,boolean,public.messages),
 member_internal.page_chat_view(public.member_profiles,public.page_chats,boolean),member_internal.chat_with_page(public.member_profiles,uuid),member_internal.send_with_page(public.member_profiles,jsonb),
 member_internal.read_page_chat(public.member_profiles,public.page_chats,timestamptz,uuid),member_internal.page_message_opens(uuid,public.messages,public.page_chats,boolean),
 public.read_chat_with_page(uuid),public.read_page_chats(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_chat_with_page(uuid),public.read_page_chats(uuid,text) to authenticated;
notify pgrst,'reload schema';
