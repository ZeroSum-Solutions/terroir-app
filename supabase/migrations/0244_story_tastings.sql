-- 0244: tastings and lessons by a producer's page in a wine's story, and one walk for all the wines that somebody watches. The contract is
-- src/domains/pilot/story/port.ts. Additive: no table, no column, no index. Requires 0243. Replaces story_shows and story_view of 0234 and read_watched_wines of
-- 0218. story_entries of 0218 and story_written of 0234 become one function, and watch_view of 0234 takes many wines. The functions for the app stay as they are.
--
-- TASTINGS are those that `wine_events` of 0236 gives this reader: none that was cancelled, and none by a wine that is still covered, for organisers neither. One
-- entry for each, however many pours are this wine. It stands at its start and arrives when this wine was first shown there. Its source is the club.
-- LESSONS BY A PAGE stand beside those of Terroir, under the page's name, by the same rules. While a moderator hides the page its team doesn't find them either.
-- NO ANSWER says who planned a tasting, who wrote a lesson, where a tasting is or who comes. club_events.changed_by is never read.
-- THE PAGE ITSELF has the origin that Wines gives it since 0223 and 0239, as on its own page, and no longer `Added by a member` whatever it is. A vintage that came with a
-- catalog has no entry: nobody added it, and the page's own stands for all of them. After a merge the page and each year stand under the earliest day that either page
-- has for them, so a merge announces nothing that was there.
-- COST. read_watched_wines asks for up to 200 wines, each with up to a hundred new entries. can_see alone holds the rules. What it says about one entry is so for every
-- other of that kind by the same writer, team or club and for the same audience, but for those that a moderator hid. So each is asked whether it is hidden, and can_see
-- once for all of them, in all the wines. A kind that joins later has to be like that too. Which of two reviews stands is asked only for who wrote two.
-- LOCKS: none. NO NEW REFUSAL.
do $$begin
 if to_regprocedure('member_internal.written_as(text,uuid)') is null then
  raise exception using errcode='55000',message='STORY_TASTINGS_REQUIRES_0243';end if;
end $$;
drop function member_internal.watch_view(uuid,uuid,timestamptz,timestamptz);
drop function member_internal.story_written(uuid,uuid,uuid,text,timestamptz,text[],integer);
drop function member_internal.story_entries(uuid,uuid,timestamptz);

-- The entries of these wines that this reader may see, at most p_most of each. Null reads as a visitor. No row for a hidden page.
-- p_for 'page': in the order of the story, after p_mark. 'new': the same, without one's own. 'watch': by arrival, the latest first. There one's own counts
-- for nothing but how far the story was read, so it is told only when it is the latest of all. p_since: for each wine, only what arrived after it.
create function member_internal.story_entries(p_actor uuid,p_wines uuid[],p_since timestamptz[],p_edition_id uuid,p_for text,p_mark text[],p_most integer)
returns table(wine_id uuid,said timestamptz,arrived timestamptz,kind text,id uuid,own text)
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;page record;ids uuid[];editions uuid[];since timestamptz;r record;who text;sees boolean;told boolean;n integer;b integer;
 -- What was answered, in 256 parts: one list gets slow with thousands of writers.
 known text[]:=array_fill(''::text,array[256]);
