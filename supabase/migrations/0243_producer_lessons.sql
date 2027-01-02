-- 0243: lessons by a producer's page. The contract is src/domains/pilot/learn/port.ts. Additive: two columns on lessons, three acts in producer_history.
-- Requires 0242. Replaces lesson_words, lesson_head, write_lesson, lessons_view and read_my_lessons of 0217, read_case of 0232, can_see of 0236 and
-- is_party of 0239.
--
-- WHO WRITES. Anybody on the team that runs the page now, for that page. Who wrote version 1 may change it and remove it while they are on that team, and so
-- may every manager of it. A later team never may. Whoever may not gets LEARN_NOT_AUTHOR for every id, real or not, and waits for nothing.
-- WHO READS. Everyone, as with Terroir's. Not while a moderator hides the page, its own team neither, and never again once the team's claim was false.
-- WHO WROTE IT. No answer says so but the team's history. Readers see the page's name. Lessons are shared, so a case names no writer either.
-- SWITCHES. To publish or revise for a page both `lesson` and `producer_page` have to be on. Removing asks neither.
-- A SUSPENDED PERSON removes what they wrote for a page themselves, and nothing that a colleague or Terroir wrote.
-- LOCKS: one's own profile, the moderator's grant or safety_item:producer_page:<page>, the lesson, the switch of pages, the person, the switch of lessons. A report and a
-- decision take the lesson and never a page after it. Who may is asked before the first wait, and again once the page and the lesson are held.
-- NOT YET: such a lesson isn't in a wine's story. story_entries of 0218 takes Terroir's alone.
do $$begin
 if to_regprocedure('public.read_person_comments(uuid,text)') is null then
  raise exception using errcode='55000',message='PRODUCER_LESSONS_REQUIRES_0242';end if;
end $$;

-- The page, and the team that published it: the accepted claim at that moment. Nothing changes them.
alter table public.lessons add column page_id uuid references public.producer_pages(page_id) on delete restrict,add column team_id uuid references public.producer_claims(claim_id) on delete restrict,
 drop constraint lessons_author_check,add constraint lessons_author_check check(author=case when page_id is null then 'terroir' else 'producer' end and (page_id is null)=(team_id is null));
create index lessons_page_idx on public.lessons(page_id,published_at desc,lesson_id) where page_id is not null;
create index lessons_team_idx on public.lessons(team_id) where team_id is not null;
-- item_id: the post or the lesson.
alter table public.producer_history drop constraint producer_history_act_check,
 add constraint producer_history_act_check check(act in ('team_started','page_saved','invited','invite_withdrawn','joined','role_changed','removed','left','post_written','post_deleted','lesson_written','lesson_changed','lesson_deleted')
  and (item_id is not null)=(act in ('post_written','post_deleted','lesson_written','lesson_changed','lesson_deleted')));

-- What a person is to a lesson now: a `moderator` to Terroir's, and to a page's its `writer`, a `manager`, or null. Of one that isn't written yet, their role.
create function member_internal.lesson_part(mine public.member_profiles,l public.lessons) returns text language sql stable security definer set search_path='' as $$
 select case when l.page_id is null then case when member_internal.writes_for_terroir(mine.actor_id) then 'moderator' end
  when l.team_id=member_internal.page_team(l.page_id) then (select case when x.place is null or l.lesson_id is null then x.place
    when exists(select 1 from public.lesson_versions v where v.lesson_id=l.lesson_id and v.version=1 and v.published_by=mine.member_id) then 'writer' when x.place='manager' then 'manager' end
   from (select member_internal.page_role(mine.member_id,l.page_id) place) x) end $$;
-- For every reader. Whoever may see the lesson of a hidden page is on its team, so they get the name.
create function member_internal.lesson_author(l public.lessons) returns jsonb language sql stable security definer set search_path='' as $$
 select case when l.page_id is null then '{"kind":"terroir"}'::jsonb else (select jsonb_build_object('kind','producer','pageId',g.page_id,'name',g.name) from public.producer_pages g where g.page_id=l.page_id) end $$;
