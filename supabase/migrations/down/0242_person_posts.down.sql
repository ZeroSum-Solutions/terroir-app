-- Down 0242: 0241 as it was. Nothing that somebody wrote is lost. Moderators' reports count with everybody's again, and comments that aren't shown give their
-- real id again: switch `comment` off first. Only the first lock waits. If the other is busy, the file stops with 55P03: run it again.
lock table public.write_allowances in access exclusive mode;
lock table member_internal.allowance_uses in access exclusive mode nowait;
drop function public.read_person_comments(uuid,text);
create or replace function member_internal.feed_query_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='object' then p->'view' in ('"latest"','"following"','"person"','"producer"','"wine"') and p-array['view','after','fromYear','toYear','id','editionId']='{}'
  and coalesce(jsonb_typeof(p->'after')='string',true) and (p->'view'<>'"wine"' or not p ?| array['fromYear','toYear'] and (p->'id')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$'
   and coalesce((p->'editionId')::text ~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',true)) and (p->'view'<>'"producer"' or p-array['view','id','after']='{}' and member_internal.uuid_ok(p->'id')) end,false) $$;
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
 if p_query->>'view' not in ('latest','wine','producer') or p_query ?| array['fromYear','toYear'] or (p_query->>'view'='latest' and p_query ?| array['id','editionId']) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 if mine.member_id is not null and not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 mark:=member_internal.page_after('FEED',p_query->>'after');
 with found as materialized (select * from member_internal.feed_rows(mine,p_query,mark.at,mark.id,most+1)),
  page as (select * from found f order by f.posted_at desc,f.post_id desc limit most)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.post_view(mine.actor_id,g::public.posts) order by g.posted_at desc,g.post_id desc),'[]') from page g),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(g.posted_at,g.post_id) from page g order by g.posted_at,g.post_id limit 1) end) into answer;
 return member_internal.safety_answer(p_query->>'view',answer);
end $$;
create or replace function member_internal.comments_answer(mine public.member_profiles,p_post_id uuid,p_after text) returns jsonb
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
  perform member_internal.use_allowance(mine.actor_id,'report');
  insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,note,item_text,photos,photo_ids,digest)
   values(p_kind,p_item,1+(select count(*) from public.content_reports r where r.kind=p_kind and r.item_id=p_item),mine.actor_id,f.author_actor_id,f.author_member_id,f.shared,
    p_reason,p_note,f.words,f.photos,array(select (x->>'mediaId')::uuid from jsonb_array_elements(f.photos) x),version_digest) returning * into made;
  outcome:='done';
 end if;
 return member_internal.remember(mine.actor_id,'report',p_operation_key,req,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','report',
  'item',jsonb_build_object('kind',p_kind,'id',p_item),'reportId',made.report_id,'outcome',outcome));
end $$;
drop function member_internal.stand_in(uuid);
delete from public.write_allowances where action='moderate';
notify pgrst,'reload schema';