begin
 select m.* into mine from public.member_profiles m where m.actor_id=p_actor and m.closed_at is null;
 for i in 1..cardinality(p_wines) loop
  select w.* into page from member_internal.wine_now(p_wines[i],p_edition_id) w;
  continue when not found;
  wine_id:=p_wines[i];since:=p_since[i];told:=false;n:=0;ids:=member_internal.wine_ids(page.wine_id);
  editions:=case when page.edition_id is not null then member_internal.wine_edition_ids(page.edition_id) end;
  for r in select c.* from (
    select min(p.added_at) said,min(p.added_at) arrived,'wine_statement' kind,page.wine_id id,null::uuid writer,null::uuid page_id,null::uuid team_id,'everyone' audience,null::text own
     from public.wine_pages p where p.wine_id=any(ids) and editions is null having count(*)>0
    union all
    select t.at,t.at,'wine_statement',e.edition_id,null,null,null,'everyone',null
     from public.wine_page_editions e join (select x.year,min(x.added_at) at from public.wine_page_editions x where x.wine_id=any(ids) group by x.year) t on t.year is not distinct from e.year
     where e.wine_id=page.wine_id and not e.from_entry and (editions is null or e.edition_id=page.edition_id)
    union all
    select v.written_at,v.written_at,'wine_review',v.review_id,v.member_id,null,null,v.audience,case when v.member_id=mine.member_id then v.audience end
     from public.wine_reviews v where v.wine_id=any(ids) and v.deleted_at is null and v.written_at>since and (editions is null or v.edition_id=any(editions))
    union all
    select p.posted_at,i.arrived,'post',p.post_id,p.author_member_id,p.page_id,p.team_id,p.audience,case when p.author_member_id=mine.member_id and member_internal.post_part(mine.member_id,p)='writer' then p.audience end
     from (select x.post_id,min(x.named_at) arrived from public.post_items x where x.wine_id=any(ids) and x.named_at>since group by x.post_id having editions is null or bool_or(x.edition_id=any(editions))) i
      join public.posts p on p.post_id=i.post_id
     where p.deleted_at is null and not exists(select 1 from public.post_items y where y.post_id=i.post_id and y.wine_id=any(ids) and y.named_at<=since)
    union all
    -- team_id: the club. The clubs are looked at only to pass over the many that this reader can't open.
    select t.starts_at,i.arrived,'club_event',t.event_id,null,null,t.club_id,t.audience,null
     from (select x.event_id,min(x.shown_at) arrived from public.event_wines x where x.wine_id=any(ids) and x.shown_at>since group by x.event_id having editions is null or bool_or(x.edition_id=any(editions))) i
      join public.club_events t on t.event_id=i.event_id join public.clubs k on k.club_id=t.club_id
     where t.cancelled_at is null and not exists(select 1 from public.event_wines y where y.event_id=i.event_id and y.wine_id=any(ids) and y.shown_at<=since)
      and ((t.audience='everyone' and k.access<>'private' and k.closed_at is null) or exists(select 1 from public.club_members m where m.club_id=k.club_id and m.actor_id=mine.actor_id))
    union all
    -- One lookup per id, because the index of 0218 can't answer for an array. It arrived when a version first named the wine.
    select l.published_at,f.arrived,'lesson',l.lesson_id,null,l.page_id,l.team_id,'everyone',null
     from (select x.lesson_id,min(x.published_at) arrived from unnest(ids) o(id) join public.lesson_versions x on x.content->'wines' @> jsonb_build_array(jsonb_build_object('wineId',o.id)) group by x.lesson_id) f
      join public.lessons l on l.lesson_id=f.lesson_id where l.removed_at is null) c
   left join public.member_profiles a on a.member_id=c.writer
   where c.arrived>since and (c.audience in ('everyone','club') or (c.audience='members' and mine.member_id is not null) or c.writer=mine.member_id
     or (c.audience='followers' and exists(select 1 from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=c.writer and f.state='yes')))
    and (c.page_id is not null or not exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.muted_actor_id=a.actor_id))
    and (p_for<>'new' or c.own is null)
    and (p_mark is null or (member_internal.moment(c.said) collate "C",member_internal.moment(c.arrived) collate "C",c.kind collate "C",c.id::text collate "C")<(p_mark[1],p_mark[2],p_mark[3],p_mark[4]))
   order by case when p_for='watch' then c.arrived else c.said end desc,c.arrived desc,c.kind collate "C" desc,c.id desc
  loop
   exit when n>=p_most;
   continue when p_for='watch' and r.own is not null and told;
   who:=concat_ws(' ',r.kind,r.audience,case when r.own is not null then 'own' end,coalesce(r.team_id,r.writer))||';';b:=1+(hashtextextended(who,0)&255)::integer;
   continue when strpos(known[b],'no '||who)>0;
   -- First, so that a no is never about this entry alone.
   continue when member_internal.is_hidden(r.kind,r.id);
   if strpos(known[b],'yes '||who)=0 then
    sees:=r.kind='wine_statement' or member_internal.can_see(p_actor,r.kind,r.id);
    known[b]:=known[b]||case when sees then 'yes ' else 'no ' end||who;
    continue when not sees;
   end if;
   -- Once pages were merged, somebody can have two reviews of one vintage, and only one of them stands. A lesson is here only while its newest version names the wine.
   continue when r.kind='wine_review' and cardinality(ids)>1 and exists(select 1 from public.wine_reviews o where o.member_id=r.writer and o.wine_id=any(ids) and o.review_id<>r.id and o.deleted_at is null)
     and not exists(select 1 from member_internal.reviews_now(page.wine_id,r.writer) w where (w.r).review_id=r.id);
   continue when r.kind='lesson' and not exists(select 1 from member_internal.lesson_newest(r.id) v cross join jsonb_array_elements(v.content->'wines') y(j)
     where (y.j->>'wineId')::uuid=any(ids) and (editions is null or (y.j->>'editionId')::uuid=any(editions)));
   said:=r.said;arrived:=r.arrived;kind:=r.kind;id:=r.id;own:=r.own;told:=true;
   n:=n+case when p_for='watch' and own is not null then 0 else 1 end;
   return next;
  end loop;
 end loop;
