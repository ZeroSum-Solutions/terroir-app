-- 0234: reviews and posts in a wine's story, and one's own entries marked as such. The contract is src/domains/pilot/story/port.ts. Additive: two
-- indexes and two functions. Requires 0233. Replaces 0218's watch_view and story_view. The functions for the app keep their names and arguments.
--
-- WHAT JOINS. Each review that stands for this wine (reviews_now of 0222), and each post that names it (post_items of 0231), also one by a producer's
-- page (0232). can_see is asked for each one that is shown or counted, so nothing is open here that isn't open where it was written. What somebody the
-- reader muted wrote is left out, but not what stands under a page's name: that would tell who wrote it.
-- ONE'S OWN is the reader's review, and a post that post_part calls theirs. It says for whom it is, it is never new, and it is never counted.
-- ARRIVAL. A review arrives when it is first written. A post arrives when it first named this wine, under any of its ids and for any vintage.
-- COST. A wine can have thousands of both, and read_watched_wines asks for up to 200 wines. So story_written leaves out in plain SQL what is out by its
-- audience or muted, asks can_see about the rest one at a time, passes over a writer or a team that is shut to the reader after the first no, as
-- first_shown does for the feed, and stops at a full page or at a hundred new ones.
-- LOCKS: none. NO NEW REFUSAL.
do $$begin
 if to_regprocedure('member_internal.give_notices()') is null then
  raise exception using errcode='55000',message='STORY_SOURCES_REQUIRES_0233';end if;
end $$;

-- What came to a wine since somebody last looked, for each wine in their list.
create index wine_reviews_story_idx on public.wine_reviews(wine_id,written_at) where deleted_at is null;
create index post_items_story_idx on public.post_items(wine_id,named_at);

-- The reviews and posts that this reader may see, at most p_most of them. Null reads as a visitor. No row when the page is hidden.
-- p_for 'page': in the order of the story, after p_mark. 'new': the same, without one's own. 'watch': by arrival, the latest first. There one's own counts
-- for nothing but how far the story was read, so it is told only when it is the latest of all. p_since: only what arrived after it.
create function member_internal.story_written(p_actor uuid,p_wine_id uuid,p_edition_id uuid,p_for text,p_since timestamptz,p_mark text[],p_most integer)
returns table(said timestamptz,arrived timestamptz,kind text,id uuid,own text)
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;ids uuid[];editions uuid[];since timestamptz:=coalesce(p_since,'-infinity');waiting refcursor;r record;shut uuid[]:='{}';sees boolean;told boolean:=false;n integer:=0;
begin
 select m.* into mine from public.member_profiles m where m.actor_id=p_actor and m.closed_at is null;
 select member_internal.wine_ids(w.wine_id),case when w.edition_id is not null then member_internal.wine_edition_ids(w.edition_id) end into ids,editions from member_internal.wine_now(p_wine_id,p_edition_id) w;
 if not found then return;end if;
 open waiting for select c.*,a.actor_id,a.closed_at from (
   select v.written_at said,v.written_at arrived,'wine_review' kind,v.review_id id,v.member_id writer,null::uuid page_id,null::uuid team_id,v.audience,case when v.member_id=mine.member_id then v.audience end own
    from public.wine_reviews v where v.wine_id=any(ids) and v.deleted_at is null and v.written_at>since and (editions is null or v.edition_id=any(editions))
   union all
   select p.posted_at,i.arrived,'post',p.post_id,p.author_member_id,p.page_id,p.team_id,p.audience,case when p.author_member_id=mine.member_id and member_internal.post_part(mine.member_id,p)='writer' then p.audience end
    from (select x.post_id,min(x.named_at) arrived from public.post_items x where x.wine_id=any(ids) and x.named_at>since group by x.post_id having editions is null or bool_or(x.edition_id=any(editions))) i
     join public.posts p on p.post_id=i.post_id
    where p.deleted_at is null and not exists(select 1 from public.post_items y where y.post_id=i.post_id and y.wine_id=any(ids) and y.named_at<=since)) c
  join public.member_profiles a on a.member_id=c.writer
  where (c.audience='everyone' or (c.audience='members' and mine.member_id is not null) or c.writer=mine.member_id
    or (c.audience='followers' and exists(select 1 from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=c.writer and f.state='yes')))
   and (c.page_id is not null or not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id))
   and (p_for<>'new' or c.own is null)
   and (p_mark is null or (member_internal.moment(c.said) collate "C",member_internal.moment(c.arrived) collate "C",c.kind collate "C",c.id::text collate "C")<(p_mark[1],p_mark[2],p_mark[3],p_mark[4]))
  order by case when p_for='watch' then c.arrived else c.said end desc,c.arrived desc,c.kind collate "C" desc,c.id desc;
 while n<p_most loop
  fetch waiting into r;
  exit when not found;
  continue when coalesce(r.team_id,r.writer)=any(shut) or (p_for='watch' and r.own is not null and told);
  sees:=member_internal.can_see(p_actor,r.kind,r.id);
  -- Once pages were merged, somebody can have two reviews of one vintage, and only one of them stands.
  if sees and r.kind='wine_review' and cardinality(ids)>1 then sees:=exists(select 1 from member_internal.reviews_now(p_wine_id,r.writer) w where (w.r).review_id=r.id);end if;
  if sees then
   said:=r.said;arrived:=r.arrived;kind:=r.kind;id:=r.id;own:=r.own;told:=true;
   n:=n+case when p_for='watch' and own is not null then 0 else 1 end;
   return next;
  elsif (case when r.page_id is not null then not member_internal.page_shows(p_actor,r.page_id,r.team_id)
    when r.writer=mine.member_id then false
    else (select member_internal.blocked_between(p_actor,r.actor_id) or s.consent_withdrawn or (r.closed_at is null and not s.joined) from member_internal.standing(r.writer) s) end) then
   shut:=shut||coalesce(r.team_id,r.writer);end if;
 end loop;
 close waiting;
