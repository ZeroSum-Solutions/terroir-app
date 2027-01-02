-- Down 0244: 0243 as it was. A wine's story loses its tastings and the lessons by a page, and the watched list asks about each entry again. 0244 stores no row, so
-- nothing is refused, and it changes no table, so it waits for nothing.
drop function member_internal.watch_view(uuid,uuid[],timestamptz[],timestamptz[]);
drop function member_internal.story_entries(uuid,uuid[],timestamptz[],uuid,text,text[],integer);
create function member_internal.story_entries(p_actor uuid,p_wine_id uuid,p_seen_until timestamptz)
returns table(said text,arrived text,kind text,id text,is_new boolean,vintages jsonb,shows jsonb)
language sql stable security definer set search_path='' as $$
 with page as materialized (select p.wine_id,p.added_at,member_internal.wine_ids(p.wine_id) ids
   from member_internal.wine_now(p_wine_id,null) n join public.wine_pages p on p.wine_id=n.wine_id),
 found as (
  select 'wine_statement' kind,p.wine_id id,p.added_at said,p.added_at arrived,'{}'::uuid[] editions,'This wine was added to Terroir.' words,null::jsonb lesson from page p
  union all
  select 'wine_statement',e.edition_id,e.added_at,e.added_at,array[e.edition_id],
   case when e.year is null then 'The non-vintage wine was added to Terroir.' else 'The '||e.year||' vintage was added to Terroir.' end,null
  from page p join public.wine_page_editions e on e.wine_id=p.wine_id
  union all
  -- One lookup per id, because the index can't answer for an array. It arrived when a version first named the wine. It is here only while the newest version still does.
  select 'lesson',l.lesson_id,l.published_at,f.first_at,w.editions,null,v.content
  from page p cross join lateral (select x.lesson_id,min(x.published_at) first_at
     from unnest(p.ids) i join public.lesson_versions x on x.content->'wines' @> jsonb_build_array(jsonb_build_object('wineId',i)) group by x.lesson_id) f
   join public.lessons l on l.lesson_id=f.lesson_id and l.author='terroir'
   cross join lateral member_internal.lesson_newest(l.lesson_id) v
   cross join lateral (select count(*) named,coalesce(array_agg(distinct n.edition_id) filter(where n.edition_id is not null),'{}') editions
     from jsonb_array_elements(member_internal.lesson_wines_now(v.content->'wines')) y(j)
      cross join lateral (select (y.j->>'wineId')::uuid wine_id,(y.j->>'editionId')::uuid edition_id) n where n.wine_id=p.wine_id) w
  where w.named>0 and member_internal.can_see(p_actor,'lesson',l.lesson_id))
 select member_internal.moment(f.said),member_internal.moment(f.arrived),f.kind,f.id::text,coalesce(f.arrived>p_seen_until,false),
  (select coalesce(jsonb_agg(jsonb_build_object('editionId',e.edition_id,'vintage',member_internal.wine_vintage(e)) order by e.year nulls last),'[]')
    from public.wine_page_editions e where e.edition_id=any(f.editions)),
  case f.kind when 'lesson' then jsonb_build_object('source','{"state":"terroir"}'::jsonb,'title',f.lesson->'title','summary',f.lesson->'summary')
   else jsonb_build_object('source',(select jsonb_build_object('state','outside','source',o->'name','link',o->'url','confidence',o->'confidence') from member_internal.member_origin() o),
    'text',f.words,'cut',false,'rating',null) end
 from found f $$;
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
create function member_internal.watch_view(p_actor uuid,p_wine_id uuid,p_since timestamptz,p_seen_until timestamptz) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('since',member_internal.moment(p_since),'seenUntil',member_internal.moment(p_seen_until),
  'readTo',greatest(member_internal.moment(p_seen_until) collate "C",max(e.arrived collate "C")),'newCount',least(count(*) filter(where e.is_new),100))
 from (select s.arrived,s.is_new from member_internal.story_entries(p_actor,p_wine_id,p_seen_until) s
  union all select member_internal.moment(w.arrived),w.own is null from member_internal.story_written(p_actor,p_wine_id,null,'watch',p_seen_until,null,100) w) e $$;
create or replace function member_internal.story_shows(p_actor uuid,p_wine_id uuid,p_kind text,p_id uuid) returns jsonb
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
create or replace function public.read_watched_wines() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();answer jsonb;
begin
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('wineId',h.wine_id,
   'wine',(select jsonb_build_object('producer',p.producer,'name',p.name) from member_internal.wine_now(h.wine_id,null) n join public.wine_pages p on p.wine_id=n.wine_id),
   'watch',member_internal.watch_view(mine.actor_id,h.wine_id,h.since,h.seen_until)) order by h.since desc,h.wine_id),'[]')) into answer
 from (select coalesce(p.merged_into,p.wine_id) wine_id,min(w.since) since,min(w.seen_until) seen_until
   from public.wine_watches w join public.wine_pages p on p.wine_id=w.wine_id where w.member_id=mine.member_id group by 1) h;
 return member_internal.safety_answer('watched',answer);
end $$;
drop function member_internal.story_vintages(uuid,uuid[]);
revoke all on function member_internal.story_entries(uuid,uuid,timestamptz),member_internal.story_written(uuid,uuid,uuid,text,timestamptz,text[],integer),member_internal.watch_view(uuid,uuid,timestamptz,timestamptz)
 from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
