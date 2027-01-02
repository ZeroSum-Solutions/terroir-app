-- Down 0235: no clubs. It stops while a club was ever started, also a closed one: people are in it, and a report or a decision may name it.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.member_blocks,public.clubs,public.club_members,public.club_removals,public.club_endings,public.surface_switches,public.write_allowances,
 member_internal.allowance_uses,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.clubs) then raise exception using errcode='55000',message='CLUBS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its triggers on the blocks and the profiles go with it.
drop function member_internal.end_club_places() cascade;
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select f.* from member_internal.item_facts_but_pages(p_kind,p_item) f where p_kind<>'producer_page'
 union all
 select a.member_id,a.actor_id,true,false,g.added_at,concat_ws(E'\n',g.name,g.region,g.about),'[]'::jsonb
 from public.producer_pages g cross join lateral (select s.saved_by from public.producer_saves s where s.page_id=g.page_id order by s.save_id desc limit 1) s
  join public.member_profiles a on a.member_id=s.saved_by where p_kind='producer_page' and g.page_id=p_item $$;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 -- Everyone. While a moderator hides it, the team that runs it alone, without those who are suspended.
 if p_kind='producer_page' then return exists(select 1 from public.producer_pages g where g.page_id=p_item)
  and (not member_internal.is_hidden('producer_page',p_item) or exists(select 1 from public.member_profiles p where p.actor_id=p_viewer and p.closed_at is null and member_internal.page_role(p.member_id,p_item) is not null and not member_internal.is_suspended(p_viewer)));end if;
 return member_internal.can_see_but_pages(p_viewer,p_kind,p_item);
end $$;
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case when p_kind='producer_page' then member_internal.can_see(p_actor,p_kind,p_item) else member_internal.could_open_but_pages(p_actor,p_kind,p_item) end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='producer_page' then return member_internal.page_party(p_actor,p_item)
  or exists(select 1 from public.producer_pages g join public.member_profiles a on a.member_id=g.added_by where g.page_id=p_item and a.actor_id=p_actor)
  or exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);end if;
 if p_kind='post' and exists(select 1 from public.posts t where t.post_id=p_item and member_internal.page_party(p_actor,t.page_id)) then return true;end if;
 return member_internal.is_party_but_pages(p_actor,p_kind,p_item);
end $$;
create or replace function member_internal.end_notices() returns trigger language plpgsql security definer set search_path='' as $$
declare pair uuid[];
begin
 if tg_table_name='member_blocks' then
  pair:=array(select p.member_id from public.member_profiles p where p.actor_id in (new.blocker_actor_id,new.blocked_actor_id) and p.closed_at is null);
  if cardinality(pair)=2 then perform member_internal.forget_follow(pair[1],pair[2]);perform member_internal.forget_follow(pair[2],pair[1]);end if;
 else
  perform member_internal.lock_notices(array[new.member_id]);
  delete from public.notices n where n.to_id=new.member_id;
  delete from public.notice_marks m where m.member_id=new.member_id;
 end if;
 return null;
end $$;
create or replace function member_internal.lock_notices(p_members uuid[]) returns void language plpgsql volatile security definer set search_path='' as $$
declare m uuid;
begin
 for m in select distinct x from unnest(p_members) x order by x loop
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('member_notices:'||m,229));end loop;
end $$;
create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void
language sql volatile security definer set search_path='' as $$
 select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_item:'||p_kind||':'||p_item,202)) $$;
drop function public.write_club(uuid,jsonb),public.read_clubs(jsonb),public.public_clubs(jsonb),member_internal.clubs_view(public.member_profiles,jsonb),member_internal.club_card(public.clubs,uuid),
 member_internal.act_on_club(public.member_profiles,jsonb),member_internal.club_query_ok(jsonb,text[]),member_internal.club_command_ok(jsonb),member_internal.shut_club(uuid),member_internal.give_club_place(uuid,uuid,uuid,text),
 member_internal.end_club_place(public.club_members,text,public.member_blocks),member_internal.forget_club_notices(uuid,uuid),member_internal.refuse_club(text),
 member_internal.club_person_can(boolean,timestamptz,integer,boolean,text,timestamptz,boolean),member_internal.club_standing(public.clubs,uuid),member_internal.club_opens(uuid,public.clubs),member_internal.club_place(uuid,uuid),
 member_internal.club_apart(uuid,uuid,public.member_blocks),member_internal.club_now(uuid);
drop table public.club_endings,public.club_removals,public.club_members,public.clubs;
delete from public.surface_switches where kind='club';
delete from public.write_allowances where action in ('club','join_club','admit_to_club');
delete from member_internal.requests where kind in ('club_start_club','club_save_club','club_close_club','club_join_club','club_leave_club','club_admit_person','club_remove_person','club_set_role');
notify pgrst,'reload schema';