end $$;

-- What one of them shows, and the vintages of this wine that it names, from old to new. The caller has asked story_written, and p_wine_id is the page that stands.
create function member_internal.story_shows(p_actor uuid,p_wine_id uuid,p_kind text,p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('vintages',case when n.edition_id is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('editionId',n.edition_id,'vintage',n.vintage)) end,
   'source',member_internal.person((n.r).member_id),'halfStars',(n.r).half_stars,'text',left((n.r).text,400),'cut',coalesce(char_length((n.r).text)>400,false),
   'editedAt',member_internal.moment((n.r).changed_at),'byProducer',member_internal.works_for((n.r).member_id,p_wine_id))
  from public.wine_reviews v cross join lateral member_internal.reviews_now(p_wine_id,v.member_id) n where p_kind='wine_review' and v.review_id=p_id and (n.r).review_id=p_id
 union all
 select jsonb_build_object('vintages',(select coalesce(jsonb_agg(jsonb_build_object('editionId',e.edition_id,'vintage',member_internal.wine_vintage(e)) order by e.year nulls last),'[]') from public.wine_page_editions e
    where e.wine_id=p_wine_id and exists(select 1 from public.post_items i join public.wine_page_editions b on b.edition_id=i.edition_id
     where i.post_id=p_id and b.wine_id=any(member_internal.wine_ids(p_wine_id)) and b.year is not distinct from e.year)),
   'source',case when p.page_id is null then member_internal.person(p.author_member_id) else (select jsonb_build_object('state','page','pageId',g.page_id,'name',g.name) from public.producer_pages g where g.page_id=p.page_id) end,
   'text',left(p.text,400),'cut',coalesce(char_length(p.text)>400,false),'photo',member_internal.item_photos(p_actor,'post',p_id)->0)
  from public.posts p where p_kind='post' and p.post_id=p_id $$;

