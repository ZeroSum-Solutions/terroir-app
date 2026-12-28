-- 0220: a wine's story, and the wines a person watches. The contract is src/domains/pilot/story/port.ts. Additive: one table, one index
-- on lesson_versions, one trigger on member_profiles, five functions.
-- Requires 0217.
--
-- WHAT IS IN A STORY. What the database links to a wine page for everyone to read: the page itself and each of its vintages, dated when
-- they were added, and the lessons by Terroir that name the wine now. Reviews and tastings have no tables yet, and a post names no wine.
-- NEVER IN A STORY, for nobody, their owner included: a link from somebody's own wine (0209), a bottle or its history, a message that
-- names a wine, a collection. No answer says who added a page or a vintage.
-- WHO READS. Everyone, also a visitor, through public_wine_story after the server's age check. wine_now and can_see are asked for each
-- item on every read, and what they refuse is left out before a page is cut or anything is counted.
-- A WATCH belongs to the member id and is told to nobody else. A PROFILE THAT CLOSES, by any path, deletes it. It shares nothing, so
-- it asks for no consent, no allowance and no switch, and a suspension doesn't matter.
-- LOCKS: the account, one's own profile.
--
-- Refusals (SQLSTATE, message): 22023 STORY_REQUEST_INVALID, 23505 STORY_KEY_CONFLICT, 42501 STORY_NOT_FOUND, PT409 STORY_WATCHES_FULL,
-- and SETUP_ACTOR_DISABLED, PEOPLE_NOT_JOINED and PEOPLE_AGE_NEEDED of 0199.
do $$begin
 if to_regprocedure('public.read_lessons(jsonb)') is null then
  raise exception using errcode='55000',message='WINE_WATCHES_REQUIRES_0217';end if;
end $$;

create table public.wine_watches (
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 -- As it was watched. That page may have been merged since: match by wine_ids.
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 since timestamptz not null default clock_timestamp(),
 seen_until timestamptz not null,
 primary key(member_id,wine_id),
 check(seen_until>=since)
);
create index wine_watches_wine_idx on public.wine_watches(wine_id);
-- So that a list of 200 watched wines doesn't go through every lesson 200 times.
create index lesson_versions_wines_idx on public.lesson_versions using gin((content->'wines') jsonb_path_ops);

create function member_internal.end_wine_watches() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 delete from public.wine_watches w where w.member_id=new.member_id;
 return null;
end $$;
create trigger member_profiles_end_wine_watches_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_wine_watches();

-- Every entry of a page that this reader may see. Null reads as a visitor. No row when the page is hidden. `said` is the date that an
-- entry stands under and `arrived` when it reached the story, both as text, because that is how the port orders and compares them.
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

-- One watch as the port shows it. The caller has joined two watches of pages that are one now.
create function member_internal.watch_view(p_actor uuid,p_wine_id uuid,p_since timestamptz,p_seen_until timestamptz) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('since',member_internal.moment(p_since),'seenUntil',member_internal.moment(p_seen_until),
  'readTo',greatest(member_internal.moment(p_seen_until) collate "C",max(e.arrived collate "C")),'newCount',least(count(*) filter(where e.is_new),100))
 from member_internal.story_entries(p_actor,p_wine_id,p_seen_until) e $$;

-- For a member or, without one, for a visitor. Nothing is new to somebody who doesn't watch the wine.
create function member_internal.story_view(p_reader public.member_profiles,p_wine_id uuid,p_edition_id uuid,p_only text,p_after text) returns jsonb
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
 with found as (select e.*,row_number() over(order by e.said collate "C" desc,e.arrived collate "C" desc,e.kind collate "C" desc,e.id collate "C" desc) n
   from member_internal.story_entries(p_reader.actor_id,now_at.wine_id,held.seen_until) e
   where (now_at.edition_id is null or e.vintages @> jsonb_build_array(jsonb_build_object('editionId',now_at.edition_id))) and (p_only is null or e.is_new)
    and (mark is null or (e.said collate "C",e.arrived collate "C",e.kind collate "C",e.id collate "C")<(mark[1],mark[2],mark[3],mark[4])))
 select jsonb_build_object('wineId',now_at.wine_id,'editionId',now_at.edition_id,
  'watch',case when held.since is not null then member_internal.watch_view(p_reader.actor_id,now_at.wine_id,held.since,held.seen_until) end,
  'rows',coalesce(jsonb_agg(f.shows||jsonb_build_object('kind',f.kind,'id',f.id,'date',f.said,'arrivedAt',f.arrived,'isNew',f.is_new,'vintages',f.vintages,'own',null)
    order by f.n) filter(where f.n<=most),'[]'),
  'next',case when count(*)>most then max(concat_ws(' ',f.said,f.arrived,f.kind,f.id)) filter(where f.n=most) end) into answer from found f;
 return member_internal.safety_answer('story',answer);