-- The page that readers see on an item in place of a person.
create function member_internal.written_as(p_kind text,p_item uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('pageId',g.page_id,'name',g.name) from public.producer_pages g where g.page_id=case p_kind
  when 'post' then (select t.page_id from public.posts t where t.post_id=p_item) when 'lesson' then (select l.page_id from public.lessons l where l.lesson_id=p_item) end $$;

-- 0217's, with the page's name in place of Terroir's.
create or replace function member_internal.lesson_words(v public.lesson_versions) returns text
language sql stable security definer set search_path='' as $$
 select case when v.content is null then '' else concat_ws(E'\n',coalesce((select g.name from public.lessons l join public.producer_pages g on g.page_id=l.page_id where l.lesson_id=v.lesson_id),'Terroir'),v.content->>'title',v.content->>'summary',
  (select string_agg((s->>'heading')||E'\n'||(s->>'text'),E'\n' order by i) from jsonb_array_elements(v.content->'sections') with ordinality x(s,i)),
  (select string_agg('Source: '||concat_ws(', ',s->>'title',s->>'by',s->>'url'),E'\n' order by i) from jsonb_array_elements(v.content->'sources') with ordinality x(s,i)),
  (select string_agg('Wine: '||concat_ws(', ',w->>'producer',w->>'name',replace(w->>'vintage','non_vintage','non-vintage')),E'\n' order by i)
   from jsonb_array_elements(member_internal.lesson_wine_names(v.content->'wines')) with ordinality x(w,i)),
  (select string_agg('Change: '||(c->>'note'),E'\n' order by i) from jsonb_array_elements(member_internal.lesson_changes(v.lesson_id)) with ordinality x(c,i))) end $$;
-- 0217's.
create or replace function member_internal.lesson_head(l public.lessons,v public.lesson_versions) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('lessonId',l.lesson_id,'author',member_internal.lesson_author(l),'version',v.version,
  'publishedAt',member_internal.moment(l.published_at),'changedAt',member_internal.moment(v.published_at)) $$;
-- 0236's.
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 -- Everyone. While a moderator hides it, the team that runs it alone, without those who are suspended.
 if p_kind='producer_page' then return exists(select 1 from public.producer_pages g where g.page_id=p_item)
  and (not member_internal.is_hidden('producer_page',p_item) or exists(select 1 from public.member_profiles p where p.actor_id=p_viewer and p.closed_at is null and member_internal.page_role(p.member_id,p_item) is not null and not member_internal.is_suspended(p_viewer)));end if;
 if p_kind='club' then return coalesce((select member_internal.club_opens(p_viewer,c) from public.clubs c where c.club_id=p_item),false);end if;
 if p_kind='club_event' then return coalesce((select (member_internal.event_standing(e,p_viewer)).opens from public.club_events e where e.event_id=p_item),false);end if;
 if p_kind='event_note' then return not member_internal.is_hidden('event_note',p_item) and coalesce((select member_internal.note_opens(p_viewer,n,false) from public.event_notes n where n.note_id=p_item),false);end if;
 -- For everybody the same: while the page is hidden, its own team doesn't read its lessons either.
 if p_kind='lesson' and exists(select 1 from public.lessons l where l.lesson_id=p_item and l.page_id is not null and not member_internal.page_shows(null,l.page_id,l.team_id)) then return false;end if;
 return member_internal.can_see_but_pages(p_viewer,p_kind,p_item);
end $$;
-- 0239's. Of a page's lesson, everybody who is or was with the page.
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare club uuid;
begin
 if p_kind='producer_page' then return member_internal.page_party(p_actor,p_item)
  or exists(select 1 from public.producer_pages g join public.member_profiles a on a.member_id=g.added_by where g.page_id=p_item and a.actor_id=p_actor)
  or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 -- Whoever is in the club or was in it in the last 30 days.
 if p_kind in ('club','club_event','event_note') then
  club:=case p_kind when 'club' then p_item else (select e.club_id from public.club_events e where e.event_id=case p_kind when 'club_event' then p_item else (select n.event_id from public.event_notes n where n.note_id=p_item) end) end;
  return exists(select 1 from public.club_members m where m.club_id=club and m.actor_id=p_actor and m.place in ('member','organiser'))
   or exists(select 1 from public.club_endings e where e.club_id=club and e.actor_id=p_actor and e.place in ('member','organiser') and not e.came_back and e.ended_at>now()-interval '30 days')
   or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
   or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 if p_kind='wine_page' and exists(select 1 from public.wine_page_checks c join public.member_profiles a on a.member_id=c.checked_by where c.wine_id=p_item and a.actor_id=p_actor) then return true;end if;
 if p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and member_internal.page_party(p_actor,t.page_id)) then return true;end if;
 if p_kind='lesson' and exists(select 1 from public.lessons l where l.lesson_id=p_item and member_internal.page_party(p_actor,l.page_id)) then return true;end if;
 return member_internal.is_party_but_pages(p_actor,p_kind,p_item);
