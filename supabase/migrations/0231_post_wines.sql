-- 0231: wines on a post, and posts that a visitor can read. The contract is src/domains/pilot/feed/port.ts, and "IN STEPS" there says what is not here
-- yet: a page's post, changing a post, years in `latest`, and the lists `following`, `person` and `producer` stay SAFETY_NOT_OPEN. Additive: one
-- table, three functions for the app server. Requires 0230. Replaces 0213's create_post, delete_post, end_posts and read_feed, 0214's comments_for,
-- post_view, read_post and read_comments, and 0222's item_facts_but_pages.
--
-- A WINE ON A POST is a page and one of its vintages, or none. It is kept as wine_now answers it on that day, and named by name_wine at every read: so
-- it follows a merge, and one whose page a moderator hid is left out. It changes nothing about who sees the post.
-- A VISITOR, or somebody who has not joined or whose account is off, is null as the reader, after the app server checked the age. They find only
-- what is for everyone, by the same post_opens and comment_opens. No block can be theirs: a member who is signed in is never answered as a visitor.
-- LOCKS: only the keys, on the page and the vintage of each wine. Hiding a page changes only what is shown, so a post doesn't wait for it.
--
-- New refusal: PT409 FEED_WINE_NOT_FOUND, for a wine that wine_now doesn't answer. Nothing is saved then.
do $$begin
 if to_regprocedure('public.read_my_gone_bottles(text)') is null then
  raise exception using errcode='55000',message='POST_WINES_REQUIRES_0230';end if;
end $$;

-- In the person's own order. named_at: when the post first named it, for the story of the wine once a post can be changed.
create table public.post_items (
 post_id uuid not null references public.posts(post_id) on delete restrict,
 position smallint not null check(position between 1 and 12),
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 edition_id uuid references public.wine_page_editions(edition_id) on delete restrict,
 named_at timestamptz not null,
 primary key(post_id,position),
 constraint post_items_once_key unique nulls not distinct(post_id,wine_id,edition_id)
);
create index post_items_wine_idx on public.post_items(wine_id,post_id);
create index post_items_edition_idx on public.post_items(edition_id);

-- The wines as the command sends them: at most twelve, each once.
create function member_internal.post_wines_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='array' and jsonb_array_length(p)<=12 then (select bool_and(case when jsonb_typeof(x)='object' then x-array['wineId','editionId']='{}'
   and (x->'wineId')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$' and (x->'editionId')::text ~ '^(null|"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")$' end is true)
   and count(distinct x)=count(*) from jsonb_array_elements(p) x) end,p='[]',false) $$;
-- Stores them, and says whether all were found. Two that became the same one are one, at the first place.
create function member_internal.name_post_wines(p_post uuid,p_wines jsonb) returns boolean language sql volatile security definer set search_path='' as $$
 with picked as (select a.n,w.wine_id,w.edition_id from jsonb_array_elements(p_wines) with ordinality a(x,n)
   left join lateral member_internal.wine_now((a.x->>'wineId')::uuid,(a.x->>'editionId')::uuid) w on true),
  kept as (insert into public.post_items(post_id,position,wine_id,edition_id,named_at) select p_post,row_number() over(order by min(k.n)),k.wine_id,k.edition_id,(select p.posted_at from public.posts p where p.post_id=p_post)
   from picked k where k.wine_id is not null group by k.wine_id,k.edition_id)
 select not exists(select 1 from picked k where k.wine_id is null) $$;

-- 0213's, with wines. A page's post still waits for its migration.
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
-- 0213's, and the wines go too.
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

-- 0222's. Of a post its words and then a line for each wine, because a report can be about a false one.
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
 select a.member_id,a.actor_id,false,t.deleted_at is not null,t.posted_at,
  concat_ws(E'\n',t.text,(select string_agg(z.l,E'\n' order by z.n) from (select member_internal.wine_line(i.wine_id,i.edition_id) l,min(i.position) n from public.post_items i where i.post_id=t.post_id group by 1) z)),member_internal.item_photos_for_report('post',t.post_id)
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

-- 0214's. The server has checked a visitor's age.
create or replace function member_internal.comments_for(p_reader uuid,p_post uuid) returns setof public.comments
language sql stable security definer set search_path='' as $$
 with allowed as (select p_reader is null or (member_internal.actor_standing(p_reader)).age_confirmed yes),
  writers as materialized (select a.member_id from (select distinct c.author_member_id from public.comments c where (select yes from allowed) and c.post_id=p_post and c.deleted_at is null) o
   join public.member_profiles a on a.member_id=o.author_member_id
  where not member_internal.has_muted(p_reader,a.actor_id) and member_internal.writer_opens(p_reader,a.member_id,p_post))
 select c.* from public.comments c join writers w on w.member_id=c.author_member_id
 where (select yes from allowed) and c.post_id=p_post and c.deleted_at is null and not member_internal.is_hidden('comment',c.comment_id) $$;

-- 0214's, with the wines: each once, also when two pages became one since.
create or replace function member_internal.post_view(p_reader uuid,p public.posts) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('postId',p.post_id,'author',member_internal.person(p.author_member_id),'canChange',x.own,'canDelete',x.own,
  'postVersion',case when x.own then p.version end,'audience',p.audience,'text',p.text,'photos',member_internal.item_photos(p_reader,'post',p.post_id),
  'wines',(select coalesce(jsonb_agg(z.w order by z.n),'[]') from (select y.w,min(y.n) n from (select member_internal.name_wine(i.wine_id,i.edition_id) w,i.position n from public.post_items i where i.post_id=p.post_id) y
   where y.w is not null group by y.w) z),
  'postedAt',member_internal.moment(p.posted_at),'changedAt',member_internal.moment(p.changed_at),'likes','{"count":0,"mine":false}'::jsonb,'comments',(select count(*) from member_internal.comments_for(p_reader,p.post_id)))
 from (select coalesce(a.actor_id=p_reader,false) own from public.member_profiles a where a.member_id=p.author_member_id) x $$;