end $$;

create function public.read_wine_story(p_wine_id uuid,p_edition_id uuid,p_only text,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();
begin
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.story_view(mine,p_wine_id,p_edition_id,p_only,p_after);
end $$;
create function public.public_wine_story(p_wine_id uuid,p_edition_id uuid,p_after text) returns jsonb
language sql stable security definer set search_path='' as $$
 select member_internal.story_view(null,p_wine_id,p_edition_id,null,p_after)||'{"accountId":null}' $$;

-- A hidden page keeps its place in the list, without its name and with nothing new.
create function public.read_watched_wines() returns jsonb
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

-- `unwatch` goes by the row alone, so it answers the same for any id, real, hidden or not.
create function public.set_wine_watch(p_operation_key uuid,p_kind text,p_wine_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare most constant integer:=200;answer text:='story_'||p_kind;req jsonb:=jsonb_build_object('kind',p_kind,'wineId',p_wine_id);
 mine public.member_profiles%rowtype;prior jsonb;page uuid;ids uuid[];started timestamptz;did boolean:=false;
begin
 if p_operation_key is null or p_wine_id is null or coalesce(answer not in ('story_watch','story_unwatch'),true) then raise exception using errcode='22023',message='STORY_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('STORY',mine.actor_id,answer,p_operation_key,req);
 if prior is not null then return prior;end if;
 if p_kind='watch' then
  if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
  select n.wine_id into page from member_internal.wine_now(p_wine_id,null) n;
  if not found then raise exception using errcode='42501',message='STORY_NOT_FOUND';end if;
 end if;
 -- A profile that closes at this moment goes first, or waits and then finds the row to delete.
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 ids:=member_internal.wine_ids(p_wine_id);
 if p_kind='unwatch' then
  delete from public.wine_watches w where w.member_id=mine.member_id and w.wine_id=any(ids);
  did:=found;
 elsif not exists(select 1 from public.wine_watches w where w.member_id=mine.member_id and w.wine_id=any(ids)) then
  if (select count(distinct coalesce(p.merged_into,p.wine_id)) from public.wine_watches w join public.wine_pages p on p.wine_id=w.wine_id where w.member_id=mine.member_id)>=most then
   raise exception using errcode='PT409',message='STORY_WATCHES_FULL';end if;
  started:=clock_timestamp();
  insert into public.wine_watches(member_id,wine_id,since,seen_until) values(mine.member_id,page,started,started);
  did:=true;
 end if;
 return member_internal.remember(mine.actor_id,answer,p_operation_key,req,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',p_kind,'wineId',p_wine_id,
  'outcome',case when did then 'done' else 'unchanged' end));
end $$;

-- Forward only, and never past now. The key isn't kept, or every visit would leave a row.
create function public.mark_story_read(p_operation_key uuid,p_wine_id uuid,p_read_to text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;until timestamptz;
begin
 if p_operation_key is null or p_wine_id is null or not coalesce(p_read_to ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$',false) then raise exception using errcode='22023',message='STORY_REQUEST_INVALID';end if;
 begin
  until:=p_read_to::timestamptz;
 exception when data_exception then raise exception using errcode='22023',message='STORY_REQUEST_INVALID';
 end;
 mine:=member_internal.writer_profile();
 until:=least(until,clock_timestamp());
 update public.wine_watches w set seen_until=until where w.member_id=mine.member_id and w.wine_id=any(member_internal.wine_ids(p_wine_id)) and w.seen_until<until;
 return jsonb_build_object('version',1,'operationKey',p_operation_key,'replayed',false,'kind','mark_read','wineId',p_wine_id,'outcome',case when found then 'done' else 'unchanged' end);
end $$;

alter table public.wine_watches enable row level security;
revoke all on public.wine_watches from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.read_wine_story(uuid,uuid,text,text),public.read_watched_wines(),public.set_wine_watch(uuid,text,uuid),public.mark_story_read(uuid,uuid,text),
 public.public_wine_story(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_wine_story(uuid,uuid,text,text),public.read_watched_wines(),public.set_wine_watch(uuid,text,uuid),public.mark_story_read(uuid,uuid,text) to authenticated;
grant execute on function public.public_wine_story(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
