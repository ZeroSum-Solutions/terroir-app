-- Down 0229: follows, comments and counts as they were, without notices. It stops while anybody has a notice or a mark.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.member_profiles in access exclusive mode;
lock table public.member_blocks,public.notices,public.notice_marks in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.notices) or exists(select 1 from public.notice_marks) then raise exception using errcode='55000',message='NOTICES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its triggers on the profiles and the blocks go with it.
drop function member_internal.end_notices() cascade;
create or replace function member_internal.change_follow(p_key uuid,p_kind text,p_member_id uuid,p_accept boolean) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb:=jsonb_build_array(p_member_id,p_accept);prior jsonb;access text;open_to text;
begin
 if p_key is null or p_member_id is null or coalesce(p_kind not in ('follow','unfollow','answer_follow','remove_follower'),true)
  or (p_kind='answer_follow' and p_accept is null) then
  raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('PEOPLE',mine.actor_id,p_kind,p_key,req);
 if prior is not null then return prior;end if;
 perform member_internal.lock_pair(mine.actor_id,p_member_id);
 if p_kind='follow' or p_accept then perform member_internal.assert_can_act(mine.actor_id,p_kind,null);end if;
 if p_kind='follow' then
  if p_member_id=mine.member_id then raise exception using errcode='22023',message='PEOPLE_SELF';end if;
  access:=member_internal.profile_access(mine.actor_id,p_member_id);
  if access is null then raise exception using errcode='42501',message='PEOPLE_NOT_FOUND';end if;
  select p.audience into open_to from public.member_profiles p where p.member_id=p_member_id;
  insert into public.member_follows as f(follower_id,followed_id,state)
   values(mine.member_id,p_member_id,case when open_to in ('everyone','members') then 'yes' else 'requested' end)
   on conflict (follower_id,followed_id) do update set state='yes',since=excluded.since where f.state='requested' and excluded.state='yes';
 elsif p_kind='unfollow' then
  delete from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p_member_id;
 elsif p_kind='remove_follower' then
  delete from public.member_follows f where f.follower_id=p_member_id and f.followed_id=mine.member_id;
 else
  if p_accept then update public.member_follows f set state='yes',since=clock_timestamp() where f.follower_id=p_member_id and f.followed_id=mine.member_id and f.state='requested';
  else delete from public.member_follows f where f.follower_id=p_member_id and f.followed_id=mine.member_id and f.state='requested';end if;
  if not found then raise exception using errcode='PT409',message='PEOPLE_REQUEST_GONE';end if;
 end if;
 return member_internal.remember(mine.actor_id,p_kind,p_key,req,jsonb_build_object('version',1,'kind',p_kind,'memberId',p_member_id,
  'relation',member_internal.relation(mine.actor_id,p_member_id)));
end $$;
create or replace function public.add_comment(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;post uuid;answered uuid;made uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','postId','replyTo','text']
 or p_command-array['kind','postId','replyTo','text']<>'{}' or p_command->'kind'<>'"add_comment"' or (p_command->'postId')::text !~ uuid_shape
 or not (p_command->'replyTo'='null' or (p_command->'replyTo')::text ~ uuid_shape)
 or jsonb_typeof(p_command->'text')<>'string' or not member_internal.words_ok(p_command->>'text',1000) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'add_comment',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 post:=(p_command->>'postId')::uuid;answered:=(p_command->>'replyTo')::uuid;
 perform member_internal.assert_standing(mine.actor_id);
 if not member_internal.can_see(mine.actor_id,'post',post) or (answered is not null and not (member_internal.can_see(mine.actor_id,'comment',answered)
  and exists(select 1 from public.comments c where c.comment_id=answered and c.post_id=post))) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 perform member_internal.lock_people(array[mine.member_id]||array(select p.author_member_id from public.posts p where p.post_id=post union select c.author_member_id from public.comments c where c.comment_id=answered));
 perform member_internal.lock_item('post',post);
 if answered is not null then perform member_internal.lock_item('comment',answered);end if;
 perform member_internal.assert_can_act(mine.actor_id,'comment','comment');
 if not member_internal.can_see(mine.actor_id,'post',post) or (answered is not null and not member_internal.can_see(mine.actor_id,'comment',answered)) then
  raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 insert into public.comments(post_id,author_member_id,reply_to,text) values(post,mine.member_id,answered,p_command->>'text') returning comment_id into made;
 return member_internal.remember(mine.actor_id,'add_comment',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','add_comment','postId',post,'commentId',made));
end $$;
create or replace function public.read_inbox_counts() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.inbox_reader();
begin
 return member_internal.inbox_answer('counts',jsonb_build_object('me',mine.member_id,'notices',0,
  'chats',(select count(*) from (select 1 from member_internal.listed_chats(mine,false) l where member_internal.unread(mine,l.chat_id)>0 limit 100) x),
  'requests',(select count(*) from (select 1 from member_internal.listed_chats(mine,true) limit 100) x)));
end $$;
drop function public.read_inbox_notices(text),public.mark_notices_seen(uuid,jsonb),member_internal.shown_notices(uuid,uuid,timestamptz,uuid,timestamptz,integer),member_internal.forget_follow(uuid,uuid),
 member_internal.forget_notice(uuid,uuid,text,uuid),member_internal.notify(uuid,uuid,text,uuid,uuid),member_internal.lock_notices(uuid[]),member_internal.notices_seen_to(uuid);
drop table public.notices,public.notice_marks;
drop function member_internal.notice_fits(text,boolean,boolean,boolean),member_internal.notice_rule(text);
notify pgrst,'reload schema';
