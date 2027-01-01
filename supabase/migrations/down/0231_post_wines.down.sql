-- Down 0231: posts without wines, and nothing for a visitor. It stops while a post names a wine, because the older feed can't show it.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.posts in access exclusive mode;
lock table public.wine_pages,public.wine_page_editions,public.post_items in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.post_items) then raise exception using errcode='55000',message='POST_WINES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
create or replace function public.create_post(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$';mine public.member_profiles%rowtype;prior jsonb;made uuid;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not p_command ?& array['kind','asPage','audience','text','wines','photos']
 or p_command-array['kind','asPage','audience','text','wines','photos']<>'{}' or p_command->'kind'<>'"create_post"'
 or p_command->'audience' not in ('"everyone"','"members"','"followers"','"only_me"')
 or not (p_command->'asPage'='null' or ((p_command->'asPage')::text ~ uuid_shape and p_command->'audience'<>'"only_me"'))
 or not (p_command->'text'='null' or (jsonb_typeof(p_command->'text')='string' and member_internal.words_ok(p_command->>'text',5000)))
 or (case when jsonb_typeof(p_command->'wines')='array' then jsonb_array_length(p_command->'wines')>12 else true end)
 or jsonb_typeof(p_command->'photos') not in ('null','object') or (jsonb_typeof(p_command->'photos')='object' and ((p_command->'photos')-array['photos','shown']<>'{}'
  or p_command#>'{photos,shown}' is distinct from '[]' or jsonb_typeof(p_command#>'{photos,photos}') is distinct from 'array')) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('FEED',mine.actor_id,'create_post',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 -- Held until the end, so no post lands on a profile that closes at this moment.
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 perform member_internal.assert_can_act(mine.actor_id,'post','post');
 if p_command->'asPage'<>'null' or p_command->'wines'<>'[]' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if p_command->'text'='null' and coalesce(p_command#>'{photos,photos}','[]')='[]' then raise exception using errcode='PT422',message='FEED_POST_EMPTY';end if;
 insert into public.posts(author_member_id,audience,text) values(mine.member_id,p_command->>'audience',p_command->>'text') returning post_id into made;
 if p_command->'photos'<>'null' then
  begin perform member_internal.attach_media(mine.actor_id,'post',made,p_command->'photos');
  exception when invalid_parameter_value then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end;
 end if;
 return member_internal.remember(mine.actor_id,'create_post',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','create_post','postId',made,'postVersion',1));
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
 update public.posts p set text=null,deleted_at=clock_timestamp() where p.post_id=any(mine) and p.deleted_at is null;
 return null;
end $$;
create or replace function member_internal.item_facts_but_pages(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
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
 from public.messages m join public.member_profiles a on a.member_id=m.writer_id where p_kind='message' and m.message_id=p_item
 union all
 select a.member_id,a.actor_id,true,l.removed_at is not null,l.published_at,member_internal.lesson_words(v),'[]'::jsonb
 from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v join public.member_profiles a on a.member_id=v.published_by
 where p_kind='lesson' and l.lesson_id=p_item
 union all
 select a.member_id,a.actor_id,false,l.wiped_at is not null,l.listed_at,concat_ws(E'\n',nullif(concat_ws(' ',n.w->>'producer',n.w->>'name',replace(n.w->>'vintage','non_vintage','non-vintage')),''),
  member_internal.price_words(l.amount_minor,l.currency),l.note),'[]'::jsonb
 from public.listings l join public.member_profiles a on a.member_id=l.seller_id cross join lateral (select member_internal.name_wine(l.wine_id,l.edition_id) w) n
 where p_kind='listing' and l.listing_id=p_item
 union all
 select a.member_id,a.actor_id,false,q.deleted_at is not null,q.asked_at,coalesce(q.words,''),'[]'::jsonb
 from public.listing_enquiries q join public.member_profiles a on a.member_id=q.buyer_id where p_kind='listing_enquiry' and q.enquiry_id=p_item
 union all
 select a.member_id,a.actor_id,false,r.deleted_at is not null,r.written_at,
  case when r.deleted_at is null then concat_ws(E'\n',member_internal.wine_line(r.wine_id,r.edition_id),(r.half_stars*0.5)::numeric(2,1)||' of 5 stars',r.text) else '' end,'[]'::jsonb
 from public.wine_reviews r join public.member_profiles a on a.member_id=r.member_id where p_kind='wine_review' and r.review_id=p_item
 union all
 select a.member_id,a.actor_id,false,c.deleted_at is not null,c.added_at,
  case when c.deleted_at is null then concat_ws(E'\n',member_internal.wine_line(c.wine_id,c.edition_id),member_internal.price_words(c.amount_minor,c.currency),c.shop,c.seen_on::text) else '' end,'[]'::jsonb
 from public.wine_prices c join public.member_profiles a on a.member_id=c.member_id where p_kind='wine_price' and c.price_id=p_item $$;
create or replace function member_internal.comments_for(p_reader uuid,p_post uuid) returns setof public.comments
language sql stable security definer set search_path='' as $$
 with allowed as (select (member_internal.actor_standing(p_reader)).age_confirmed yes),
  writers as materialized (select a.member_id from (select distinct c.author_member_id from public.comments c where (select yes from allowed) and c.post_id=p_post and c.deleted_at is null) o
   join public.member_profiles a on a.member_id=o.author_member_id
  where not member_internal.has_muted(p_reader,a.actor_id) and member_internal.writer_opens(p_reader,a.member_id,p_post))
 select c.* from public.comments c join writers w on w.member_id=c.author_member_id
 where (select yes from allowed) and c.post_id=p_post and c.deleted_at is null and not member_internal.is_hidden('comment',c.comment_id) $$;
create or replace function member_internal.post_view(p_reader uuid,p public.posts) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('postId',p.post_id,'author',member_internal.person(p.author_member_id),'canChange',x.own,'canDelete',x.own,
  'postVersion',case when x.own then p.version end,'audience',p.audience,'text',p.text,'photos',member_internal.item_photos(p_reader,'post',p.post_id),'wines','[]'::jsonb,
  'postedAt',member_internal.moment(p.posted_at),'changedAt',member_internal.moment(p.changed_at),'likes','{"count":0,"mine":false}'::jsonb,'comments',(select count(*) from member_internal.comments_for(p_reader,p.post_id)))
 from (select a.actor_id=p_reader own from public.member_profiles a where a.member_id=p.author_member_id) x $$;
create or replace function public.read_feed(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;mark record;most constant integer:=20;answer jsonb;
begin
 if jsonb_typeof(p_query) is distinct from 'object' or coalesce(p_query->'view' not in ('"latest"','"following"','"person"','"producer"','"wine"'),true)
 or p_query-array['view','after','fromYear','toYear','id','editionId']<>'{}' or coalesce(jsonb_typeof(p_query->'after')<>'string',false) then
  raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 if p_query-'after'<>'{"view":"latest"}' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 mark:=member_internal.page_after('FEED',p_query->>'after');
 with found as materialized (select * from (
   (select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id where p.deleted_at is null and p.audience in ('everyone','members')
     and not member_internal.has_muted(mine.actor_id,a.actor_id) and (p.posted_at,p.post_id)<(mark.at,mark.id) and member_internal.can_see(mine.actor_id,'post',p.post_id) order by p.posted_at desc,p.post_id desc limit most+1)
   union all
   (select p.* from public.posts p where p.deleted_at is null and p.audience in ('followers','only_me') and p.author_member_id=mine.member_id
     and (p.posted_at,p.post_id)<(mark.at,mark.id) and member_internal.can_see(mine.actor_id,'post',p.post_id) order by p.posted_at desc,p.post_id desc limit most+1)
   union all
   select q.* from public.member_follows f join public.member_profiles a on a.member_id=f.followed_id cross join lateral (
     select p.* from public.posts p where p.deleted_at is null and p.audience='followers' and p.author_member_id=f.followed_id
     and (p.posted_at,p.post_id)<(mark.at,mark.id) and member_internal.can_see(mine.actor_id,'post',p.post_id) order by p.posted_at desc,p.post_id desc limit most+1) q
    where f.follower_id=mine.member_id and f.state='yes' and not member_internal.has_muted(mine.actor_id,a.actor_id)) c
   order by c.posted_at desc,c.post_id desc limit most+1),
  page as (select * from found f order by f.posted_at desc,f.post_id desc limit most)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.post_view(mine.actor_id,g::public.posts) order by g.posted_at desc,g.post_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(g.posted_at,g.post_id) from page g order by g.posted_at,g.post_id limit 1) end) into answer;
 return member_internal.safety_answer('latest',answer);
end $$;
create or replace function public.read_post(p_post_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;found public.posts%rowtype;
begin
 if p_post_id is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 select * into found from public.posts p where p.post_id=p_post_id;
 if (found.author_member_id is distinct from mine.member_id or found.deleted_at is not null) and not (member_internal.standing(mine.member_id)).age_confirmed then
  raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if found.deleted_at is not null and member_internal.post_opens(mine.actor_id,p_post_id,false) and exists(select 1 from member_internal.comments_for(mine.actor_id,p_post_id)) then
  return member_internal.safety_answer('post',jsonb_build_object('state','deleted','postId',p_post_id));end if;
 if not member_internal.can_see(mine.actor_id,'post',p_post_id) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 return member_internal.safety_answer('post',jsonb_build_object('state','shown','post',member_internal.post_view(mine.actor_id,found)));
end $$;
create or replace function public.read_comments(p_post_id uuid,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;most constant integer:=50;answer jsonb;
begin
 if p_post_id is null or p_after !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not member_internal.post_opens(mine.actor_id,p_post_id,false) or (not member_internal.can_see(mine.actor_id,'post',p_post_id)
  and not exists(select 1 from member_internal.comments_for(mine.actor_id,p_post_id))) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 with mine_to_read as materialized (select * from member_internal.comments_for(mine.actor_id,p_post_id)),
  places as (select r.*,true shown from mine_to_read r union all
   select c.*,false from public.comments c where c.comment_id in (select r.reply_to from mine_to_read r) and not exists(select 1 from mine_to_read r where r.comment_id=c.comment_id)),
  start as (select l.written_at,l.comment_id from places l where l.comment_id=p_after::uuid),
  found as (select * from places l where p_after is null or (l.written_at,l.comment_id)>(select s.written_at,s.comment_id from start s) order by l.written_at,l.comment_id limit most+1),
  page as (select * from found f order by f.written_at,f.comment_id limit most)
 select case when p_after is null or exists(select 1 from start) then jsonb_build_object('postId',p_post_id,'rows',(select coalesce(jsonb_agg(case when g.shown then jsonb_build_object('state','shown','commentId',g.comment_id,'author',member_internal.person(g.author_member_id),
    'isMine',g.author_member_id=mine.member_id,'text',g.text,'replyTo',g.reply_to,'at',member_internal.moment(g.written_at),'likes','{"count":0,"mine":false}'::jsonb)
   else jsonb_build_object('state','gone','commentId',g.comment_id) end order by g.written_at,g.comment_id),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select g.comment_id from page g order by g.written_at desc,g.comment_id desc limit 1) end) end into answer;
 if answer is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 return member_internal.safety_answer('comments',answer);
end $$;
drop function public.public_feed(jsonb),public.public_post(uuid),public.public_comments(uuid,text),member_internal.feed_view(public.member_profiles,jsonb),
 member_internal.feed_rows(public.member_profiles,jsonb,timestamptz,uuid,integer),member_internal.first_shown(uuid,refcursor,integer),member_internal.feed_query_ok(jsonb),member_internal.post_answer(uuid,public.posts),
 member_internal.comments_answer(public.member_profiles,uuid,text),member_internal.name_post_wines(uuid,jsonb),member_internal.post_wines_ok(jsonb);
drop table public.post_items;
notify pgrst,'reload schema';