-- 0218's, with them. Of these it looks only at what arrived after the mark: nothing older changes how far to read, or the count.
create or replace function member_internal.watch_view(p_actor uuid,p_wine_id uuid,p_since timestamptz,p_seen_until timestamptz) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('since',member_internal.moment(p_since),'seenUntil',member_internal.moment(p_seen_until),
  'readTo',greatest(member_internal.moment(p_seen_until) collate "C",max(e.arrived collate "C")),'newCount',least(count(*) filter(where e.is_new),100))
 from (select s.arrived,s.is_new from member_internal.story_entries(p_actor,p_wine_id,p_seen_until) s
  union all select member_internal.moment(w.arrived),w.own is null from member_internal.story_written(p_actor,p_wine_id,null,'watch',p_seen_until,null,100) w) e $$;

-- 0218's, with them. What such an entry shows is read only once the page is cut.
create or replace function member_internal.story_view(p_reader public.member_profiles,p_wine_id uuid,p_edition_id uuid,p_only text,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=20;mark text[];now_at record;held record;answer jsonb;
begin
 if p_wine_id is null or p_only<>'new' then raise exception using errcode='22023',message='STORY_REQUEST_INVALID';end if;
 if p_after is not null then
  mark:=regexp_match(p_after,'^([0-9TZ:.-]{0,27}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z) ([a-z_]{1,20}) ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$');
  if mark is null then raise exception using errcode='22023',message='STORY_REQUEST_INVALID';end if;
 end if;
 select n.wine_id,n.edition_id into now_at from member_internal.wine_now(p_wine_id,p_edition_id) n;
 if not found then raise exception using errcode='42501',message='STORY_NOT_FOUND';end if;
 select min(w.since) since,min(w.seen_until) seen_until into held from public.wine_watches w
  where w.member_id=p_reader.member_id and w.wine_id=any(member_internal.wine_ids(now_at.wine_id));
 with found as (select e.*,row_number() over(order by e.said collate "C" desc,e.arrived collate "C" desc,e.kind collate "C" desc,e.id collate "C" desc) n from (
   select s.said,s.arrived,s.kind,s.id,s.is_new,null::text own,s.shows||jsonb_build_object('vintages',s.vintages) shows
    from member_internal.story_entries(p_reader.actor_id,now_at.wine_id,held.seen_until) s
    where (now_at.edition_id is null or s.vintages @> jsonb_build_array(jsonb_build_object('editionId',now_at.edition_id))) and (p_only is null or s.is_new)
     and (mark is null or (s.said collate "C",s.arrived collate "C",s.kind collate "C",s.id collate "C")<(mark[1],mark[2],mark[3],mark[4]))
   union all
   -- Nothing is new to somebody who doesn't watch the wine.
   select member_internal.moment(w.said),member_internal.moment(w.arrived),w.kind,w.id::text,coalesce(w.own is null and w.arrived>held.seen_until,false),w.own,null
    from member_internal.story_written(p_reader.actor_id,now_at.wine_id,now_at.edition_id,coalesce(p_only,'page'),case when p_only='new' then coalesce(held.seen_until,'infinity') end,mark,most+1) w) e)
 select jsonb_build_object('wineId',now_at.wine_id,'editionId',now_at.edition_id,
  'watch',case when held.since is not null then member_internal.watch_view(p_reader.actor_id,now_at.wine_id,held.since,held.seen_until) end,
  'rows',coalesce(jsonb_agg(coalesce(f.shows,member_internal.story_shows(p_reader.actor_id,now_at.wine_id,f.kind,f.id::uuid))
    ||jsonb_build_object('kind',f.kind,'id',f.id,'date',f.said,'arrivedAt',f.arrived,'isNew',f.is_new,'own',f.own) order by f.n) filter(where f.n<=most),'[]'),
  'next',case when count(*)>most then max(concat_ws(' ',f.said,f.arrived,f.kind,f.id)) filter(where f.n=most) end) into answer from found f;
 return member_internal.safety_answer('story',answer);
end $$;

revoke all on function member_internal.story_written(uuid,uuid,uuid,text,timestamptz,text[],integer),member_internal.story_shows(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