end $$;

-- These vintages as they are on the page that stands, from old to new, each once. Those of other wines are left out.
create function member_internal.story_vintages(p_wine_id uuid,p_editions uuid[]) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('editionId',e.edition_id,'vintage',member_internal.wine_vintage(e)) order by e.year nulls last),'[]') from public.wine_page_editions e
  where e.wine_id=p_wine_id and exists(select 1 from public.wine_page_editions b where b.edition_id=any(p_editions) and b.wine_id=any(member_internal.wine_ids(p_wine_id)) and b.year is not distinct from e.year) $$;

-- What one of them shows, and the vintages of this wine that it names. The caller has asked story_entries, and p_wine_id is the page that stands.
create or replace function member_internal.story_shows(p_actor uuid,p_wine_id uuid,p_kind text,p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('vintages',member_internal.story_vintages(p_wine_id,array[v.edition_id]),'source',member_internal.person(v.member_id),'halfStars',v.half_stars,
   'text',left(v.text,400),'cut',coalesce(char_length(v.text)>400,false),'editedAt',member_internal.moment(v.changed_at),'byProducer',member_internal.works_for(v.member_id,p_wine_id))
  from public.wine_reviews v where p_kind='wine_review' and v.review_id=p_id
 union all
 select jsonb_build_object('vintages',member_internal.story_vintages(p_wine_id,array(select i.edition_id from public.post_items i where i.post_id=p_id)),
   'source',case when p.page_id is null then member_internal.person(p.author_member_id) else '{"state":"page"}'::jsonb||member_internal.written_as('post',p_id) end,
   'text',left(p.text,400),'cut',coalesce(char_length(p.text)>400,false),'photo',member_internal.item_photos(p_actor,'post',p_id)->0)
  from public.posts p where p_kind='post' and p.post_id=p_id
 union all
 -- A pour that is still covered isn't told, also beside one that is shown.
 select jsonb_build_object('vintages',member_internal.story_vintages(p_wine_id,array(select i.edition_id from public.event_wines i where i.event_id=p_id and i.shown_at is not null)),
   'source',jsonb_build_object('state','club','clubId',c.club_id,'name',c.name),'title',t.title,'time',member_internal.event_time(t))
  from public.club_events t join public.clubs c on c.club_id=t.club_id where p_kind='club_event' and t.event_id=p_id
 union all
 select jsonb_build_object('vintages',member_internal.story_vintages(p_wine_id,array(select (w->>'editionId')::uuid from jsonb_array_elements(v.content->'wines') w)),
   'source',coalesce('{"state":"page"}'::jsonb||member_internal.written_as('lesson',p_id),'{"state":"terroir"}'),'title',v.content->'title','summary',v.content->'summary')
  from member_internal.lesson_newest(p_id) v where p_kind='lesson'
 union all
 select jsonb_build_object('vintages',member_internal.story_vintages(p_wine_id,array[p_id]),'source',jsonb_build_object('state','outside','source',o.x->'name','link',o.x->'url','confidence',o.x->'confidence'),
   'text',case when p_id=p_wine_id then 'This wine was added to Terroir.' else (select case when e.year is null then 'The non-vintage wine' else 'The '||e.year||' vintage' end from public.wine_page_editions e where e.edition_id=p_id)||' was added to Terroir.' end,
   'cut',false,'rating',null)
  from public.wine_pages p cross join lateral (select case when p_id=p_wine_id then member_internal.page_origin(p) else member_internal.member_origin() end x) o where p_kind='wine_statement' and p.wine_id=p_wine_id $$;

-- Watches as the port shows them. The caller has joined two watches of pages that are one now. Nothing older than the mark changes how far to read, or the count.
create function member_internal.watch_view(p_actor uuid,p_wines uuid[],p_since timestamptz[],p_seen_until timestamptz[]) returns table(wine_id uuid,watch jsonb)
language sql stable security definer set search_path='' as $$
 select w.wine_id,jsonb_build_object('since',member_internal.moment(w.since),'seenUntil',member_internal.moment(w.seen),'readTo',member_internal.moment(greatest(w.seen,e.latest)),'newCount',coalesce(e.new,0))
 from unnest(p_wines,p_since,p_seen_until) w(wine_id,since,seen)
  left join (select s.wine_id,max(s.arrived) latest,count(*) filter(where s.own is null) new from member_internal.story_entries(p_actor,p_wines,p_seen_until,null,'watch',null,100) s group by 1) e on e.wine_id=w.wine_id $$;

-- 0234's, from the one walk. What an entry shows is read only once the page is cut.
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
 with found as (select e.kind,e.id,e.own,member_internal.moment(e.said) said,member_internal.moment(e.arrived) arrived,
   -- Nothing is new to somebody who doesn't watch the wine.
   coalesce(e.own is null and e.arrived>held.seen_until,false) is_new,row_number() over(order by e.said desc,e.arrived desc,e.kind collate "C" desc,e.id desc) n
   from member_internal.story_entries(p_reader.actor_id,array[now_at.wine_id],array[case when p_only='new' then coalesce(held.seen_until,'infinity') else '-infinity' end],
    now_at.edition_id,coalesce(p_only,'page'),mark,most+1) e)
 select jsonb_build_object('wineId',now_at.wine_id,'editionId',now_at.edition_id,
  'watch',(select w.watch from member_internal.watch_view(p_reader.actor_id,array[now_at.wine_id],array[held.since],array[held.seen_until]) w where held.since is not null),
  'rows',coalesce(jsonb_agg(member_internal.story_shows(p_reader.actor_id,now_at.wine_id,f.kind,f.id)
    ||jsonb_build_object('kind',f.kind,'id',f.id,'date',f.said,'arrivedAt',f.arrived,'isNew',f.is_new,'own',f.own) order by f.n) filter(where f.n<=most),'[]'),
  'next',case when count(*)>most then max(concat_ws(' ',f.said,f.arrived,f.kind,f.id)) filter(where f.n=most) end) into answer from found f;
 return member_internal.safety_answer('story',answer);
end $$;

-- 0218's, with one walk over all of them. A hidden page keeps its place in the list, without its name and with nothing new.
create or replace function public.read_watched_wines() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();held record;answer jsonb;
begin
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 select coalesce(array_agg(h.wine_id),'{}') wines,coalesce(array_agg(h.since),'{}') since,coalesce(array_agg(h.seen_until),'{}') seen_until into held
 from (select coalesce(p.merged_into,p.wine_id) wine_id,min(w.since) since,min(w.seen_until) seen_until
   from public.wine_watches w join public.wine_pages p on p.wine_id=w.wine_id where w.member_id=mine.member_id group by 1) h;
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('wineId',h.wine_id,
   'wine',(select jsonb_build_object('producer',p.producer,'name',p.name) from member_internal.wine_now(h.wine_id,null) n join public.wine_pages p on p.wine_id=n.wine_id),
   'watch',h.watch) order by h.watch->>'since' collate "C" desc,h.wine_id),'[]')) into answer
 from member_internal.watch_view(mine.actor_id,held.wines,held.since,held.seen_until) h;
 return member_internal.safety_answer('watched',answer);
end $$;

revoke all on function member_internal.story_vintages(uuid,uuid[]),member_internal.story_entries(uuid,uuid[],timestamptz[],uuid,text,text[],integer),member_internal.watch_view(uuid,uuid[],timestamptz[],timestamptz[]) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