end $$;
-- 0217's, also for a page. Whoever may not write waits for nothing, and gets one answer for every id.
create or replace function public.write_lesson(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare what text:=p_command->>'kind';answer text:='lesson_'||what;mine public.member_profiles%rowtype;prior jsonb;lesson uuid;it public.lessons%rowtype;part text;
 now_is public.lesson_versions%rowtype;body jsonb:=p_command->'content';missing jsonb;sent jsonb;unseen jsonb;kept jsonb;did boolean:=true;result jsonb;
begin
 if p_operation_key is null or answer not in ('lesson_publish','lesson_revise','lesson_remove') or not coalesce(case what
   when 'publish' then member_internal.keys_are(p_command,array['kind','author','content']) and member_internal.lesson_content_ok(body)
    and (p_command->'author'='{"kind":"terroir"}' or (member_internal.keys_are(p_command->'author',array['kind','pageId'])
     and p_command->'author'->'kind'='"producer"' and member_internal.uuid_ok(p_command->'author'->'pageId')))
   when 'revise' then member_internal.keys_are(p_command,array['kind','lessonId','expectedVersion','note','content']) and member_internal.uuid_ok(p_command->'lessonId')
    and member_internal.version_ok(p_command->'expectedVersion') and member_internal.lesson_text_ok(p_command->'note',300,true) and member_internal.lesson_content_ok(body)
   when 'remove' then member_internal.keys_are(p_command,array['kind','lessonId']) and member_internal.uuid_ok(p_command->'lessonId') end,false) then
  raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('LEARN',mine.actor_id,answer,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 lesson:=(p_command->>'lessonId')::uuid;
 -- Once before the locks and once with them.
 for look in 1..2 loop
  if what='publish' then
   it.page_id:=(p_command#>>'{author,pageId}')::uuid;it.team_id:=member_internal.page_team(it.page_id);
  else select * into it from public.lessons l where l.lesson_id=lesson;end if;
  part:=case when what='publish' or it.lesson_id is not null then member_internal.lesson_part(mine,it) end;
  if part is null then raise exception using errcode='42501',message='LEARN_NOT_AUTHOR';end if;
  exit when look=2;
  if it.page_id is null then perform 1 from public.moderator_grants g where g.actor_id=mine.actor_id and g.revoked_at is null for share;
  else perform member_internal.lock_item('producer_page',it.page_id);end if;
  if what<>'publish' then perform member_internal.lock_item('lesson',lesson);end if;
 end loop;
 if what<>'publish' then select * into now_is from member_internal.lesson_newest(lesson);end if;
 if what='remove' then
  -- Held as a decision about the person holds it, so that a suspension which came meanwhile counts.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_person:'||mine.actor_id,202));
  if part<>'writer' and member_internal.is_suspended(mine.actor_id) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
  did:=it.removed_at is null;
  if did then
   update public.lessons l set removed_at=clock_timestamp(),removed_by=mine.member_id where l.lesson_id=lesson;
   update public.lesson_versions v set content=null,note=null where v.lesson_id=lesson;
  end if;
 else
  if it.page_id is not null then
   begin perform member_internal.assert_page_act(mine.member_id,it.page_id,'teach');
   exception when insufficient_privilege then raise exception using errcode='42501',message=case sqlerrm when 'SAFETY_NOT_OPEN' then sqlerrm else 'LEARN_NOT_AUTHOR' end;end;
  end if;
  perform member_internal.assert_can_act(mine.actor_id,'write_lesson','lesson');
  if what='revise' then
   if not member_internal.can_see(mine.actor_id,'lesson',lesson) then raise exception using errcode='42501',message='LEARN_NOT_FOUND';end if;
   if now_is.version<>(p_command->>'expectedVersion')::integer then raise exception using errcode='PT409',message='LEARN_LESSON_CHANGED';end if;
  end if;
  if jsonb_array_length(body->'sources')=0 then raise exception using errcode='PT422',message='LEARN_SOURCE_NEEDED';end if;
  -- One statement, so that a wine hidden meanwhile is refused or kept, and never dropped between two looks.
  select member_internal.lesson_wines_unseen(body->'wines'),member_internal.lesson_wines_now(body->'wines'),
   member_internal.lesson_wines_unseen(now_is.content->'wines'),member_internal.lesson_wines_now(now_is.content->'wines') into missing,sent,unseen,kept;
  if missing<>'[]' then raise exception using errcode='PT422',message='LEARN_WINE_NOT_FOUND';end if;
  body:=jsonb_set(body,'{wines}',sent);
  if what='publish' then
   insert into public.lessons(author,page_id,team_id) values(case when it.page_id is null then 'terroir' else 'producer' end,it.page_id,it.team_id) returning lesson_id into lesson;
   insert into public.lesson_versions(lesson_id,version,content,published_at,published_by)
    select l.lesson_id,1,body,l.published_at,mine.member_id from public.lessons l where l.lesson_id=lesson returning * into now_is;
  else
   -- The author was never shown a wine that is hidden now, so it stays, after those that were sent.
   body:=jsonb_set(body,'{wines}',jsonb_path_query_array(sent||unseen,'$[0 to 11]'));
   did:=body<>jsonb_set(now_is.content,'{wines}',kept||unseen);
   if did then insert into public.lesson_versions(lesson_id,version,content,note,published_by)
    values(lesson,now_is.version+1,body,p_command->>'note',mine.member_id) returning * into now_is;end if;
  end if;
 end if;
 if did and it.page_id is not null then
  perform member_internal.note_page_act(it.team_id,case what when 'publish' then 'lesson_written' when 'revise' then 'lesson_changed' else 'lesson_deleted' end,mine.member_id,lesson);end if;
 result:=jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',what,'lessonId',lesson,'outcome',case when did then 'done' else 'unchanged' end);
 if what<>'remove' then result:=result||jsonb_build_object('published',member_internal.version_at(now_is.version,now_is.published_at));end if;
 return member_internal.remember(mine.actor_id,answer,p_operation_key,p_command,result);
end $$;
-- 0217's, and the lessons of one wine without a walk through all of them.
create or replace function member_internal.lessons_view(p_reader public.member_profiles,p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=50;mark record;wine uuid;vintage uuid;ids uuid[];answer jsonb;
begin
 -- First, because taking keys from a number, a string or a boolean is an error of its own.
 if jsonb_typeof(p_query) is distinct from 'object' then raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 if p_query->'view'='"lesson"' and member_internal.keys_are(p_query,array['view','id']) and member_internal.uuid_ok(p_query->'id') then
  select member_internal.lesson_head(l,v)||(v.content-'wines')||jsonb_build_object('wines',member_internal.lesson_wine_names(v.content->'wines'),'changes',member_internal.lesson_changes(l.lesson_id),
    'mine',case when p_reader.member_id is not null then jsonb_build_object('finished',member_internal.version_at(g.version,g.finished_at),'canChange',member_internal.lesson_part(p_reader,l) is not null) end)
   into answer from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v
    left join public.lesson_progress g on g.lesson_id=l.lesson_id and g.member_id=p_reader.member_id
   where l.lesson_id=(p_query->>'id')::uuid and member_internal.can_see(null,'lesson',l.lesson_id);
  if answer is null then raise exception using errcode='42501',message='LEARN_NOT_FOUND';end if;
  return member_internal.safety_answer('lesson',answer);
 end if;
 if not coalesce(p_query->'view'='"lessons"' and p_query-array['view','wineId','editionId','after']='{}' and (not p_query ? 'after' or jsonb_typeof(p_query->'after')='string')
  and (not p_query ? 'wineId' or member_internal.uuid_ok(p_query->'wineId')) and (not p_query ? 'editionId' or (p_query ? 'wineId' and member_internal.uuid_ok(p_query->'editionId'))),false) then
  raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 mark:=member_internal.page_after('LEARN',p_query->>'after');
 -- Every id that a lesson can name this wine by. None when the page or the vintage is hidden or not there.
 if p_query ? 'wineId' then
  select n.wine_id,n.edition_id into wine,vintage from member_internal.wine_now((p_query->>'wineId')::uuid,(p_query->>'editionId')::uuid) n;
  ids:=member_internal.wine_ids(wine);
 end if;
 with found as (select l,v,l.published_at,l.lesson_id from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v
   where l.removed_at is null and l.published_at<=mark.at and (l.published_at<mark.at or l.lesson_id>mark.id)
    -- Only lessons that ever named it are looked at, by the index of 0218.
    and (ids is null or l.lesson_id in (select x.lesson_id from unnest(ids) i join public.lesson_versions x on x.content->'wines' @> jsonb_build_array(jsonb_build_object('wineId',i))))
    and member_internal.can_see(null,'lesson',l.lesson_id)
    and (ids is null or exists(select 1 from jsonb_array_elements(v.content->'wines') w cross join lateral member_internal.wine_now((w->>'wineId')::uuid,(w->>'editionId')::uuid) n
     where (w->>'wineId')::uuid=any(ids) and (vintage is null or n.edition_id is null or n.edition_id=vintage)))
   order by l.published_at desc,l.lesson_id limit most+1),
  page as (select * from found f order by f.published_at desc,f.lesson_id limit most)
 select jsonb_build_object('rows',(select coalesce(jsonb_agg(member_internal.lesson_head(p.l,p.v)||jsonb_build_object('title',(p.v).content->'title','summary',(p.v).content->'summary',
    'finished',member_internal.version_at(g.version,g.finished_at)) order by p.published_at desc,p.lesson_id),'[]')
    from page p left join public.lesson_progress g on g.lesson_id=p.lesson_id and g.member_id=p_reader.member_id),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(p.published_at,p.lesson_id) from page p order by p.published_at,p.lesson_id desc limit 1) end) into answer;
 return member_internal.safety_answer('lessons',answer);
end $$;
-- 0217's. Who writes for a page finds its lessons here while the page is hidden too, and can still remove them. The title is missing when a moderator hid the lesson itself.
create or replace function public.read_my_lessons(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare most constant integer:=50;mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;writes boolean;pages uuid[];answer jsonb;
begin
 if jsonb_typeof(p_query) is distinct from 'object' then raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 if not coalesce(p_query->'view' in ('"finished"','"authoring"') and p_query-array['view','after']='{}' and (not p_query ? 'after' or jsonb_typeof(p_query->'after')='string'),false) then
  raise exception using errcode='22023',message='LEARN_REQUEST_INVALID';end if;
 mark:=member_internal.page_after('LEARN',p_query->>'after');
 if p_query->>'view'='finished' then
  with found as (select g.* from public.lesson_progress g where g.member_id=mine.member_id and g.finished_at<=mark.at and (g.finished_at<mark.at or g.lesson_id>mark.id)
    order by g.finished_at desc,g.lesson_id limit most+1),
   page as (select * from found f order by f.finished_at desc,f.lesson_id limit most)
  select jsonb_build_object('rows',(select coalesce(jsonb_agg(jsonb_build_object('lessonId',p.lesson_id,'finished',member_internal.version_at(p.version,p.finished_at),
     'lesson',(select jsonb_build_object('author',member_internal.lesson_author(l),'title',v.content->'title','version',v.version)
      from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v where l.lesson_id=p.lesson_id and member_internal.can_see(mine.actor_id,'lesson',l.lesson_id)))
     order by p.finished_at desc,p.lesson_id),'[]') from page p),
   'next',case when (select count(*) from found)>most then (select member_internal.page_mark(p.finished_at,p.lesson_id) from page p order by p.finished_at,p.lesson_id desc limit 1) end) into answer;
  return member_internal.safety_answer('finished',answer);
 end if;
 writes:=member_internal.writes_for_terroir(mine.actor_id);
 pages:=array(select c.page_id from public.producer_places s join public.producer_claims c on c.claim_id=s.team_id and c.state='accepted' where s.member_id=mine.member_id and s.until is null);
 with found as (select l,v,l.published_at,l.lesson_id from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v
   where ((writes and l.page_id is null) or l.page_id=any(pages)) and l.removed_at is null and l.published_at<=mark.at and (l.published_at<mark.at or l.lesson_id>mark.id) and member_internal.lesson_part(mine,l) is not null order by l.published_at desc,l.lesson_id limit most+1),
  page as (select * from found f order by f.published_at desc,f.lesson_id limit most)
 select jsonb_build_object('authors',case when writes then '[{"kind":"terroir"}]'::jsonb else '[]' end||(select coalesce(jsonb_agg(jsonb_build_object('kind','producer','pageId',g.page_id,'name',g.name) order by g.name_key collate "C",g.page_id),'[]')
   from public.producer_pages g where g.page_id=any(pages) and not member_internal.is_hidden('producer_page',g.page_id)),
  'rows',(select coalesce(jsonb_agg(member_internal.lesson_head(p.l,p.v)||jsonb_build_object('title',case when not member_internal.is_hidden('lesson',p.lesson_id) then (p.v).content->'title' end)
    order by p.published_at desc,p.lesson_id),'[]') from page p),
  'next',case when (select count(*) from found)>most then (select member_internal.page_mark(p.published_at,p.lesson_id) from page p order by p.published_at,p.lesson_id desc limit 1) end) into answer;
 return member_internal.safety_answer('authoring',answer);
end $$;
-- 0232's. The name also stands in the words of a lesson, but anybody can call a page Terroir.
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
 body:=member_internal.case_row(p_kind,p_item)||jsonb_build_object('writtenAs',member_internal.written_as(p_kind,p_item),
  'seen',jsonb_build_object('reports',c.reports,'decisions',c.decisions,'suspensions',c.suspensions),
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

revoke all on function member_internal.lesson_part(public.member_profiles,public.lessons),member_internal.lesson_author(public.lessons),member_internal.written_as(text,uuid)
 from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
