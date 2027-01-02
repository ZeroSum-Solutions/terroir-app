-- 0242: what moderation needs before posts and comments are switched on. The contracts are src/domains/pilot/feed/port.ts and safety/port.ts. Two
-- functions, and five that are replaced: three of 0232, comments_answer of 0231 and report_content of 0213. One row in write_allowances. Additive.
-- Requires 0241.
--
-- ONE PERSON'S POSTS. read_feed and public_feed know the view `person`: what somebody posted under their own name, newest first, twenty a page, each
-- asked through can_see. Never a post by a producer's page, for its writer and a moderator neither: the list would say who wrote it. It doesn't ask
-- whether the profile opens, because open posts of a closed profile stand in `latest` too. Mutes don't count: the reader named the person. An id that
-- nobody has answers like one with nothing to see. The reader's own list asks for no age.
-- ONE PERSON'S COMMENTS. read_person_comments, for moderators alone: each comment can be read below its post, but all of them in one list is
-- something new. Everybody else gets FEED_NOT_FOUND, whatever the id. Comments below a page's post and below a deleted one are in it, as they stay readable there.
-- WHAT BOTH LEAVE OUT. What the moderator can't open: posts for the followers of somebody whom they don't follow, and everything when one blocked the other.
-- A MODERATOR'S REPORTS count under `moderate`, 120 an hour, and not under `report`: to hide something that nobody reported, they report it first, and
-- somebody can post 30 times an hour and comment 120 times.
-- WHAT ISN'T SHOWN HAS NO ID. Below a post, a comment that is closed to the reader and has answers is a row `gone`. Its real id could be reported, because a
-- report looks past the block that closed it, and whoever reported it then saw whose things went. So the row, the `replyTo` of its answers and `next` give
-- a stand-in: the same at every read, and an id that nobody has. Whoever saw the comment before has its real id and can still
-- report it, and whoever answered it finds that id in their own records (0240). A place whose comment went and has no answer is refused, as since 0214.
do $$begin
 if to_regprocedure('member_internal.suspended_by_name(uuid)') is null then
  raise exception using errcode='55000',message='PERSON_POSTS_REQUIRES_0241';end if;
end $$;
insert into public.write_allowances(action,hourly) values('moderate',120);

-- 0232's, with the view `person`.
create or replace function member_internal.feed_query_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='object' then p->'view' in ('"latest"','"following"','"person"','"producer"','"wine"') and p-array['view','after','fromYear','toYear','id','editionId']='{}'
  and coalesce(jsonb_typeof(p->'after')='string',true) and (p->'view'<>'"wine"' or not p ?| array['fromYear','toYear'] and (p->'id')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$'
   and coalesce((p->'editionId')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',true)) and (p->'view' not in ('"producer"','"person"') or p-array['view','id','after']='{}' and member_internal.uuid_ok(p->'id')) end,false) $$;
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
    and (p.page_id is not null or not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id))
   order by p.posted_at desc,p.post_id desc;
 elsif p_query->>'view'='producer' then
  open newest for select p.* from public.posts p where p.page_id=(p_query->>'id')::uuid and p.deleted_at is null and (p.posted_at,p.post_id)<(p_at,p_id) and (p.audience='everyone' or mine.member_id is not null)
   order by p.posted_at desc,p.post_id desc;
 elsif p_query->>'view'='person' then
  open newest for select p.* from public.posts p where p.author_member_id=(p_query->>'id')::uuid and p.page_id is null and p.deleted_at is null and (p.posted_at,p.post_id)<(p_at,p_id)
    and (p.audience='everyone' or (p.audience='members' and mine.member_id is not null) or p.author_member_id=mine.member_id
     or (p.audience='followers' and exists(select 1 from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p.author_member_id and f.state='yes')))
   order by p.posted_at desc,p.post_id desc;
 elsif mine.member_id is null then
  open newest for select p.* from public.posts p where p.deleted_at is null and p.audience='everyone' and (p.posted_at,p.post_id)<(p_at,p_id) order by p.posted_at desc,p.post_id desc;
 else
  -- 0213's three places, so that it never walks through what is for the followers of people that the reader doesn't follow.
  open newest for select p.* from public.posts p join public.member_profiles a on a.member_id=p.author_member_id where p.deleted_at is null and p.audience in ('everyone','members')
    and (p.page_id is not null or not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id)) and (p.posted_at,p.post_id)<(p_at,p_id)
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
 if p_query->>'view' not in ('latest','wine','producer','person') or p_query ?| array['fromYear','toYear'] or (p_query->>'view'='latest' and p_query ?| array['id','editionId']) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if mine.member_id is not null and not (p_query->>'view'='person' and (p_query->>'id')::uuid=mine.member_id) and not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 mark:=member_internal.page_after('FEED',p_query->>'after');
 with found as materialized (select * from member_internal.feed_rows(mine,p_query,mark.at,mark.id,most+1)),
  page as (select * from found f order by f.posted_at desc,f.post_id desc limit most)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.post_view(mine.actor_id,g::public.posts) order by g.posted_at desc,g.post_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(g.posted_at,g.post_id) from page g order by g.posted_at,g.post_id limit 1) end) into answer;
 return member_internal.safety_answer(p_query->>'view',answer);
