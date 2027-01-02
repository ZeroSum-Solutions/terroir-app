-- Down 0246: nobody can write to a producer's page, as 0245 left it. It stops while there is such a chat: the older tables can't hold it.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.messages in access exclusive mode;
lock table public.conversations,public.conversation_members,public.page_chats,public.closed_apart,public.member_profiles,public.producer_pages,public.producer_claims in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.page_chats) then
  raise exception using errcode='55000',message='PAGE_CHATS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
create or replace function public.send_message(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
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
create or replace function public.leave_chat(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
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
create or replace function public.read_chat(p_chat_id uuid,p_before text) returns jsonb language plpgsql stable security definer set search_path='' as $$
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
create or replace function member_internal.chat_list(p_view text,p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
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
create or replace function public.read_received_messages(p_after text) returns jsonb language plpgsql stable security definer set search_path='' as $$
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
create or replace function member_internal.message_opens(p_viewer uuid,p_message uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select t.deleted_at is null and not member_internal.is_hidden('message',t.message_id)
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
  'chats',(select count(*) from (select 1 from member_internal.listed_chats(mine,false) l where member_internal.unread(mine,l.chat_id)>0 limit 100) x),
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
 elsif writer is not null and not (p_kind='post' and member_internal.review_refusal(p_actor,p_kind,p_item) is not null and exists(select 1 from public.posts t where t.post_id=p_item and t.page_id is not null)) then
  perform member_internal.lock_pair(p_actor,writer);end if;
 perform member_internal.lock_item(p_kind,p_item);
end $$;
create or replace function member_internal.is_unsigned(p_kind text,p_item uuid,p_at timestamptz) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 return p_kind='wine_price' or (p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and t.page_id is not null))
  or exists(select 1 from public.content_reports r join public.member_profiles w on w.member_id=r.author_member_id where r.kind=p_kind and r.item_id=p_item and w.closed_at<=p_at);
end $$;
create or replace function member_internal.written_as(p_kind text,p_item uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('pageId',g.page_id,'name',g.name) from public.producer_pages g where g.page_id=case p_kind
  when 'post' then (select t.page_id from public.posts t where t.post_id=p_item) when 'lesson' then (select l.page_id from public.lessons l where l.lesson_id=p_item) end $$;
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
 if cardinality(wanted)+cardinality(unseen)>10 then raise exception using errcode='PT409',message='MEDIA_ITEM_FULL';end if;
 insert into public.member_media_uses as u(kind,item_id,media_id,position,description)
  select p_kind,p_item_id,(x->>'mediaId')::uuid,n,x->>'description' from jsonb_array_elements(p_photos->'photos') with ordinality l(x,n)
  on conflict (kind,item_id,media_id) do update set position=excluded.position,description=excluded.description;
 update public.member_media_uses u set position=cardinality(wanted)+k.n from unnest(unseen) with ordinality k(id,n) where u.kind=p_kind and u.item_id=p_item_id and u.media_id=k.id;
 update public.member_media m set used_at=clock_timestamp() where m.media_id=any(wanted) and m.used_at is null;
 perform member_internal.take_off(p_kind,p_item_id,wanted||unseen);
end $$;
drop function public.read_page_chats(uuid,text);
drop function public.read_chat_with_page(uuid);
drop function member_internal.page_message_opens(uuid,public.messages,public.page_chats,boolean);
drop function member_internal.read_page_chat(public.member_profiles,public.page_chats,timestamptz,uuid);
drop function member_internal.send_with_page(public.member_profiles,jsonb);
drop function member_internal.chat_with_page(public.member_profiles,uuid);
drop function member_internal.page_chat_view(public.member_profiles,public.page_chats,boolean);
drop function member_internal.page_message(public.member_profiles,public.page_chats,text,boolean,public.messages);
drop function member_internal.page_unread(public.page_chats,text,boolean);
drop function member_internal.page_chat_for(public.member_profiles,public.page_chats);
drop function member_internal.own_page(uuid);
drop function member_internal.written_as_page(text,uuid);
drop function member_internal.withdrawn_since(uuid);
drop function member_internal.apart(uuid,uuid);
drop function member_internal.keep_apart() cascade;
drop table public.closed_apart;
drop table public.page_chats;
alter table public.messages drop constraint messages_chat_id_fkey,drop constraint messages_writer_id_fkey,
 add constraint messages_chat_id_writer_id_fkey foreign key(chat_id,writer_id) references public.conversation_members(chat_id,member_id) on delete restrict;
alter table public.conversations drop constraint conversations_kind_check,add constraint conversations_kind_check check(kind='members');
notify pgrst,'reload schema';
