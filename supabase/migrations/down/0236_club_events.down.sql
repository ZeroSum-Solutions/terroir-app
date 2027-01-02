-- Down 0236: no tastings. It stops while one was ever planned, also a cancelled one: people come to it, and a report or a decision may name it.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.member_blocks,public.clubs,public.wine_pages,public.wine_page_editions,public.club_events,public.event_rsvps,public.event_wines,public.event_notes,
 public.surface_switches,public.write_allowances,member_internal.allowance_uses,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.club_events) then raise exception using errcode='55000',message='CLUB_EVENTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its triggers on the blocks and the profiles go with it.
drop function member_internal.end_club_seats() cascade;
create or replace function public.write_club(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare what text:=p_command->>'kind';answer text:='club_'||(p_command->>'kind');mine public.member_profiles%rowtype;prior jsonb;
begin
 if p_operation_key is null or answer not in ('club_start_club','club_save_club','club_close_club','club_join_club','club_leave_club','club_admit_person','club_remove_person','club_set_role')
  or not member_internal.club_command_ok(p_command) then perform member_internal.refuse_club('CLUBS_REQUEST_INVALID');end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('CLUBS',mine.actor_id,answer,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 perform member_internal.hold_profile(mine.member_id);
 return member_internal.remember(mine.actor_id,answer,p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',what,'clubId',p_command->'clubId')||member_internal.act_on_club(mine,p_command));
end $$;
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select f.* from member_internal.item_facts_but_pages(p_kind,p_item) f where p_kind<>'producer_page'
 union all
 select a.member_id,a.actor_id,true,false,g.added_at,concat_ws(E'\n',g.name,g.region,g.about),'[]'::jsonb
 from public.producer_pages g cross join lateral (select s.saved_by from public.producer_saves s where s.page_id=g.page_id order by s.save_id desc limit 1) s
  join public.member_profiles a on a.member_id=s.saved_by where p_kind='producer_page' and g.page_id=p_item
 union all
 select a.member_id,a.actor_id,true,false,c.started_at,concat_ws(E'\n',c.name,c.area,c.about),member_internal.item_photos_for_report('club',c.club_id)
 from public.clubs c join public.member_profiles a on a.member_id=c.changed_by where p_kind='club' and c.club_id=p_item $$;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 -- Everyone. While a moderator hides it, the team that runs it alone, without those who are suspended.
 if p_kind='producer_page' then return exists(select 1 from public.producer_pages g where g.page_id=p_item)
  and (not member_internal.is_hidden('producer_page',p_item) or exists(select 1 from public.member_profiles p where p.actor_id=p_viewer and p.closed_at is null and member_internal.page_role(p.member_id,p_item) is not null and not member_internal.is_suspended(p_viewer)));end if;
 if p_kind='club' then return coalesce((select member_internal.club_opens(p_viewer,c) from public.clubs c where c.club_id=p_item),false);end if;
 return member_internal.can_see_but_pages(p_viewer,p_kind,p_item);
end $$;
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case when p_kind='producer_page' then member_internal.can_see(p_actor,p_kind,p_item)
  when p_kind='club' then exists(select 1 from public.clubs c cross join member_internal.actor_standing(p_actor) v where c.club_id=p_item and v.joined and v.age_confirmed
   and (member_internal.club_opens(p_actor,c) or (not member_internal.is_hidden('club',p_item) and exists(select 1 from public.club_endings e join public.member_profiles p on p.member_id=e.member_id and p.closed_at is null
    where e.club_id=p_item and e.actor_id=p_actor and e.place<>'asked' and e.ended_by='other' and not e.came_back and e.ended_at>now()-interval '30 days'))))
  else member_internal.could_open_but_pages(p_actor,p_kind,p_item) end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='producer_page' then return member_internal.page_party(p_actor,p_item)
  or exists(select 1 from public.producer_pages g join public.member_profiles a on a.member_id=g.added_by where g.page_id=p_item and a.actor_id=p_actor)
  or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 -- Whoever is in the club or was in it in the last 30 days.
 if p_kind='club' then return exists(select 1 from public.club_members m where m.club_id=p_item and m.actor_id=p_actor and m.place in ('member','organiser'))
  or exists(select 1 from public.club_endings e where e.club_id=p_item and e.actor_id=p_actor and e.place in ('member','organiser') and not e.came_back and e.ended_at>now()-interval '30 days')
  or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 if p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and member_internal.page_party(p_actor,t.page_id)) then return true;end if;
 return member_internal.is_party_but_pages(p_actor,p_kind,p_item);
end $$;
create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 if p_kind='club' then perform 1 from public.clubs c where c.club_id=p_item for no key update;
 else perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_item:'||p_kind||':'||p_item,202));end if;
end $$;
create or replace function member_internal.give_notices() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare c member_internal.coming_notices%rowtype;
begin
 if not exists(select 1 from member_internal.coming_notices x where x.n=new.n) then return null;end if;
 perform member_internal.lock_notices(array(select x.to_id from member_internal.coming_notices x));
 for c in select * from member_internal.coming_notices x order by x.n loop
  if c.forget then perform member_internal.forget_notice(c.to_id,c.by_id,c.kind,c.about_id);
  else perform member_internal.notify(c.to_id,c.by_id,c.kind,c.about_id,c.opens_id);end if;
 end loop;
 delete from member_internal.coming_notices where true;
 return null;
end $$;
drop function public.write_club_event(uuid,jsonb),public.read_club_events(jsonb),public.public_club_events(jsonb),member_internal.events_view(public.member_profiles,jsonb),member_internal.event_card(public.club_events),
 member_internal.event_time(public.club_events),member_internal.act_on_event(public.member_profiles,jsonb),member_internal.event_query_ok(jsonb,text[]),member_internal.event_command_ok(jsonb),
 member_internal.settle_events(uuid[],uuid[],boolean),member_internal.call_off(uuid),member_internal.uncover_wines(uuid),member_internal.give_seats(uuid,uuid),member_internal.event_guests(uuid),member_internal.event_now(uuid),
 member_internal.note_opens(uuid,public.event_notes,boolean),member_internal.event_standing(public.club_events,uuid),member_internal.event_start(text,text),member_internal.refuse_event(text);
drop table public.event_notes,public.event_wines,public.event_rsvps,public.club_events;
delete from public.surface_switches where kind in ('club_event','event_note');
delete from public.write_allowances where action in ('plan_event','answer_event','event_note');
delete from member_internal.requests where kind in ('event_plan_event','event_save_event','event_cancel_event','event_answer_event','event_keep_out','event_save_wines','event_show_wines','event_save_note','event_delete_note');
notify pgrst,'reload schema';
