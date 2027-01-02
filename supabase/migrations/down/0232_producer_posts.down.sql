-- Down 0232: no posts by a page. It stops while there is one, also a deleted one, or a row about one in a team's history: without the page it would be
-- the person's own.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.posts in access exclusive mode;
lock table public.producer_pages,public.producer_claims,public.producer_history in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.posts where page_id is not null) or exists(select 1 from public.producer_history where item_id is not null) then
  raise exception using errcode='55000',message='PRODUCER_POSTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
create or replace function member_internal.post_opens(p_viewer uuid,p_post uuid,p_report boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not member_internal.is_hidden('post',p.post_id) and (coalesce(a.actor_id=p_viewer and s.joined,false) or (
   (p_report or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
   and (p.audience='everyone' or (v.joined and v.age_confirmed and (p.audience='members'
    or (p.audience='followers' and (p_report or member_internal.relation(p_viewer,a.member_id)->>'iFollow'='yes')))))))
  from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   cross join lateral member_internal.standing(a.member_id) s cross join lateral member_internal.actor_standing(p_viewer) v
  where p.post_id=p_post),false) $$;
create or replace function member_internal.writer_opens(p_viewer uuid,p_writer uuid,p_post uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select not member_internal.blocked_between(a.actor_id,w.actor_id) and (coalesce(a.actor_id=p_viewer and s.joined,false)
   or not (member_internal.blocked_between(p_viewer,a.actor_id) or s.consent_withdrawn or (a.closed_at is null and not s.joined)))
  from public.member_profiles a cross join lateral member_internal.standing(a.member_id) s
   join public.posts t on t.post_id=p_post join public.member_profiles w on w.member_id=t.author_member_id
  where a.member_id=p_writer),false) $$;