end $$;

-- The id that stands in for a comment that isn't shown. Comment ids are random, so nobody finds the real one from it.
create function member_internal.stand_in(p_id uuid) returns uuid language sql immutable strict set search_path='' as $$
 select overlay(overlay(left(encode(sha256(uuid_send(p_id)),'hex'),32) placing '4' from 13) placing 'a' from 17)::uuid $$;
-- 0231's.
create or replace function member_internal.comments_answer(mine public.member_profiles,p_post_id uuid,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=50;answer jsonb;
begin
 if p_post_id is null or p_after !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 if not member_internal.post_opens(mine.actor_id,p_post_id,false) or (not member_internal.can_see(mine.actor_id,'post',p_post_id)
  and not exists(select 1 from member_internal.comments_for(mine.actor_id,p_post_id))) then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 with mine_to_read as materialized (select * from member_internal.comments_for(mine.actor_id,p_post_id)),
  places as (select r.*,true shown,r.comment_id told from mine_to_read r union all
   select c.*,false,member_internal.stand_in(c.comment_id) from public.comments c where c.comment_id in (select r.reply_to from mine_to_read r) and not exists(select 1 from mine_to_read r where r.comment_id=c.comment_id)),
  start as (select l.written_at,l.comment_id from places l where p_after::uuid in (l.comment_id,member_internal.stand_in(l.comment_id))),
  found as (select * from places l where p_after is null or (l.written_at,l.comment_id)>(select s.written_at,s.comment_id from start s) order by l.written_at,l.comment_id limit most+1),
  page as (select * from found f order by f.written_at,f.comment_id limit most)
 select case when p_after is null or exists(select 1 from start) then jsonb_build_object('postId',p_post_id,'rows',(select coalesce(jsonb_agg(case when g.shown then jsonb_build_object('state','shown','commentId',g.comment_id,'author',member_internal.person(g.author_member_id),
    'isMine',coalesce(g.author_member_id=mine.member_id,false),'text',g.text,'replyTo',(select t.told from places t where t.comment_id=g.reply_to),'at',member_internal.moment(g.written_at),'likes','{"count":0,"mine":false}'::jsonb)
   else jsonb_build_object('state','gone','commentId',g.told) end order by g.written_at,g.comment_id),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select g.told from page g order by g.written_at desc,g.comment_id desc limit 1) end) end into answer;
 if answer is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 return member_internal.safety_answer('comments',answer);
end $$;

create function public.read_person_comments(p_member_id uuid,p_after text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();most constant integer:=50;mark record;c public.comments%rowtype;shut uuid[]:='{}';n integer:=0;list jsonb:='[]';last_mark text;next_mark text;
begin
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if member_internal.moderator_refusal(mine.actor_id) is not null then raise exception using errcode='42501',message='FEED_NOT_FOUND';end if;
 if p_member_id is null then raise exception using errcode='22023',message='FEED_REQUEST_INVALID';end if;
 mark:=member_internal.page_after('FEED',p_after);
 -- A block closes every comment of this person, so it is asked once. So is a post that doesn't open. Below one that was deleted comments stay readable.
 if not coalesce((select member_internal.blocked_between(mine.actor_id,a.actor_id) from public.member_profiles a where a.member_id=p_member_id),true) then
  for c in select x.* from public.comments x where x.author_member_id=p_member_id and x.deleted_at is null and (x.written_at,x.comment_id)<(mark.at,mark.id) order by x.written_at desc,x.comment_id desc loop
   continue when c.post_id=any(shut);
   if member_internal.can_see(mine.actor_id,'comment',c.comment_id) then
    if n=most then next_mark:=last_mark;exit;end if;
    n:=n+1;last_mark:=member_internal.page_mark(c.written_at,c.comment_id);list:=list||jsonb_build_object('commentId',c.comment_id,'postId',c.post_id,'text',c.text,'at',member_internal.moment(c.written_at));
   elsif not member_internal.post_opens(mine.actor_id,c.post_id,false) then shut:=shut||c.post_id;end if;
  end loop;
 end if;
 return member_internal.safety_answer('person_comments',jsonb_build_object('memberId',p_member_id,'rows',list,'next',next_mark));
end $$;

-- 0213's.
create or replace function public.report_content(p_operation_key uuid,p_kind text,p_item uuid,p_reason text,p_note text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb;prior jsonb;f record;made public.content_reports%rowtype;same boolean;waiting integer;version_digest text;refusal text;outcome text:='unchanged';
begin
 if p_operation_key is null or p_item is null or coalesce(p_kind !~ '^[a-z][a-z_]{2,40}$',true) or (p_note is not null and not member_internal.words_ok(p_note,1000))
 or coalesce(p_reason not in ('spam','harassment','hate','threat','sexual','minor','private_details','impersonation','false_wine','other'),true)
 or (p_reason='other' and p_note is null) then raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 req:=jsonb_build_array(p_kind,p_item,p_reason,p_note);
 prior:=member_internal.replay('SAFETY',mine.actor_id,'report',p_operation_key,req);
 if prior is not null then return prior;end if;
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not exists(select 1 from public.surface_switches w where w.kind=p_kind) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 refusal:=member_internal.report_refusal(mine.actor_id,p_kind,p_item);
 if refusal is null then
  perform member_internal.lock_case(mine.actor_id,p_kind,p_item);
  refusal:=member_internal.report_refusal(mine.actor_id,p_kind,p_item);
 end if;
 if refusal is not null then raise exception using errcode=case refusal when 'SAFETY_SELF' then '22023' else '42501' end,message=refusal;end if;
 select * into f from member_internal.item_facts(p_kind,p_item);
 version_digest:=member_internal.request_digest(jsonb_build_array(f.words,f.photos));
 select count(*),coalesce(bool_or(r.digest=version_digest),false) into waiting,same from public.content_reports r
  where r.kind=p_kind and r.item_id=p_item and r.reporter_actor_id=mine.actor_id and r.number>member_internal.reports_closed(p_kind,p_item);
 if same or waiting>=3 then
  select * into made from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.reporter_actor_id=mine.actor_id order by r.number desc limit 1;
 else
  perform member_internal.use_allowance(mine.actor_id,case when member_internal.moderator_refusal(mine.actor_id) is null then 'moderate' else 'report' end);
  insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,note,item_text,photos,photo_ids,digest)
   values(p_kind,p_item,1+(select count(*) from public.content_reports r where r.kind=p_kind and r.item_id=p_item),mine.actor_id,f.author_actor_id,f.author_member_id,f.shared,
    p_reason,p_note,f.words,f.photos,array(select (x->>'mediaId')::uuid from jsonb_array_elements(f.photos) x),version_digest) returning * into made;
  outcome:='done';
 end if;
 return member_internal.remember(mine.actor_id,'report',p_operation_key,req,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','report',
  'item',jsonb_build_object('kind',p_kind,'id',p_item),'reportId',made.report_id,'outcome',outcome));
end $$;

revoke all on function member_internal.stand_in(uuid),public.read_person_comments(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_person_comments(uuid,text) to authenticated;
notify pgrst,'reload schema';