-- The query of a list, whether its view is there yet or not.
create function member_internal.feed_query_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='object' then p->'view' in ('"latest"','"following"','"person"','"producer"','"wine"') and p-array['view','after','fromYear','toYear','id','editionId']='{}'
  and coalesce(jsonb_typeof(p->'after')='string',true) and (p->'view'<>'"wine"' or not p ?| array['fromYear','toYear'] and (p->'id')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$'
   and coalesce((p->'editionId')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',true)) end,false) $$;
-- The newest posts of a query that somebody can see, as many as asked for. Of a writer who is shut to them, by a block, a withdrawn consent or an
-- account that is off, this is asked once and not for each post: or one person who wrote a lot would make the lists slow for everybody.
create function member_internal.first_shown(p_reader uuid,p_posts refcursor,p_most integer) returns setof public.posts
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
-- The newest posts of a list before a place. What is out by its audience, or muted, never gets as far as that question.
create function member_internal.feed_rows(mine public.member_profiles,p_query jsonb,p_at timestamptz,p_id uuid,p_most integer) returns setof public.posts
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
-- For a member or, without one, for a visitor.
create function member_internal.feed_view(mine public.member_profiles,p_query jsonb) returns jsonb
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
create or replace function public.read_feed(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not member_internal.feed_query_ok(p_query) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 return member_internal.feed_view(member_internal.reader_profile(),p_query);
end $$;
-- This and the two below: for the app server only, after it checked the visitor's age.
create function public.public_feed(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not member_internal.feed_query_ok(p_query) then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 return member_internal.feed_view(null,p_query)||'{"accountId":null}';
end $$;

-- 0214's read_post, in two parts: what anybody gets, and the age that a member is asked for first.
create function member_internal.post_answer(p_reader uuid,p_post public.posts) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if p_post.deleted_at is not null and member_internal.post_opens(p_reader,p_post.post_id,false) and exists(select 1 from member_internal.comments_for(p_reader,p_post.post_id)) then
  return member_internal.safety_answer('post',jsonb_build_object('state','deleted','postId',p_post.post_id));end if;
 if not member_internal.can_see(p_reader,'post',p_post.post_id) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 return member_internal.safety_answer('post',jsonb_build_object('state','shown','post',member_internal.post_view(p_reader,p_post)));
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
 return member_internal.post_answer(mine.actor_id,found);
end $$;
create function public.public_post(p_post_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare found public.posts%rowtype;
begin
 if p_post_id is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 select * into found from public.posts p where p.post_id=p_post_id;
 return member_internal.post_answer(null,found)||'{"accountId":null}';
end $$;

-- 0214's read_comments, in the same two parts.
create function member_internal.comments_answer(mine public.member_profiles,p_post_id uuid,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=50;answer jsonb;
begin
 if p_post_id is null or p_after !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 if not member_internal.post_opens(mine.actor_id,p_post_id,false) or (not member_internal.can_see(mine.actor_id,'post',p_post_id)
  and not exists(select 1 from member_internal.comments_for(mine.actor_id,p_post_id))) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 with mine_to_read as materialized (select * from member_internal.comments_for(mine.actor_id,p_post_id)),
  places as (select r.*,true shown from mine_to_read r union all
   select c.*,false from public.comments c where c.comment_id in (select r.reply_to from mine_to_read r) and not exists(select 1 from mine_to_read r where r.comment_id=c.comment_id)),
  start as (select l.written_at,l.comment_id from places l where l.comment_id=p_after::uuid),
  found as (select * from places l where p_after is null or (l.written_at,l.comment_id)>(select s.written_at,s.comment_id from start s) order by l.written_at,l.comment_id limit most+1),
  page as (select * from found f order by f.written_at,f.comment_id limit most)
 select case when p_after is null or exists(select 1 from start) then jsonb_build_object('postId',p_post_id,'rows',(select coalesce(jsonb_agg(case when g.shown then jsonb_build_object('state','shown','commentId',g.comment_id,'author',member_internal.person(g.author_member_id),
    'isMine',coalesce(g.author_member_id=mine.member_id,false),'text',g.text,'replyTo',g.reply_to,'at',member_internal.moment(g.written_at),'likes','{"count":0,"mine":false}'::jsonb)
   else jsonb_build_object('state','gone','commentId',g.comment_id) end order by g.written_at,g.comment_id),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select g.comment_id from page g order by g.written_at desc,g.comment_id desc limit 1) end) end into answer;
 if answer is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 return member_internal.safety_answer('comments',answer);
end $$;
create or replace function public.read_comments(p_post_id uuid,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;
begin
 if p_post_id is null or p_after !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mine:=member_internal.reader_profile();
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.comments_answer(mine,p_post_id,p_after);
end $$;
create function public.public_comments(p_post_id uuid,p_after text) returns jsonb language sql stable security definer set search_path='' as $$
 select member_internal.comments_answer(null,p_post_id,p_after)||'{"accountId":null}' $$;

alter table public.post_items enable row level security;
revoke all on public.post_items from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.public_feed(jsonb),public.public_post(uuid),public.public_comments(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.public_feed(jsonb),public.public_post(uuid),public.public_comments(uuid,text) to service_role;
notify pgrst,'reload schema';