create or replace function public.create_post(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;made uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','asPage','audience','text','wines','photos']
 or p_command-array['kind','asPage','audience','text','wines','photos']<>'{}' or p_command->'kind'<>'"create_post"'
 or p_command->'audience' not in ('"everyone"','"members"','"followers"','"only_me"')
 or not (p_command->'asPage'='null' or ((p_command->'asPage')::text ~ uuid_shape and p_command->'audience'<>'"only_me"'))
 or not (p_command->'text'='null' or (jsonb_typeof(p_command->'text')='string' and member_internal.words_ok(p_command->>'text',5000)))
 or not member_internal.post_wines_ok(p_command->'wines')
 or jsonb_typeof(p_command->'photos') not in ('null','object') or (jsonb_typeof(p_command->'photos')='object' and ((p_command->'photos')-array['photos','shown']<>'{}'
  or p_command#>'{photos,shown}' is distinct from '[]' or jsonb_typeof(p_command#>'{photos,photos}') is distinct from 'array')) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'create_post',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 -- Held until the end, so no post lands on a profile that closes at this moment.
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 perform member_internal.assert_can_act(mine.actor_id,'post','post');
 if p_command->'asPage'<>'null' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if p_command->'text'='null' and coalesce(p_command#>'{photos,photos}','[]')='[]' and p_command->'wines'='[]' then raise exception using errcode='PT422',message='FEED_POST_EMPTY';end if;
 insert into public.posts(author_member_id,audience,text) values(mine.member_id,p_command->>'audience',p_command->>'text') returning post_id into made;
 if not member_internal.name_post_wines(made,p_command->'wines') then raise exception using errcode='PT409',message='FEED_WINE_NOT_FOUND';end if;
 if p_command->'photos'<>'null' then
  begin perform member_internal.attach_media(mine.actor_id,'post',made,p_command->'photos');
  exception when invalid_parameter_value then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end;
 end if;
 return member_internal.remember(mine.actor_id,'create_post',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','create_post','postId',made,'postVersion',1));
end $$;
create or replace function public.change_audience(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare sizes constant text[]:=array['everyone','members','followers','only_me'];mine public.member_profiles%rowtype;prior jsonb;post uuid;now_is public.posts%rowtype;step integer;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','postId','expectedVersion','audience']
 or p_command-array['kind','postId','expectedVersion','audience']<>'{}' or p_command->'kind'<>'"change_audience"'
 or (p_command->'postId')::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$' or p_command->'audience' not in ('"everyone"','"members"','"followers"','"only_me"')
 or (case when (p_command->'expectedVersion')::text ~ '^[1-9][0-9]{0,15}$' then (p_command->>'expectedVersion')::bigint>9007199254740991 else true end) then
  raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'change_audience',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 post:=(p_command->>'postId')::uuid;
 if not exists(select 1 from public.posts p where p.post_id=post and p.author_member_id=mine.member_id) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 perform member_internal.lock_item('post',post);
 select * into now_is from public.posts p where p.post_id=post and p.deleted_at is null;
 if not found then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 if now_is.version<>(p_command->>'expectedVersion')::bigint then raise exception using errcode='PT409',message='FEED_POST_CHANGED';end if;
 step:=array_position(sizes,p_command->>'audience')-array_position(sizes,now_is.audience);
 if step<0 then raise exception using errcode='PT409',message='FEED_AUDIENCE_FIXED';end if;
 if step>0 then update public.posts p set audience=p_command->>'audience',version=p.version+1 where p.post_id=post returning * into now_is;end if;
 return member_internal.remember(mine.actor_id,'change_audience',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','change_audience','postId',post,'postVersion',now_is.version));
end $$;
create or replace function public.delete_post(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;post uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','postId'] or p_command-array['kind','postId']<>'{}'
 or p_command->'kind'<>'"delete_post"' or (p_command->'postId')::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$' then
  raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'delete_post',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 post:=(p_command->>'postId')::uuid;
 if not exists(select 1 from public.posts p where p.post_id=post and p.author_member_id=mine.member_id) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 perform member_internal.lock_item('post',post);
 perform member_internal.detach_media('post',post);
 delete from public.post_items i where i.post_id=post;
 update public.posts p set text=null,deleted_at=clock_timestamp() where p.post_id=post and p.deleted_at is null;
 if not found then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 return member_internal.remember(mine.actor_id,'delete_post',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','delete_post','postId',post));
end $$;
create or replace function member_internal.end_posts() returns trigger
language plpgsql security definer set search_path='' as $$
declare mine uuid[]:=array(select p.post_id from public.posts p where p.author_member_id=new.member_id and p.deleted_at is null order by p.post_id);
begin
 perform 1 from public.member_media m where m.owner_actor_id=new.actor_id and m.deleted_at is null order by m.media_id for update;
 perform member_internal.detach_media('post',x) from unnest(mine) x;
 delete from public.post_items i where i.post_id=any(mine);
 update public.posts p set text=null,deleted_at=clock_timestamp() where p.post_id=any(mine) and p.deleted_at is null;
 return null;
end $$;
create or replace function public.add_comment(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;post uuid;answered uuid;made uuid;answer jsonb;told record;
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
 answer:=member_internal.remember(mine.actor_id,'add_comment',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','add_comment','postId',post,'commentId',made));
 -- The author of the comment it answers, and the author of the post when that is somebody else. Not who was shut out of the post meanwhile.
 for told in select t.member_id,t.kind from (select c.author_member_id member_id,'comment_replied' kind from public.comments c where c.comment_id=answered
   union all select p.author_member_id,'post_commented' from public.posts p where p.post_id=post and not exists(select 1 from public.comments c where c.comment_id=answered and c.author_member_id=p.author_member_id)) t
  join public.member_profiles m on m.member_id=t.member_id where member_internal.can_see(m.actor_id,'comment',made) order by t.member_id loop
  perform member_internal.notify(told.member_id,mine.member_id,told.kind,made,post);
 end loop;
 return answer;
end $$;
create or replace function member_internal.feed_query_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='object' then p->'view' in ('"latest"','"following"','"person"','"producer"','"wine"') and p-array['view','after','fromYear','toYear','id','editionId']='{}'
  and coalesce(jsonb_typeof(p->'after')='string',true) and (p->'view'<>'"wine"' or not p ?| array['fromYear','toYear'] and (p->'id')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$'
   and coalesce((p->'editionId')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',true)) end,false) $$;
create or replace function member_internal.first_shown(p_reader uuid,p_posts refcursor,p_most integer) returns setof public.posts
language plpgsql stable security definer set search_path='' as $$
declare p public.posts%rowtype;shut uuid[]:='{}';n integer:=0;
begin
 while n<p_most loop
  fetch p_posts into p;
  exit when not found;
  continue when p.author_member_id=any(shut);
  if member_internal.can_see(p_reader,'post',p.post_id) then n:=n+1;return next p;
  elsif not member_internal.writer_opens(p_reader,p.author_member_id,p.post_id) then shut:=shut||p.author_member_id;end if;
 end loop;
 close p_posts;
end $$;
create or replace function member_internal.feed_rows(mine public.member_profiles,p_query jsonb,p_at timestamptz,p_id uuid,p_most integer) returns setof public.posts
language plpgsql stable security definer set search_path='' as $$
declare wines uuid[];editions uuid[];newest refcursor;own refcursor;followed refcursor;
begin
 if p_query->>'view'='wine' then
  select member_internal.wine_ids(n.wine_id),case when n.edition_id is not null then member_internal.wine_edition_ids(n.edition_id) end into wines,editions
   from member_internal.wine_now((p_query->>'id')::uuid,(p_query->>'editionId')::uuid) n;
  open newest for select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id
   where p.post_id in (select i.post_id from public.post_items i where i.wine_id=any(wines) and (editions is null or i.edition_id=any(editions)))
    and p.deleted_at is null and (p.posted_at,p.post_id)<(p_at,p_id)
    and (p.audience='everyone' or (p.audience='members' and mine.member_id is not null) or p.author_member_id=mine.member_id
     or (p.audience='followers' and exists(select 1 from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p.author_member_id and f.state='yes')))
    and not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id)
   order by p.posted_at desc,p.post_id desc;
 elsif mine.member_id is null then
  open newest for select p.* from public.posts p where p.deleted_at is null and p.audience='everyone' and (p.posted_at,p.post_id)<(p_at,p_id) order by p.posted_at desc,p.post_id desc;
 else
  -- 0213's three places, so that it never walks through what is for the followers of people that the reader doesn't follow.
  open newest for select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id where p.deleted_at is null and p.audience in ('everyone','members')
    and not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id) and (p.posted_at,p.post_id)<(p_at,p_id)
   order by p.posted_at desc,p.post_id desc;
  open own for select p.* from public.posts p where p.deleted_at is null and p.audience in ('followers','only_me') and p.author_member_id=mine.member_id and (p.posted_at,p.post_id)<(p_at,p_id)
   order by p.posted_at desc,p.post_id desc;
  open followed for select p.* from public.member_follows f join public.member_profiles a on a.member_id=f.followed_id join public.posts p on p.author_member_id=f.followed_id
   where f.follower_id=mine.member_id and f.state='yes' and p.deleted_at is null and p.audience='followers' and (p.posted_at,p.post_id)<(p_at,p_id)
    and not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id)
   order by p.posted_at desc,p.post_id desc;
  return query select * from (select * from member_internal.first_shown(mine.actor_id,newest,p_most) union all select * from member_internal.first_shown(mine.actor_id,own,p_most)
    union all select * from member_internal.first_shown(mine.actor_id,followed,p_most)) c order by c.posted_at desc,c.post_id desc limit p_most;
  return;
 end if;
 return query select * from member_internal.first_shown(mine.actor_id,newest,p_most);
end $$;
create or replace function member_internal.feed_view(mine public.member_profiles,p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mark record;most constant integer:=20;answer jsonb;
begin
 if p_query->>'view' not in ('latest','wine') or p_query ?| array['fromYear','toYear'] or (p_query->>'view'='latest' and p_query ?| array['id','editionId']) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if mine.member_id is not null and not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 mark:=member_internal.page_after('FEED',p_query->>'after');
 with found as materialized (select * from member_internal.feed_rows(mine,p_query,mark.at,mark.id,most+1)),
  page as (select * from found f order by f.posted_at desc,f.post_id desc limit most)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.post_view(mine.actor_id,g::public.posts) order by g.posted_at desc,g.post_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(g.posted_at,g.post_id) from page g order by g.posted_at,g.post_id limit 1) end) into answer;
 return member_internal.safety_answer(p_query->>'view',answer);
end $$;
create or replace function member_internal.post_view(p_reader uuid,p public.posts) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('postId',p.post_id,'author',member_internal.person(p.author_member_id),'canChange',x.own,'canDelete',x.own,
  'postVersion',case when x.own then p.version end,'audience',p.audience,'text',p.text,'photos',member_internal.item_photos(p_reader,'post',p.post_id),
  'wines',(select coalesce(jsonb_agg(z.w order by z.n),'[]') from (select y.w,min(y.n) n from (select member_internal.name_wine(i.wine_id,i.edition_id) w,i.position n from public.post_items i where i.post_id=p.post_id) y
   where y.w is not null group by y.w) z),
  'postedAt',member_internal.moment(p.posted_at),'changedAt',member_internal.moment(p.changed_at),'likes','{"count":0,"mine":false}'::jsonb,'comments',(select count(*) from member_internal.comments_for(p_reader,p.post_id)))
 from (select coalesce(a.actor_id=p_reader,false) own from public.member_profiles a where a.member_id=p.author_member_id) x $$;
create or replace function public.read_post(p_post_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;found public.posts%rowtype;
begin
 if p_post_id is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 select * into found from public.posts p where p.post_id=p_post_id;
 if (found.author_member_id is distinct from mine.member_id or found.deleted_at is not null) and not (member_internal.standing(mine.member_id)).age_confirmed then
  raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.post_answer(mine.actor_id,found);
end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='producer_page' then return member_internal.page_party(p_actor,p_item)
  or exists(select 1 from public.producer_pages g join public.member_profiles a on a.member_id=g.added_by where g.page_id=p_item and a.actor_id=p_actor)
  or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 return member_internal.is_party_but_pages(p_actor,p_kind,p_item);
end $$;
create or replace function member_internal.review_refusal(p_actor uuid,p_kind text,p_item uuid) returns text
language sql stable security definer set search_path='' as $$
 select coalesce(member_internal.moderator_refusal(p_actor),case when not exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item
    and (r.shared or r.reporter_actor_id<>p_actor or not (coalesce(member_internal.blocked_between(p_actor,r.author_actor_id),false)
     or (p_kind='comment' and exists(select 1 from public.comments c join public.posts t on t.post_id=c.post_id join public.member_profiles a on a.member_id=t.author_member_id
      where c.comment_id=p_item and member_internal.blocked_between(p_actor,a.actor_id))))))
   or member_internal.is_party(p_actor,p_kind,p_item) then 'SAFETY_NOT_FOUND' end) $$;
create or replace function member_internal.lock_case(p_actor uuid,p_kind text,p_item uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare writer uuid:=(member_internal.case_facts(p_kind,p_item)).author_member_id;
begin
 if p_kind='comment' then
  perform member_internal.lock_people(array(select p.member_id from public.member_profiles p where p.actor_id=p_actor and p.closed_at is null)||writer||t.author_member_id)
   from public.comments c join public.posts t on t.post_id=c.post_id where c.comment_id=p_item;
  perform member_internal.lock_item('post',c.post_id) from public.comments c where c.comment_id=p_item;
 elsif writer is not null then perform member_internal.lock_pair(p_actor,writer);end if;
 perform member_internal.lock_item(p_kind,p_item);
end $$;
create or replace function member_internal.report_outcome(r public.content_reports,out outcome text,out decided_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare c public.moderation_actions%rowtype;taken_back boolean;
begin
 select * into c from public.moderation_actions m where m.kind=r.kind and m.item_id=r.item_id and m.action in ('dismiss','hide','warn','suspend') and m.reports_seen>=r.number
  order by m.number limit 1;
 if not found then outcome:='waiting';return;end if;
 decided_at:=c.created_at;
 taken_back:=case c.action
  when 'hide' then exists(select 1 from public.moderation_actions m where m.kind=r.kind and m.item_id=r.item_id and m.number>c.number and m.action='restore')
  when 'suspend' then exists(select 1 from public.moderation_actions m where m.author_actor_id=c.author_actor_id and m.id>c.id and m.action='lift' and (c.until is null or m.created_at<c.until))
  else false end;
 outcome:=case when member_internal.is_hidden(r.kind,r.item_id) or (c.action<>'dismiss' and not taken_back) then 'acted' when taken_back then 'reversed' else 'not_acted' end;
end $$;
create or replace function public.read_case(p_kind text,p_item uuid,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();refusal text;c record;after_number integer:=0;body jsonb;
begin
 if p_item is null or coalesce(p_kind !~ '^[a-z][a-z_]{2,40}$',true) or (p_after is not null and p_after !~ '^[1-9][0-9]{0,8}$') then
  raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 refusal:=member_internal.review_refusal(mine.actor_id,p_kind,p_item);
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 if p_after is not null then after_number:=p_after::integer;end if;
 select * into c from member_internal.case_facts(p_kind,p_item);
 body:=member_internal.case_row(p_kind,p_item)||jsonb_build_object('seen',jsonb_build_object('reports',c.reports,'decisions',c.decisions,'suspensions',c.suspensions),
  'actions',to_jsonb(c.actions),'suspensions',(select coalesce(jsonb_agg(member_internal.suspension_view(s) order by s.id),'[]') from member_internal.suspensions(c.author_actor_id) s),
  'copies',(select jsonb_agg(jsonb_build_object('at',member_internal.moment(v.created_at),'text',v.item_text||coalesce(
     (select string_agg(E'\nPhoto '||p.n||': '||(p.x->>'description'),'' order by p.n) from jsonb_array_elements(v.photos) with ordinality p(x,n) where p.x->>'description' is not null),''),
    'photoIds',to_jsonb(v.photo_ids)) order by v.number) from (select l.* from (select distinct on (r.digest) r.* from public.content_reports r
     where r.kind=p_kind and r.item_id=p_item order by r.digest,r.number desc) l order by l.number desc limit 20) v),
  'decisions',(select coalesce(jsonb_agg(jsonb_build_object('decisionId',d.decision_id,'action',d.action,'rule',d.rule,'until',member_internal.moment(d.until),'note',d.note,
     'at',member_internal.moment(d.created_at),'by',member_internal.case_name(d.moderator_member_id)) order by d.number),'[]')
    from (select m.* from public.moderation_actions m where m.kind=p_kind and m.item_id=p_item order by m.number desc limit 200) d),
  'reports',(select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('reportId',r.report_id,'reason',r.reason,'note',r.note,'at',member_internal.moment(r.created_at),
      'open',r.number>c.reports-c.open_reports) order by r.number) filter(where r.number<=after_number+50),'[]'),
     'next',case when count(*)>50 then (after_number+50)::text end)
    from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.number>after_number and r.number<=after_number+51));
 return member_internal.safety_answer('case',body);
end $$;
create or replace function public.read_producers(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();view text:=p_query->>'view';item uuid;place text;team uuid;refusal text;at_first boolean;mark record;states text[];g public.producer_pages%rowtype;answer jsonb;
begin
 if not member_internal.producer_query_ok(p_query,array['directory','page','wines','of_wine','mine','my_claims','my_invites','team','history','claims']) then raise exception using errcode='22023',message='PRODUCER_REQUEST_INVALID';end if;
 if view not in ('mine','my_claims','my_invites') and not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if view in ('directory','page','wines','of_wine') then return member_internal.producers_view(mine,p_query);end if;
 mark:=member_internal.page_after('PRODUCER',replace(p_query->>'after',' ','_'));
 if view='mine' then
  answer:=jsonb_build_object('teams',(select coalesce(jsonb_agg(jsonb_build_object('pageId',d.page_id,'placeId',s.place_id,'name',d.name,'role',s.role,'since',member_internal.moment(s.since),'hiddenFor',member_internal.page_hidden_for(d.page_id),
     'onlyManager',member_internal.only_manager(s.team_id,s.member_id)) order by d.name_key collate "C",d.page_id),'[]')
    from public.producer_places s join public.producer_claims c on c.claim_id=s.team_id join public.producer_pages d on d.page_id=c.page_id where s.member_id=mine.member_id and s.until is null));
 elsif view='my_invites' then
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.moment(i.invited_at)||' '||i.invite_id,'r',jsonb_build_object('inviteId',i.invite_id,'page',member_internal.page_name(i.page_id),
    'role',i.role,'by',member_internal.person(i.invited_by),'at',member_internal.moment(i.invited_at))) order by i.invited_at desc,i.invite_id desc)) into answer
   from (select * from public.producer_invites x where x.member_id=mine.member_id and (x.invited_at,x.invite_id)<(mark.at,mark.id) order by x.invited_at desc,x.invite_id desc limit 51) i;
 elsif view='my_claims' then
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.moment(c.made_at)||' '||c.claim_id,'r',jsonb_build_object('claimId',c.claim_id,'page',member_internal.page_name(c.page_id),
    'statement',c.statement,'state',c.state,'at',member_internal.moment(c.made_at),'decidedAt',member_internal.moment(c.decided_at))) order by c.made_at desc,c.claim_id desc)) into answer
   from (select * from public.producer_claims x where x.member_id=mine.member_id and (x.made_at,x.claim_id)<(mark.at,mark.id) order by x.made_at desc,x.claim_id desc limit 51) c;
 elsif view in ('team','history') then
  if member_internal.is_suspended(mine.actor_id) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
  item:=(p_query->>'id')::uuid;
  select * into g from public.producer_pages d where d.page_id=item;
  if not found or not member_internal.can_see(mine.actor_id,'producer_page',item) then raise exception using errcode='42501',message='PRODUCER_NOT_FOUND';end if;
  place:=member_internal.page_role(mine.member_id,item);team:=member_internal.page_team(item);
  if place is null then raise exception using errcode='42501',message='PRODUCER_NOT_ON_TEAM';end if;
  if view='team' then
   answer:=jsonb_build_object('page',member_internal.page_card(g),'hiddenFor',member_internal.page_hidden_for(item),'role',place,
    'members',(select jsonb_agg(jsonb_build_object('memberId',s.member_id,'placeId',s.place_id,'person',member_internal.person(s.member_id),'isMe',s.member_id=mine.member_id,'role',s.role,'since',member_internal.moment(s.since)) order by s.role,s.since,s.member_id)
     from public.producer_places s where s.team_id=team and s.until is null),
    'invites',(select coalesce(jsonb_agg(jsonb_build_object('memberId',i.member_id,'inviteId',i.invite_id,'person',member_internal.person(i.member_id),'role',i.role,'at',member_internal.moment(i.invited_at)) order by i.invited_at desc,i.member_id),'[]')
     from public.producer_invites i where i.page_id=item));
  else
   select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.moment(h.at)||' '||h.id,'r',jsonb_build_object('id',h.id,'act',h.act,'by',case when h.by_member is null then '{"state":"moderator"}' else member_internal.person(h.by_member) end,
     'about',case when h.about_member is not null then member_internal.person(h.about_member) end,'role',h.role,'itemId',null,'at',member_internal.moment(h.at))) order by h.at desc,h.id desc)) into answer
    from (select * from public.producer_history x where x.team_id=team and (x.at,x.id)<(mark.at,mark.id) order by x.at desc,x.id desc limit 51) h;
  end if;
 else
  refusal:=member_internal.moderator_refusal(mine.actor_id);
  if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
  at_first:=p_query->>'state'='waiting';
  if at_first and not p_query ? 'after' then mark.at:='-infinity';end if;
  states:=case p_query->>'state' when 'past' then array['declined','ended','taken_away'] else array[p_query->>'state'] end;
  with found as (select x,x.state_since at,x.claim_id from public.producer_claims x where x.state=any(states) and (not p_query ? 'pageId' or x.page_id=(p_query->>'pageId')::uuid)
    and not member_internal.page_party(mine.actor_id,x.page_id) and case when at_first then (x.state_since,x.claim_id)>(mark.at,mark.id) else (x.state_since,x.claim_id)<(mark.at,mark.id) end
    order by case when at_first then x.state_since end,case when at_first then x.claim_id end,x.state_since desc,x.claim_id desc limit 51),
   shown as (select f.at,f.claim_id,(f.x).page_id,(f.x).state,(f.x).made_at,(f.x).decided_at,(f.x).statement,(f.x).member_id,member_internal.person((f.x).member_id) person,p.actor_id from found f join public.member_profiles p on p.member_id=(f.x).member_id)
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.moment(c.at)||' '||c.claim_id,'r',jsonb_build_object('claimId',c.claim_id,'page',member_internal.page_card(d),
     'hidden',member_internal.is_hidden('producer_page',c.page_id),'person',c.person,'eligible',member_internal.can_join_team(c.actor_id,c.member_id),'state',c.state,'at',member_internal.moment(c.made_at),'decidedAt',member_internal.moment(c.decided_at),
     'team',case when c.state='accepted' then jsonb_build_object('claimantRole',member_internal.page_role(c.member_id,c.page_id),'managed',exists(select 1 from public.producer_places s join public.member_profiles m on m.member_id=s.member_id
       where s.team_id=c.claim_id and s.until is null and s.role='manager' and member_internal.can_act_now(m.actor_id))) end,
     'statement',(select c.statement from member_internal.standing(c.member_id) s where s.joined and not s.consent_withdrawn),'note',(select z.note from public.producer_decisions z where z.claim_id=c.claim_id order by z.decision_id desc limit 1),
     'refusedBefore',(select count(*) from public.producer_claims o join public.member_profiles m on m.member_id=o.member_id where m.actor_id=c.actor_id and o.claim_id<>c.claim_id and o.state in ('declined','taken_away')),
     'claimsMade',(select count(*) from public.producer_claims o where o.page_id=c.page_id),'othersWaiting',(select count(*) from public.producer_claims o where o.page_id=c.page_id and o.claim_id<>c.claim_id and o.state='waiting')))
     order by case when at_first then c.at end,case when at_first then c.claim_id end,c.at desc,c.claim_id desc)) into answer
   from shown c join public.producer_pages d on d.page_id=c.page_id;
 end if;
 return member_internal.safety_answer(view,answer);
end $$;
drop function member_internal.assert_may_delete(public.member_profiles,public.posts);
drop function member_internal.post_part(uuid,public.posts);
drop function member_internal.note_page_act(uuid,text,uuid,uuid);
drop function member_internal.page_shows(uuid,uuid,uuid);
drop function member_internal.assert_page_act(uuid,uuid,text);
drop function member_internal.page_act_refusal(uuid,uuid,text);
alter table public.producer_history drop constraint producer_history_act_check,drop column item_id,
 add constraint producer_history_act_check check(act in ('team_started','page_saved','invited','invite_withdrawn','joined','role_changed','removed','left'));
drop index public.posts_team_idx;
drop index public.posts_page_idx;
alter table public.posts drop constraint posts_page_check,drop column team_id,drop column page_id;
notify pgrst,'reload schema';
