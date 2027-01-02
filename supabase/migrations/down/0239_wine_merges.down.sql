-- Down 0239: 0238 as it was. It stops while there is a suggestion or a check: those say which pages people found to be one wine, and who checked what.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.wine_pages in access exclusive mode;
lock table public.wine_page_editions,public.member_profiles,public.wine_merges,public.wine_merge_decisions,public.wine_page_checks,public.write_allowances,member_internal.allowance_uses,
 member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.wine_merges) or exists(select 1 from public.wine_page_checks) then raise exception using errcode='55000',message='WINE_MERGES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.suggest_wine_merge(uuid,jsonb),public.decide_wine_merge(uuid,jsonb),public.check_wine_page(uuid,jsonb),public.read_wine_merges(text);
create or replace function public.public_wine_page(p_wine_id uuid,p_edition_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare w public.wine_pages%rowtype;page jsonb;
begin
 if p_wine_id is null then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 select p.* into w from member_internal.wine_now(p_wine_id,null) n join public.wine_pages p on p.wine_id=n.wine_id;
 if not found then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 page:=jsonb_build_object('producer',w.producer,'name',w.name,'origin',member_internal.page_origin(w),'checked',false,'facts',member_internal.wine_facts(w));
 return page||jsonb_build_object('wineId',w.wine_id,'factsVersion',member_internal.request_digest(page),
  'editionId',case when p_edition_id is not null then (select n.edition_id from member_internal.wine_now(w.wine_id,p_edition_id) n) end,
  'vintages',(select coalesce(jsonb_agg(jsonb_build_object('editionId',e.edition_id,'vintage',member_internal.wine_vintage(e),'origin',case when e.from_entry then member_internal.page_origin(w) else member_internal.member_origin() end)
    order by e.year nulls last),'[]') from public.wine_page_editions e where e.wine_id=w.wine_id));
end $$;
create or replace function member_internal.page_origin(p public.wine_pages) returns jsonb language sql immutable set search_path='' as $$
 select case when p.xwines_id is null then member_internal.member_origin() else member_internal.xwines_origin() end $$;
create or replace function member_internal.wine_row(p public.wine_pages) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('from','page','wineId',p.wine_id,'checked',false,'origin',member_internal.page_origin(p),'producer',p.producer,'name',p.name,
  'style',p.style,'country',p.country,'region',p.region,
  'years',(select case when count(e.year)>0 then jsonb_build_object('first',min(e.year),'last',max(e.year)) end from public.wine_page_editions e where e.wine_id=p.wine_id)) $$;
create or replace function member_internal.xwines_changed() returns trigger language plpgsql volatile security definer set search_path='' set enable_seqscan='off' as $$
begin
 if tg_op='UPDATE' and (old.name,old.type,old.grapes,old.country,old.region_name,old.winery_name,old.vintages,old.has_non_vintage)
  is not distinct from (new.name,new.type,new.grapes,new.country,new.region_name,new.winery_name,new.vintages,new.has_non_vintage) then return null;end if;
 perform member_internal.index_xwines(new);
 update public.wine_pages w set style=x.style,country=x.country,region=x.region,grapes=x.grapes from member_internal.xwines_entries x
  where x.entry_id=new.wine_id and w.xwines_id=x.entry_id and (w.style,w.country,w.region,w.grapes) is distinct from (x.style,x.country,x.region,x.grapes);
 return null;
end $$;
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
 if p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and member_internal.page_party(p_actor,t.page_id)) then return true;end if;
 return member_internal.is_party_but_pages(p_actor,p_kind,p_item);
end $$;
drop function member_internal.merge_wine_pages(uuid,uuid),member_internal.merge_party(uuid,public.wine_merges),member_internal.lock_pages(uuid[]),member_internal.assert_moderates(uuid),
 member_internal.assert_pages_stand(uuid[]),member_internal.wine_said(public.wine_pages);
drop table public.wine_page_checks,public.wine_merge_decisions,public.wine_merges;
alter table public.wine_pages drop column checked;
delete from public.write_allowances where action='suggest_merge';
delete from member_internal.requests where kind in ('suggest_merge','decide_merge','check_wine');
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
