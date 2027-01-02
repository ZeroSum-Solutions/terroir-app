-- 0239: joining two pages of the same wine, and a moderator's check of a page: suggest_wine_merge, decide_wine_merge, check_wine_page and
-- read_wine_merges, for the Wines lane (src/domains/pilot/wines/port.ts). Additive: three tables, one column, four functions for the app.
-- Requires 0238. Replaces page_origin, wine_row, public_wine_page and xwines_changed of 0223, and is_party of 0236.
--
-- A SUGGESTION is a member's word that one page would go and the other would stay. A pair waits once, whichever way round. A moderator decides who
-- neither made it nor added either page. Who decided what stands in rows that never change. Nothing takes a merge back.
-- A MERGE is merge_wine_pages and nothing else. The page that goes keeps its row, its vintages and its place in every table of every lane, and points
-- at the page that stays. wine_now, wine_ids and wine_edition_ids of 0208 follow that, so no lane's row moves. The page that stays gets every vintage
-- it lacks, with where and when that came: an old vintage id is found by its year, and the story of the wine has no news. Facts and checks stay with
-- their own page.
-- A CHECK says that somebody compared the names and the facts with a label or the producer's words. They become `high`, those that were wrong go, and
-- the catalog doesn't change them any more. The vintages keep the source they had.
--
-- LOCKS: the account, then the page or both pages in order of id (Safety's lock_item, which hiding takes too), then the person's own standing, as in
-- decide_case, and the moderator's grant. Everything is asked once those are held. These are the ids that were named: an id that was merged since is refused, so no other page is ever needed.
--
-- Refusals, besides those of 0199 to 0204: 22023 WINES_REQUEST_INVALID and WINES_SAME_PAGE, 23505 WINES_KEY_CONFLICT, 42501 WINES_NOT_FOUND and
-- WINES_OWN_PAGE, PT409 WINES_MERGE_GONE and WINES_FACTS_CHANGED.
do $$begin
 if (select l.lanname from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid=p.prolang where p.oid=to_regprocedure('member_internal.chats_of(uuid,uuid)')) is distinct from 'plpgsql' then
  raise exception using errcode='55000',message='WINE_MERGES_REQUIRES_0238';end if;
end $$;

insert into public.write_allowances(action,hourly) values('suggest_merge',20);
alter table public.wine_pages add column checked boolean not null default false;

-- ended_at is set when it was decided, or when one of its pages became part of another.
create table public.wine_merges (
 merge_id uuid primary key default gen_random_uuid(),
 goes_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 stays_id uuid not null references public.wine_pages(wine_id) on delete restrict check(stays_id<>goes_id),
 suggested_by uuid not null references public.member_profiles(member_id) on delete restrict,
 suggested_at timestamptz not null default clock_timestamp(),
 ended_at timestamptz
);
create unique index wine_merges_pair_idx on public.wine_merges(least(goes_id,stays_id),greatest(goes_id,stays_id)) where ended_at is null;
create index wine_merges_waiting_idx on public.wine_merges(suggested_at,merge_id) where ended_at is null;
create index wine_merges_goes_idx on public.wine_merges(goes_id);
create index wine_merges_stays_idx on public.wine_merges(stays_id);
create index wine_merges_suggested_by_idx on public.wine_merges(suggested_by);
create table public.wine_merge_decisions (
 merge_id uuid primary key references public.wine_merges(merge_id) on delete restrict,
 accepted boolean not null,
 decided_by uuid not null references public.member_profiles(member_id) on delete restrict,
 decided_at timestamptz not null default clock_timestamp()
);
create index wine_merge_decisions_decided_by_idx on public.wine_merge_decisions(decided_by);
-- dropped: the facts that were wrong, and that the page had.
create table public.wine_page_checks (
 check_id bigint generated always as identity primary key,
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 checked_by uuid not null references public.member_profiles(member_id) on delete restrict,
 checked_at timestamptz not null default clock_timestamp(),
 dropped text[] not null check(dropped<@array['style','country','region','grapes'])
);
create index wine_page_checks_wine_idx on public.wine_page_checks(wine_id);
create index wine_page_checks_checked_by_idx on public.wine_page_checks(checked_by);
create trigger wine_merge_decisions_immutable before update or delete on public.wine_merge_decisions for each row execute function member_internal.append_only();
create trigger wine_page_checks_immutable before update or delete on public.wine_page_checks for each row execute function member_internal.append_only();

-- 0223's, and what a moderator checked is sure.
create or replace function member_internal.page_origin(p public.wine_pages) returns jsonb language sql immutable set search_path='' as $$
 select case when p.xwines_id is null then member_internal.member_origin() else member_internal.xwines_origin() end||case when p.checked then '{"confidence":"high"}' else '{}' end::jsonb $$;
create or replace function member_internal.wine_row(p public.wine_pages) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('from','page','wineId',p.wine_id,'checked',p.checked,'origin',member_internal.page_origin(p),'producer',p.producer,'name',p.name,
  'style',p.style,'country',p.country,'region',p.region,
  'years',(select case when count(e.year)>0 then jsonb_build_object('first',min(e.year),'last',max(e.year)) end from public.wine_page_editions e where e.wine_id=p.wine_id)) $$;

-- The names and the facts of a page as a read gives them. Its digest is `factsVersion`, which a check names.
create function member_internal.wine_said(p public.wine_pages) returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('producer',p.producer,'name',p.name,'origin',member_internal.page_origin(p),'checked',p.checked,'facts',member_internal.wine_facts(p)) $$;
-- 0223's. A vintage came from an entry or from a member, also when it came along from a page that was merged.
create or replace function public.public_wine_page(p_wine_id uuid,p_edition_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare w public.wine_pages%rowtype;page jsonb;
begin
 if p_wine_id is null then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 select p.* into w from member_internal.wine_now(p_wine_id,null) n join public.wine_pages p on p.wine_id=n.wine_id;
 if not found then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 page:=member_internal.wine_said(w);
 return page||jsonb_build_object('wineId',w.wine_id,'factsVersion',member_internal.request_digest(page),
  'editionId',case when p_edition_id is not null then (select n.edition_id from member_internal.wine_now(w.wine_id,p_edition_id) n) end,
  'vintages',(select coalesce(jsonb_agg(jsonb_build_object('editionId',e.edition_id,'vintage',member_internal.wine_vintage(e),'origin',case when e.from_entry then member_internal.xwines_origin() else member_internal.member_origin() end)
    order by e.year nulls last),'[]') from public.wine_page_editions e where e.wine_id=w.wine_id));
end $$;

-- 0223's, and a page that was checked keeps its facts.
create or replace function member_internal.xwines_changed() returns trigger language plpgsql volatile security definer set search_path='' set enable_seqscan='off' as $$
begin
 if tg_op='UPDATE' and (old.name,old.type,old.grapes,old.country,old.region_name,old.winery_name,old.vintages,old.has_non_vintage)
  is not distinct from (new.name,new.type,new.grapes,new.country,new.region_name,new.winery_name,new.vintages,new.has_non_vintage) then return null;end if;
 perform member_internal.index_xwines(new);
 update public.wine_pages w set style=x.style,country=x.country,region=x.region,grapes=x.grapes from member_internal.xwines_entries x
  where x.entry_id=new.wine_id and w.xwines_id=x.entry_id and not w.checked and (w.style,w.country,w.region,w.grapes) is distinct from (x.style,x.country,x.region,x.grapes);
 return null;
end $$;

-- 0236's, and whoever checked a wine page doesn't judge a report about it.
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
 return member_internal.is_party_but_pages(p_actor,p_kind,p_item);
end $$;

-- The one place where two pages become one. The caller holds both, and has asked that both stand and show. A migration that keeps something that must
-- follow the page that stays adds it here.
create function member_internal.merge_wine_pages(p_goes uuid,p_stays uuid) returns void language sql volatile security definer set search_path='' as $$
 insert into public.wine_page_editions(wine_id,year,from_entry,added_at) select p_stays,e.year,e.from_entry,e.added_at from public.wine_page_editions e where e.wine_id=p_goes order by e.year on conflict do nothing;
 update public.wine_pages p set merged_into=p_stays where p.wine_id=p_goes or p.merged_into=p_goes;
 update public.wine_merges m set ended_at=clock_timestamp() where m.ended_at is null and p_goes in (m.goes_id,m.stays_id) $$;

-- Whether this person made the suggestion or added one of its pages, also under an earlier member id.
create function member_internal.merge_party(p_actor uuid,p public.wine_merges) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.member_profiles a where a.actor_id=p_actor
  and (a.member_id=p.suggested_by or exists(select 1 from public.wine_pages w where w.wine_id in (p.goes_id,p.stays_id) and w.added_by=a.member_id))) $$;

-- Two pages in one order, whoever names them first. Then the moderator: nobody is suspended and no grant is taken away while they decide.
create function member_internal.lock_pages(p_ids uuid[]) returns void language plpgsql volatile security definer set search_path='' as $$
declare page uuid;
begin
 for page in select x from unnest(p_ids) x order by x loop perform member_internal.lock_item('wine_page',page);end loop;
end $$;
create function member_internal.assert_moderates(p_actor uuid) returns void language plpgsql volatile security definer set search_path='' as $$
declare refusal text;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_person:'||p_actor,202));
 perform 1 from public.moderator_grants g where g.actor_id=p_actor and g.revoked_at is null for share;
 refusal:=member_internal.moderator_refusal(p_actor);
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
end $$;
-- Whether each of these ids is a page that stands and shows: a missing or hidden one is not found, and one that was merged is gone.
create function member_internal.assert_pages_stand(p_ids uuid[]) returns void language plpgsql stable security definer set search_path='' as $$
declare missing boolean;gone boolean;
begin
 select bool_or(n.wine_id is null),bool_or(n.wine_id<>x.id) into missing,gone from unnest(p_ids) x(id) left join lateral member_internal.wine_now(x.id,null) n on true;
 if missing then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 if gone then raise exception using errcode='PT409',message='WINES_MERGE_GONE';end if;
end $$;

create function public.suggest_wine_merge(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;goes uuid;stays uuid;made uuid;outcome text:='unchanged';
begin
 if p_operation_key is null or not coalesce(member_internal.keys_are(p_command,array['kind','wineId','intoId']) and p_command->'kind'='"suggest_merge"'
  and member_internal.id_ok(p_command->'wineId') and member_internal.id_ok(p_command->'intoId'),false) then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('WINES',mine.actor_id,'suggest_merge',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 goes:=(p_command->>'wineId')::uuid;stays:=(p_command->>'intoId')::uuid;
 if goes=stays then raise exception using errcode='22023',message='WINES_SAME_PAGE';end if;
 -- Asked before the wait as well, as in add_wine_vintage.
 perform member_internal.assert_standing(mine.actor_id);
 perform member_internal.lock_pages(array[goes,stays]);
 perform member_internal.assert_can_act(mine.actor_id,'suggest_merge','wine_page');
 perform member_internal.assert_pages_stand(array[goes,stays]);
 select m.merge_id into made from public.wine_merges m where m.ended_at is null and least(m.goes_id,m.stays_id)=least(goes,stays) and greatest(m.goes_id,m.stays_id)=greatest(goes,stays);
 if made is null then
  insert into public.wine_merges(goes_id,stays_id,suggested_by) values(goes,stays,mine.member_id) returning merge_id into made;
  outcome:='suggested';
 end if;
 return member_internal.remember(mine.actor_id,'suggest_merge',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','suggest_merge','outcome',outcome,'mergeId',made));
end $$;

create function public.decide_wine_merge(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;m public.wine_merges%rowtype;yes boolean;
begin
 if p_operation_key is null or not coalesce(member_internal.keys_are(p_command,array['kind','mergeId','accept']) and p_command->'kind'='"decide_merge"'
  and member_internal.id_ok(p_command->'mergeId') and jsonb_typeof(p_command->'accept')='boolean',false) then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('WINES',mine.actor_id,'decide_merge',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 yes:=(p_command->>'accept')::boolean;
 -- Its pages never change, so they are known before the wait. Whether it still waits is asked after it.
 select x.* into m from public.wine_merges x where x.merge_id=(p_command->>'mergeId')::uuid;
 perform member_internal.lock_pages(array[m.goes_id,m.stays_id]);
 perform member_internal.assert_moderates(mine.actor_id);
 select x.* into m from public.wine_merges x where x.merge_id=m.merge_id;
 if m.merge_id is null or member_internal.merge_party(mine.actor_id,m) then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 if m.ended_at is not null or (yes and (member_internal.is_hidden('wine_page',m.goes_id) or member_internal.is_hidden('wine_page',m.stays_id))) then
  raise exception using errcode='PT409',message='WINES_MERGE_GONE';end if;
 if yes then perform member_internal.merge_wine_pages(m.goes_id,m.stays_id);
 else update public.wine_merges x set ended_at=clock_timestamp() where x.merge_id=m.merge_id;end if;
 insert into public.wine_merge_decisions(merge_id,accepted,decided_by) values(m.merge_id,yes,mine.member_id);
 return member_internal.remember(mine.actor_id,'decide_merge',p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','decide_merge','outcome',case when yes then 'merged' else 'refused' end,'mergeId',m.merge_id));
end $$;

create function public.check_wine_page(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;page uuid;wrong text[];w public.wine_pages%rowtype;
begin
 if p_operation_key is null or not coalesce(member_internal.keys_are(p_command,array['kind','wineId','seen','wrong']) and p_command->'kind'='"check_wine"' and member_internal.id_ok(p_command->'wineId')
  and (p_command->'seen')::text ~ '^"[0-9a-f]{64}"$' and p_command->'wrong'<@'["style","country","region","grapes"]' and jsonb_typeof(p_command->'wrong')='array',false) then
  raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 wrong:=array(select jsonb_array_elements_text(p_command->'wrong'));
 if (select count(distinct x)<count(*) from unnest(wrong) x) then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('WINES',mine.actor_id,'check_wine',p_operation_key,p_command);
 if prior is not null then return prior;end if;
 page:=(p_command->>'wineId')::uuid;
 perform member_internal.lock_pages(array[page]);
 perform member_internal.assert_moderates(mine.actor_id);
 perform member_internal.assert_pages_stand(array[page]);
 -- The row is held too: a newer catalog writes the facts without the lock on the page.
 select p.* into w from public.wine_pages p where p.wine_id=page for no key update;
 if exists(select 1 from public.member_profiles a where a.actor_id=mine.actor_id and a.member_id=w.added_by) then raise exception using errcode='42501',message='WINES_OWN_PAGE';end if;
 if member_internal.request_digest(member_internal.wine_said(w))<>p_command->>'seen' then raise exception using errcode='PT409',message='WINES_FACTS_CHANGED';end if;
 insert into public.wine_page_checks(wine_id,checked_by,dropped)
  values(page,mine.member_id,array(select f->>'field' from jsonb_array_elements(member_internal.wine_facts(w)) with ordinality l(f,n) where f->>'field'=any(wrong) order by n));
 update public.wine_pages p set checked=true,style=case when not 'style'=any(wrong) then p.style end,country=case when not 'country'=any(wrong) then p.country end,
  region=case when not 'region'=any(wrong) then p.region end,grapes=case when 'grapes'=any(wrong) then '{}' else p.grapes end where p.wine_id=page;
 return member_internal.remember(mine.actor_id,'check_wine',p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','check_wine','wineId',page));
end $$;

-- The suggestions that wait, longest first, without those that this moderator may not decide and those with a hidden page.
create function public.read_wine_merges(p_cursor text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();refusal text:=member_internal.moderator_refusal(mine.actor_id);mark record;answer jsonb;
begin
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 select * into mark from member_internal.page_after('WINES',p_cursor);
 with waiting as (
  select m.merge_id,m.suggested_at,g page_goes,s page_stays,row_number() over(order by m.suggested_at,m.merge_id) n
  from public.wine_merges m join public.wine_pages g on g.wine_id=m.goes_id join public.wine_pages s on s.wine_id=m.stays_id
  where m.ended_at is null and (p_cursor is null or (m.suggested_at,m.merge_id)>(mark.at,mark.id)) and not member_internal.merge_party(mine.actor_id,m)
   and not member_internal.is_hidden('wine_page',m.goes_id) and not member_internal.is_hidden('wine_page',m.stays_id) order by n limit 51)
 select jsonb_build_object('merges',coalesce(jsonb_agg(jsonb_build_object('mergeId',x.merge_id,'goes',member_internal.wine_row(x.page_goes),'stays',member_internal.wine_row(x.page_stays),
   'suggestedAt',member_internal.moment(x.suggested_at)) order by x.n) filter(where x.n<=50),'[]'),
  'next',case when count(*)>50 then max(member_internal.page_mark(x.suggested_at,x.merge_id)) filter(where x.n=50) end) into answer from waiting x;
 return answer;
end $$;

alter table public.wine_merges enable row level security;
alter table public.wine_merge_decisions enable row level security;
alter table public.wine_page_checks enable row level security;
revoke all on public.wine_merges,public.wine_merge_decisions,public.wine_page_checks from public,anon,authenticated,service_role;
revoke all on sequence public.wine_page_checks_check_id_seq from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.suggest_wine_merge(uuid,jsonb),public.decide_wine_merge(uuid,jsonb),public.check_wine_page(uuid,jsonb),public.read_wine_merges(text) from public,anon,authenticated,service_role;
grant execute on function public.suggest_wine_merge(uuid,jsonb),public.decide_wine_merge(uuid,jsonb),public.check_wine_page(uuid,jsonb),public.read_wine_merges(text) to authenticated;
notify pgrst,'reload schema';
