-- 0235: clubs: start one, find one, get in and out, and who runs it. The contract is src/domains/pilot/clubs/port.ts, with its rules in rules.ts.
-- Not here yet: tastings (club_events) and the club's room in the Inbox (club_rooms). Additive: four tables, a trigger on member_blocks and one on
-- member_profiles, three functions for the app. Requires 0234. Replaces item_facts, can_see, could_open and is_party of 0220 and 0232, which learn
-- the kind `club`, end_notices of 0229, which takes its locks in one go, and lock_item of 0203 and lock_notices of 0229, which could fill the server's one table of
-- locks: one person can have a place in thousands of clubs, and one club can have thousands to tell.
--
-- A PLACE is one row for a person and a club: asked, invited, member or organiser. No row is `none`. A block between the person and an organiser
-- makes it count for nothing, so club_apart is asked on every call, and a row that should be gone opens nothing.
-- A REMOVAL stands beside the place, for the person and not for the profile. Only their own yes to an invite ends it. late: their place had ended already, and no list tells of it.
-- AN ENDING is kept for 30 days: who ended it, and came_back once the person got in again by their own way. Reports, is_party, notices and
-- remove_person pass over one with came_back. Nothing shows an ending.
-- WHO ENDED IT. other: an organiser, a closing club, or a block, whoever made it. nobody: a profile that closed, or a club that turned private.
-- LOCKS: the account, one's own profile, the other person with the pair (lock_pair), the club (lock_item), the person (assert_can_act), photos, notices.
-- Before its locks a command looks without one. Where the caller sees no club and has no place, it locks nothing: a wait would tell that a private
-- club is there. A block locks every club in which either of the two has a place, in order of id, and so does a profile that closes.
-- NOTICES go through coming_notices of 0233: all at commit, in one go.
--
-- Refusals (SQLSTATE, message): 22023 REQUEST_INVALID, 23505 KEY_CONFLICT, 42501 NOT_FOUND, PERSON_NOT_FOUND, NOT_MEMBER and NOT_ORGANISER, PT409
-- STALE, PERSON_MOVED, STAYS_PRIVATE, LAST_ORGANISER, ORGANISERS_FULL and UNAVAILABLE, each after CLUBS_, and those of 0199 to 0205.
do $$begin
 if to_regprocedure('member_internal.story_shows(uuid,uuid,text,uuid)') is null then
  raise exception using errcode='55000',message='CLUBS_REQUIRES_0234';end if;
end $$;

create table public.clubs (
 club_id uuid primary key default gen_random_uuid(),name text not null check(member_internal.name_ok(name)),about text check(char_length(about) between 1 and 1000),
 area text check(char_length(area) between 1 and 80),access text not null check(access in ('public','request','private')),version integer not null default 1 check(version>=1),
 search_words text not null generated always as (member_internal.fold_text(name)||chr(10)||coalesce(member_internal.fold_text(area),'')) stored,
 -- changed_by: who last changed the name, the words, the area or a photo. private_since: since when it is private, without a break.
 changed_by uuid not null references public.member_profiles(member_id) on delete restrict,started_at timestamptz not null default clock_timestamp(),
 private_since timestamptz check((access='private')=(private_since is not null)),closed_at timestamptz);
create index clubs_open_idx on public.clubs(started_at desc,club_id desc) where closed_at is null and access<>'private';
create index clubs_changed_by_idx on public.clubs(changed_by);
-- offered: a member who was asked to run it too. said_no_at: when they last said no to that.
create table public.club_members (
 club_id uuid not null references public.clubs(club_id) on delete restrict,actor_id uuid not null references public.actors(id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,place text not null check(place in ('asked','invited','member','organiser')),
 since timestamptz not null,organiser_since timestamptz check((place='organiser')=(organiser_since is not null)),offered boolean not null default false check(not offered or place='member'),
 said_no_at timestamptz check(said_no_at is null or place in ('member','organiser')),primary key(club_id,actor_id));
create index club_members_list_idx on public.club_members(club_id,since,member_id);
create index club_members_runs_idx on public.club_members(club_id,organiser_since) where place='organiser';
create index club_members_actor_idx on public.club_members(actor_id);
create index club_members_mine_idx on public.club_members(member_id,since desc,club_id desc);
create table public.club_removals (
 club_id uuid not null references public.clubs(club_id) on delete restrict,actor_id uuid not null references public.actors(id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,since timestamptz not null,late boolean not null,primary key(club_id,actor_id));
create index club_removals_actor_idx on public.club_removals(actor_id);
create index club_removals_member_idx on public.club_removals(member_id);
create table public.club_endings (
 ending_id bigint generated always as identity primary key,club_id uuid not null references public.clubs(club_id) on delete restrict,
 actor_id uuid not null references public.actors(id) on delete restrict,member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 place text not null check(place in ('asked','invited','member','organiser')),since timestamptz not null,ended_at timestamptz not null default clock_timestamp(),
 ended_by text not null check(ended_by in ('self','other','nobody')),came_back boolean not null default false);
create index club_endings_person_idx on public.club_endings(club_id,actor_id,ending_id desc);
create index club_endings_actor_idx on public.club_endings(actor_id);
create index club_endings_member_idx on public.club_endings(member_id);
create index club_endings_day_idx on public.club_endings(ended_at);
insert into public.surface_switches(kind,is_on) values('club',false);
insert into public.write_allowances(action,hourly) values('club',20),('join_club',30),('admit_to_club',60);

-- Later than every place and role in the club, and than the moment it turned private, also when the clock went back.
create function member_internal.club_now(p_club uuid) returns timestamptz language sql volatile security definer set search_path='' as $$
 select greatest(clock_timestamp(),(select max(m.since) from public.club_members m where m.club_id=p_club)+interval '1 microsecond',
  (select max(m.organiser_since) from public.club_members m where m.club_id=p_club and m.place='organiser')+interval '1 microsecond',(select c.private_since from public.clubs c where c.club_id=p_club)+interval '1 microsecond') $$;
-- Whether a block stands between this person and an organiser. For an organiser only one who took the role earlier counts. p_new is left out.
create function member_internal.club_apart(p_club uuid,p_actor uuid,p_new public.member_blocks default null) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.club_members o join public.member_blocks b on (b.blocker_actor_id=p_actor and b.blocked_actor_id=o.actor_id) or (b.blocker_actor_id=o.actor_id and b.blocked_actor_id=p_actor)
  where o.club_id=p_club and o.place='organiser' and o.organiser_since<coalesce((select m.organiser_since from public.club_members m where m.club_id=p_club and m.actor_id=p_actor),'infinity')
   and (b.blocker_actor_id,b.member_id) is distinct from ((p_new).blocker_actor_id,(p_new).member_id)) $$;
-- Where a person stands, for every lane: a place, `removed` or `none`, and since when. It is a place and no permission: ask can_see about the club too.
create function member_internal.club_place(p_actor uuid,p_club uuid,out place text,out since timestamptz) language sql stable security definer set search_path='' as $$
 select coalesce(m.place,case when r.club_id is not null then 'removed' else 'none' end),coalesce(m.since,r.since) from (select 1) x
  left join public.club_members m on m.club_id=p_club and m.actor_id=p_actor and not member_internal.club_apart(p_club,p_actor)
  left join public.club_removals r on r.club_id=p_club and r.actor_id=p_actor $$;
-- `canSeeClub`.
create function member_internal.club_opens(p_viewer uuid,c public.clubs) returns boolean language sql stable security definer set search_path='' as $$
 select not member_internal.is_hidden('club',c.club_id) and ((c.closed_at is null and c.access<>'private')
  or exists(select 1 from member_internal.actor_standing(p_viewer) v cross join member_internal.club_place(p_viewer,c.club_id) m
   where v.joined and v.age_confirmed and (m.place in ('member','organiser') or (m.place='invited' and c.closed_at is null)))) $$;
-- One person's standing, and what they can do in the club (`clubActions`). runners: the organisers whose account isn't turned off. first: of those this one
-- took the role first.
create function member_internal.club_standing(c public.clubs,p_actor uuid,out hidden boolean,out apart boolean,out place text,out since timestamptz,out role_since timestamptz,
 out offered boolean,out runners integer,out first boolean,out can text[]) language plpgsql stable security definer set search_path='' as $$
declare m public.club_members%rowtype;live boolean;
begin
 hidden:=member_internal.is_hidden('club',c.club_id);live:=c.closed_at is null and not hidden;apart:=member_internal.club_apart(c.club_id,p_actor);
 select x.* into m from public.club_members x where x.club_id=c.club_id and x.actor_id=p_actor and not club_standing.apart;
 place:=coalesce(m.place,case when exists(select 1 from public.club_removals r where r.club_id=c.club_id and r.actor_id=p_actor) then 'removed' else 'none' end);
 since:=m.since;role_since:=m.organiser_since;offered:=coalesce(m.offered,false);
 select count(*),coalesce((array_agg(o.actor_id order by o.organiser_since))[1]=p_actor,false) into runners,first from public.club_members o
  where o.club_id=c.club_id and o.place='organiser' and (member_internal.standing(o.member_id)).joined;
 can:=array_remove(array[case when live and not apart and (place='invited' or (c.access='public' and place in ('none','asked'))) then 'join' end,
  case when live and not apart and c.access='request' and place='none' then 'ask' end,case when live and offered then 'take_role' end,case when c.closed_at is null and offered then 'refuse_role' end,
  case when live and place='organiser' then 'edit' end,case when live and place='organiser' then 'invite' end,case when c.closed_at is null and place='organiser' and first then 'close' end,
  case when place not in ('none','removed') and (c.closed_at is not null or not (first and runners=1)) then 'leave' end],null);
end $$;
-- `personActions`. p_mine and p_theirs: since when the two run the club. Whoever took the role first stands above the other.
create function member_internal.club_person_can(p_closed boolean,p_mine timestamptz,p_runners integer,p_is_me boolean,p_place text,p_theirs timestamptz,p_offered boolean) returns text[]
language sql immutable set search_path='' as $$
 select case when p_closed or p_mine is null then '{}' else array_remove(array[case when p_place in ('asked','removed') then 'admit' end,case when p_place='member' and not p_offered then 'make_organiser' end,
  case when p_offered or (p_place='organiser' and case when p_is_me then p_runners<>1 else p_mine<p_theirs end) then 'make_member' end,
  case when p_place in ('asked','invited','member','organiser') and not p_is_me and p_mine<coalesce(p_theirs,'infinity') then 'remove' end],null) end $$;
create function member_internal.refuse_club(p_code text) returns void language plpgsql stable set search_path='' as $$ begin raise exception using message=p_code,
 errcode=case when p_code='CLUBS_REQUEST_INVALID' then '22023' when p_code in ('CLUBS_NOT_FOUND','CLUBS_PERSON_NOT_FOUND','CLUBS_NOT_MEMBER','CLUBS_NOT_ORGANISER','SAFETY_SUSPENDED') then '42501' else 'PT409' end;end $$;

-- What waited for an answer and doesn't any more: an invite or an offer to this person, and their request.
create function member_internal.forget_club_notices(p_club uuid,p_member uuid) returns void language sql volatile security definer set search_path='' as $$
 insert into member_internal.coming_notices(to_id,by_id,kind,about_id,forget) select n.to_id,n.by_id,n.kind,n.about_id,true from public.notices n
  where n.about_id=p_club and not n.taken_back and ((n.to_id=p_member and n.kind in ('club_invited','club_role')) or (n.by_id=p_member and n.kind='club_asked')) $$;
-- The caller holds the club. An invite that did nothing because of a block isn't kept. Old endings go here too, a few at a time and without a wait.
create function member_internal.end_club_place(m public.club_members,p_by text,p_new public.member_blocks default null) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 if not member_internal.club_apart(m.club_id,m.actor_id,p_new) then
  insert into public.club_endings(club_id,actor_id,member_id,place,since,ended_by) values(m.club_id,m.actor_id,m.member_id,m.place,m.since,p_by);end if;
 delete from public.club_members x where x.club_id=m.club_id and x.actor_id=m.actor_id;
 perform member_internal.forget_club_notices(m.club_id,m.member_id);
 delete from public.club_endings e where e.ending_id in (select o.ending_id from public.club_endings o where o.ended_at<now()-interval '30 days' order by o.ended_at limit 50 for update skip locked);
end $$;
create function member_internal.give_club_place(p_club uuid,p_actor uuid,p_member uuid,p_place text) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 insert into public.club_members as m(club_id,actor_id,member_id,place,since) values(p_club,p_actor,p_member,p_place,member_internal.club_now(p_club))
  on conflict (club_id,actor_id) do update set member_id=excluded.member_id,place=excluded.place,since=excluded.since;
 if p_place='member' then
  delete from public.club_removals r where r.club_id=p_club and r.actor_id=p_actor;
  update public.club_endings e set came_back=true where e.club_id=p_club and e.actor_id=p_actor and not e.came_back and e.ended_at>now()-interval '30 days';
 end if;
 perform member_internal.forget_club_notices(p_club,p_member);
end $$;
create function member_internal.shut_club(p_club uuid) returns void language plpgsql volatile security definer set search_path='' as $$
declare m public.club_members%rowtype;
begin
 for m in select x.* from public.club_members x where x.club_id=p_club and x.place in ('asked','invited') order by x.member_id loop perform member_internal.end_club_place(m,'other');end loop;
 perform member_internal.forget_club_notices(p_club,x.member_id) from public.club_members x where x.club_id=p_club and x.offered;
 update public.club_members x set offered=false where x.club_id=p_club and x.offered;
 update public.clubs c set closed_at=clock_timestamp(),version=c.version+1 where c.club_id=p_club;
end $$;
-- A block between an organiser and somebody with a place ends the place of the one who stands below. A suspended organiser who blocks somebody who is in loses
-- their own, while another could run the club. A profile that closes leaves all its clubs, and one without an organiser closes.
create function member_internal.end_club_places() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare club uuid;mine public.club_members%rowtype;theirs public.club_members%rowtype;
begin
 if tg_table_name='member_blocks' then
  for club in select distinct m.club_id from public.club_members m where m.actor_id in (new.blocker_actor_id,new.blocked_actor_id) order by 1 loop perform member_internal.lock_item('club',club);end loop;
  for club in select a.club_id from public.club_members a join public.club_members b on b.club_id=a.club_id
   where a.actor_id=new.blocker_actor_id and b.actor_id=new.blocked_actor_id and 'organiser' in (a.place,b.place) order by 1 loop
   select * into mine from public.club_members m where m.club_id=club and m.actor_id=new.blocker_actor_id;
   select * into theirs from public.club_members m where m.club_id=club and m.actor_id=new.blocked_actor_id;
   if mine.organiser_since<coalesce(theirs.organiser_since,'infinity') and not (theirs.place in ('member','organiser') and member_internal.is_suspended(new.blocker_actor_id)
     and exists(select 1 from public.club_members o where o.club_id=club and o.place='organiser' and o.actor_id<>new.blocker_actor_id and (member_internal.standing(o.member_id)).joined)) then
    perform member_internal.end_club_place(theirs,'other',new);
   else perform member_internal.end_club_place(mine,'other',new);end if;
  end loop;
  return null;
 end if;
 for club in select m.club_id from public.club_members m where m.actor_id=new.actor_id order by 1 loop
  perform member_internal.lock_item('club',club);
  select * into mine from public.club_members m where m.club_id=club and m.actor_id=new.actor_id;
  continue when not found;
  -- The club goes first: while this organiser is there, an invite that their block keeps from doing anything still counts for nothing.
  if mine.place='organiser' and exists(select 1 from public.clubs c where c.club_id=club and c.closed_at is null) and not exists(select 1 from public.club_members o where o.club_id=club and o.place='organiser' and o.actor_id<>new.actor_id) then
   perform member_internal.shut_club(club);end if;
  perform member_internal.end_club_place(mine,'nobody');
 end loop;
 return null;
end $$;
-- Before the triggers that lock photos and notices, by their names.
create trigger member_blocks_end_club_places_trg after insert on public.member_blocks for each row execute function member_internal.end_club_places();
create trigger member_profiles_end_club_places_trg after update of closed_at on public.member_profiles for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_club_places();
-- 0229's. What the triggers before it left for the commit is locked here too, so the locks on notices are still taken once and in order.
create or replace function member_internal.end_notices() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare pair uuid[];
begin
 if tg_table_name='member_blocks' then
  pair:=array(select p.member_id from public.member_profiles p where p.actor_id in (new.blocker_actor_id,new.blocked_actor_id) and p.closed_at is null);
  if cardinality(pair)=2 then
   perform member_internal.lock_notices(pair||array(select x.to_id from member_internal.coming_notices x));
   perform member_internal.forget_follow(pair[1],pair[2]);perform member_internal.forget_follow(pair[2],pair[1]);end if;
 else
  perform member_internal.lock_notices(array[new.member_id]||array(select x.to_id from member_internal.coming_notices x));
  delete from public.notices n where n.to_id=new.member_id;
  delete from public.notice_marks m where m.member_id=new.member_id;
 end if;
 return null;
end $$;

-- 0229's. Many at once take the one lock that everybody else shares, and no lock for each. notify and forget_notice ask again for each person, so the
-- transaction keeps in mind that it has them all. Nobody goes from the shared lock to the whole one: what comes at commit is never more than end_notices has locked.
create or replace function member_internal.lock_notices(p_members uuid[]) returns void language plpgsql volatile security definer set search_path='' as $$
declare everyone constant bigint:=pg_catalog.hashtextextended('member_notices',229);m uuid;
begin
 if pg_catalog.current_setting('member_internal.every_notice_locked',true)='yes' then return;end if;
 if (select count(distinct x) from unnest(p_members) x)>500 then
  perform pg_catalog.pg_advisory_xact_lock(everyone);perform pg_catalog.set_config('member_internal.every_notice_locked','yes',true);return;end if;
 perform pg_catalog.pg_advisory_xact_lock_shared(everyone);
 for m in select distinct x from unnest(p_members) x order by x loop
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('member_notices:'||m,229));end loop;
end $$;
-- 0203's. A club is locked by its row, which takes no place in the table of locks.
create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 if p_kind='club' then perform 1 from public.clubs c where c.club_id=p_item for no key update;
 else perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_item:'||p_kind||':'||p_item,202));end if;
end $$;

-- The four functions that know each kind. A club belongs to no one person: it is shared, by whoever changed it last.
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
-- `canReportClub`: also for 30 days after somebody else ended the person's place as invited, member or organiser, until their profile closes.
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

create function member_internal.club_command_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case p->>'kind' when 'start_club' then member_internal.keys_are(p-'photos',array['kind','name','about','area','access'])
   when 'save_club' then member_internal.keys_are(p-'photos',array['kind','clubId','expectedVersion','name','about','area','access']) and member_internal.version_ok(p->'expectedVersion')
   when 'close_club' then member_internal.keys_are(p,array['kind','clubId']) when 'join_club' then member_internal.keys_are(p,array['kind','clubId']) when 'leave_club' then member_internal.keys_are(p,array['kind','clubId'])
   when 'admit_person' then member_internal.keys_are(p,array['kind','clubId','memberId','from']) and p->'from' in ('"none"','"asked"')
   when 'remove_person' then member_internal.keys_are(p,array['kind','clubId','memberId','from']) and p->'from' in ('"asked"','"invited"','"member"','"organiser"')
   when 'set_role' then member_internal.keys_are(p,array['kind','clubId','memberId','role']) and p->'role' in ('"organiser"','"member"') end
  and (not p ? 'clubId' or member_internal.id_ok(p->'clubId')) and (not p ? 'memberId' or member_internal.id_ok(p->'memberId')) and (not p ? 'photos' or member_internal.keys_are(p->'photos',array['photos','shown']))
  and (not p ? 'name' or (jsonb_typeof(p->'name')='string' and member_internal.name_ok(p->>'name') and (p->'about'='null' or member_internal.producer_words_ok(p->'about',1000,false))
   and (p->'area'='null' or member_internal.producer_words_ok(p->'area',80,true)) and p->'access' in ('"public"','"request"','"private"'))),false) $$;
create function member_internal.club_query_ok(p jsonb,p_views text[]) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p)='object' and p->>'view'=any(p_views) and case p->>'view' when 'club' then member_internal.keys_are(p,array['view','clubId']) when 'mine' then p-array['view','after']='{}'
   when 'clubs' then p-array['view','text','after']='{}' and (not p ? 'text' or member_internal.producer_words_ok(p->'text',80,true))
   when 'people' then member_internal.keys_are(p-array['memberId','after'],array['view','clubId','list']) and p->'list' in ('"members"','"asked"','"invited"','"removed"') end
  and (not p ? 'clubId' or member_internal.id_ok(p->'clubId')) and (not p ? 'memberId' or member_internal.id_ok(p->'memberId')) and (not p ? 'after' or jsonb_typeof(p->'after')='string'),false) $$;

-- Every command but its key. What its answer adds to the kind and the key.
create function member_internal.act_on_club(mine public.member_profiles,p jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare what text:=p->>'kind';club uuid:=(p->>'clubId')::uuid;them uuid:=(p->>'memberId')::uuid;is_me boolean:=(p->>'memberId')::uuid=mine.member_id;
 adds text:=case when p->>'kind' in ('start_club','save_club') then 'club' when p->>'kind'='join_club' then 'join_club' when p->>'kind'='admit_person' or p->>'role'='organiser' then 'admit_to_club' end;
 there boolean;c public.clubs%rowtype;me record;m public.club_members%rowtype;him uuid;begun timestamptz:=clock_timestamp();next text;same boolean;old_words boolean;done boolean:=true;
begin
 if what='start_club' then
  perform member_internal.assert_can_act(mine.actor_id,adds,'club');
  insert into public.clubs(name,about,area,access,changed_by,started_at,private_since) values(p->>'name',p->>'about',p->>'area',p->>'access',mine.member_id,begun,case when p->>'access'='private' then begun end) returning club_id into club;
  insert into public.club_members(club_id,actor_id,member_id,place,since,organiser_since) values(club,mine.actor_id,mine.member_id,'organiser',begun+interval '1 microsecond',begun+interval '1 microsecond');
 else
  there:=member_internal.can_see(mine.actor_id,'club',club) or (member_internal.club_place(mine.actor_id,club)).place not in ('none','removed');
  if there then
   if not is_me then perform member_internal.lock_pair(mine.actor_id,them);end if;
   perform member_internal.lock_item('club',club);
  end if;
  if adds is not null then perform member_internal.assert_can_act(mine.actor_id,adds,'club');end if;
  -- All of it again, now that nothing of the club can change.
  if there then select * into c from public.clubs x where x.club_id=club;end if;
  me:=member_internal.club_standing(c,mine.actor_id);
  if what='leave_club' then
   -- The same for any id, real or not.
   if not there or me.place in ('none','removed') then return jsonb_build_object('place','none','outcome','unchanged');end if;
   if me.place='organiser' and c.closed_at is null and me.runners=1 then perform member_internal.refuse_club('CLUBS_LAST_ORGANISER');end if;
   select * into m from public.club_members x where x.club_id=club and x.actor_id=mine.actor_id;
   perform member_internal.end_club_place(m,'self');
   return jsonb_build_object('place','none','outcome','done');
  end if;
  same:=what<>'join_club' and (me.place='organiser' or (what='set_role' and is_me and me.place='member'));
  -- Whoever only takes something back may do so in a club that a moderator hid.
  if not there or not (member_internal.club_opens(mine.actor_id,c) or (same and adds is null)) then perform member_internal.refuse_club('CLUBS_NOT_FOUND');end if;
  if what='join_club' then
   next:=case when 'join'=any(me.can) then 'member' when 'ask'=any(me.can) then 'asked' end;
   if next is null then
    if me.place not in ('asked','member','organiser') then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
    return jsonb_build_object('place',me.place,'outcome','unchanged');
   end if;
   perform member_internal.give_club_place(club,mine.actor_id,mine.member_id,next);
   if next='asked' then
    perform member_internal.tell(array(select o.member_id from public.club_members o where o.club_id=club and o.place='organiser' and (member_internal.standing(o.member_id)).joined),mine.member_id,'club_asked',club,club);end if;
   return jsonb_build_object('place',next,'outcome','done');
  end if;
  if not same then perform member_internal.refuse_club('CLUBS_NOT_ORGANISER');end if;
  if what='close_club' then
   if c.closed_at is not null then return '{"outcome":"unchanged"}';end if;
   if not me.first then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
   if me.runners>1 and member_internal.is_suspended(mine.actor_id) then perform member_internal.refuse_club('SAFETY_SUSPENDED');end if;
   perform member_internal.shut_club(club);
   return '{"outcome":"done"}';
  end if;
 end if;
 if what='save_club' then
  if c.version<>(p->>'expectedVersion')::integer then perform member_internal.refuse_club('CLUBS_STALE');end if;
  old_words:=(c.name,c.about,c.area) is not distinct from (p->>'name',p->>'about',p->>'area') and (not p ? 'photos' or p#>'{photos,photos}'
   =(select coalesce(jsonb_agg(x-array['width','height'] order by n),'[]') from jsonb_array_elements(member_internal.item_photos(mine.actor_id,'club',club)) with ordinality l(x,n)));
  if old_words and c.access=p->>'access' then return jsonb_build_object('clubVersion',c.version,'outcome','unchanged');end if;
  if c.closed_at is not null then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
  if p->>'access'<>'private' and exists(select 1 from public.club_members x where x.club_id=club and x.place in ('member','organiser') and x.actor_id<>mine.actor_id and coalesce(x.organiser_since,x.since)>c.private_since) then
   perform member_internal.refuse_club('CLUBS_STAYS_PRIVATE');end if;
  update public.clubs x set name=p->>'name',about=p->>'about',area=p->>'area',access=p->>'access',version=x.version+1,changed_by=case when old_words then x.changed_by else mine.member_id end,
   private_since=case when p->>'access'='private' then coalesce(x.private_since,member_internal.club_now(club)) end where x.club_id=club;
  if p->>'access'='private' then
   for m in select x.* from public.club_members x where x.club_id=club and x.place='asked' order by x.member_id loop perform member_internal.end_club_place(m,'nobody');end loop;end if;
 end if;
 if what in ('start_club','save_club') then
  if p ? 'photos' then
   begin perform member_internal.attach_media(mine.actor_id,'club',club,p->'photos');
   exception when invalid_parameter_value then perform member_internal.refuse_club('CLUBS_REQUEST_INVALID');end;
  end if;
  return jsonb_build_object('clubId',club,'clubVersion',coalesce(c.version,0)+1,'outcome','done');
 end if;
 -- The other person's place, as if somebody with a block between the two weren't there. Whoever can't come now isn't let in and gets no role.
 select x.* into m from public.club_members x where x.club_id=club and x.member_id=them and not member_internal.blocked_between(x.actor_id,mine.actor_id) and (adds is null or (member_internal.standing(them)).joined);
 if what='admit_person' then
  if m.place='asked' then
   perform member_internal.give_club_place(club,m.actor_id,them,'member');
   perform member_internal.tell(array[them],null,'club_let_in',club,club);
  elsif m.place is not null then done:=false;
  else
   if c.closed_at is not null then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
   if p->>'from'='asked' then perform member_internal.refuse_club('CLUBS_PERSON_MOVED');end if;
   -- Somebody whose page is closed can be invited still under the id that this club removed.
   select x.actor_id into him from public.member_profiles x cross join lateral member_internal.standing(x.member_id) s where x.member_id=them and s.joined and not s.consent_withdrawn
    and not member_internal.blocked_between(mine.actor_id,x.actor_id) and (member_internal.profile_access(mine.actor_id,them) is not null
     or exists(select 1 from public.club_removals r where r.club_id=club and r.member_id=them and not r.late));
   if him is null then perform member_internal.refuse_club('CLUBS_PERSON_NOT_FOUND');end if;
   perform member_internal.give_club_place(club,him,them,'invited');
   -- Nothing tells the caller that a block with another organiser keeps the invite from doing anything.
   if not member_internal.club_apart(club,him) and not exists(select 1 from public.club_endings e where e.club_id=club and e.actor_id=him and e.place='invited' and e.ended_by='self' and not e.came_back and e.ended_at>now()-interval '7 days') then
    perform member_internal.tell(array[them],mine.member_id,'club_invited',club,club);end if;
  end if;
 elsif what='remove_person' then
  if m.place is null then
   done:=false;
   if p->>'from'<>'invited' and not member_internal.is_suspended(mine.actor_id) then
    insert into public.club_removals(club_id,actor_id,member_id,since,late) select club,e.actor_id,them,member_internal.club_now(club),true
     from (select x.actor_id from public.club_endings x where x.club_id=club and x.member_id=them and x.place<>'invited' and not x.came_back and x.ended_at>now()-interval '30 days' limit 1) e
     where not exists(select 1 from public.club_members x where x.club_id=club and x.actor_id=e.actor_id and x.member_id<>them) on conflict do nothing;
   end if;
  else
   if m.place<>p->>'from' then perform member_internal.refuse_club('CLUBS_PERSON_MOVED');end if;
   if not 'remove'=any(member_internal.club_person_can(c.closed_at is not null,me.role_since,me.runners,is_me,m.place,m.organiser_since,m.offered)) then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
   if m.place in ('member','organiser') and member_internal.is_suspended(mine.actor_id) then perform member_internal.refuse_club('SAFETY_SUSPENDED');end if;
   perform member_internal.end_club_place(m,'other');
   if m.place<>'invited' then
    insert into public.club_removals(club_id,actor_id,member_id,since,late) values(club,m.actor_id,them,greatest(member_internal.club_now(club),m.since+interval '1 microsecond'),false)
     on conflict (club_id,actor_id) do update set member_id=excluded.member_id,since=excluded.since,late=false;end if;
  end if;
 elsif m.place=p->>'role' and not m.offered then done:=false;
 elsif m.place is null or m.place not in ('member','organiser') or c.closed_at is not null then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');
 elsif p->>'role'='member' then
  if m.offered then
   perform member_internal.forget_club_notices(club,them);
   update public.club_members x set offered=false,said_no_at=case when is_me then clock_timestamp() else x.said_no_at end where x.club_id=club and x.member_id=them;
  else
   if is_me and me.runners=1 then perform member_internal.refuse_club('CLUBS_LAST_ORGANISER');end if;
   if not is_me and not me.role_since<m.organiser_since then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
   if not is_me and member_internal.is_suspended(mine.actor_id) then perform member_internal.refuse_club('SAFETY_SUSPENDED');end if;
   update public.club_members x set place='member',organiser_since=null where x.club_id=club and x.member_id=them;
  end if;
 elsif m.offered<>is_me then
  if is_me then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
  done:=false;
 else
  if (select count(*) from public.club_members o where o.club_id=club and o.place='organiser')>=10 then perform member_internal.refuse_club('CLUBS_ORGANISERS_FULL');end if;
  if is_me then
   if exists(select 1 from public.club_members x where x.club_id=club and member_internal.blocked_between(x.actor_id,mine.actor_id) and not member_internal.club_apart(club,x.actor_id)) then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
   perform member_internal.forget_club_notices(club,them);
   update public.club_members x set place='organiser',offered=false,organiser_since=member_internal.club_now(club) where x.club_id=club and x.member_id=them;
  else
   if member_internal.person(them)->>'state'<>'member' then perform member_internal.refuse_club('CLUBS_UNAVAILABLE');end if;
   update public.club_members x set offered=true where x.club_id=club and x.member_id=them;
   if coalesce(m.said_no_at<=now()-interval '7 days',true) then perform member_internal.tell(array[them],mine.member_id,'club_role',club,club);end if;
  end if;
 end if;
 return jsonb_build_object('outcome',case when done then 'done' else 'unchanged' end,'memberId',them,'place',coalesce((select x.place from public.club_members x where x.club_id=club and x.member_id=them
  and not member_internal.blocked_between(x.actor_id,mine.actor_id)),'none'));
end $$;
create function public.write_club(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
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

create function member_internal.club_card(c public.clubs,p_reader uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('clubId',c.club_id,'name',c.name,'area',c.area,'access',c.access,'closed',c.closed_at is not null,'photo',member_internal.item_photos(p_reader,'club',c.club_id)->0,
  'members',(select count(*) from public.club_members m where m.club_id=c.club_id and m.place in ('member','organiser'))) $$;
-- mine is null for a visitor.
create function member_internal.clubs_view(mine public.member_profiles,p jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare view text:=p->>'view';list text:=p->>'list';words text:=member_internal.fold_text(p->>'text');c public.clubs%rowtype;me record;mark record;answer jsonb;
begin
 if view<>'club' then mark:=member_internal.page_after('CLUBS',p->>'after');end if;
 if view in ('club','people') then
  select * into c from public.clubs x where x.club_id=(p->>'clubId')::uuid;
  if not found or not member_internal.club_opens(mine.actor_id,c) then perform member_internal.refuse_club('CLUBS_NOT_FOUND');end if;
  me:=member_internal.club_standing(c,mine.actor_id);
 end if;
 if view='club' then
  answer:=member_internal.club_card(c,mine.actor_id)-'photo'||jsonb_build_object('about',c.about,'photos',member_internal.item_photos(mine.actor_id,'club',c.club_id),'clubVersion',c.version,
   -- Null for somebody who was removed and for a block with an organiser alike.
   'organisers',case when mine.member_id is not null and not me.apart and me.place<>'removed' then (select coalesce(jsonb_agg(member_internal.person(o.member_id) order by o.organiser_since),'[]')
     from public.club_members o where o.club_id=c.club_id and o.place='organiser' and (member_internal.standing(o.member_id)).joined) end,
   'me',case when mine.member_id is not null then jsonb_build_object('memberId',mine.member_id,'place',case me.place when 'removed' then 'none' else me.place end,'since',member_internal.moment(me.since),'can',me.can) end);
 elsif view='clubs' then
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.started_at,x.club_id),'r',member_internal.club_card(x,mine.actor_id)) order by x.started_at desc,x.club_id desc)) into answer
   from (select * from public.clubs o where o.closed_at is null and o.access<>'private' and (o.started_at,o.club_id)<(mark.at,mark.id) and (words is null or (words<>'' and strpos(o.search_words,words)>0))
    and not member_internal.is_hidden('club',o.club_id) order by o.started_at desc,o.club_id desc limit 51) x;
 elsif view='mine' then
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.since,x.club_id),'r',jsonb_build_object('clubId',x.club_id,'club',case when not s.hidden then member_internal.club_card(o,mine.actor_id) end,
    'place',x.place,'since',member_internal.moment(x.since),'can',s.can,'waiting',case when x.place='organiser' then case when s.hidden then 0 else
     (select count(*) from public.club_members w join public.actors a on a.id=w.actor_id and a.disabled_at is null join auth.users u on u.id=a.auth_user_id and u.deleted_at is null
      where w.club_id=x.club_id and w.place='asked') end end)) order by x.since desc,x.club_id desc)) into answer
   from (select * from public.club_members m where m.member_id=mine.member_id and (m.since,m.club_id)<(mark.at,mark.id) and not member_internal.club_apart(m.club_id,m.actor_id) order by m.since desc,m.club_id desc limit 51) x
    join public.clubs o on o.club_id=x.club_id cross join lateral member_internal.club_standing(o,mine.actor_id) s;
 else
  if me.place not in ('member','organiser') then perform member_internal.refuse_club('CLUBS_NOT_MEMBER');end if;
  if list<>'members' and me.place<>'organiser' then perform member_internal.refuse_club('CLUBS_NOT_ORGANISER');end if;
  if not p ? 'after' then mark.at:='-infinity';end if;
  -- Of a list that an organiser fills, a person whose page the reader can't open now has no name. One who asked or came in said who they are.
  with found as (
   select * from (select m.member_id,m.actor_id,m.place,m.since,m.organiser_since,m.offered from public.club_members m where list<>'removed' and m.club_id=c.club_id
     and case list when 'members' then m.place in ('member','organiser') else m.place=list end and (m.since,m.member_id)>(mark.at,mark.id) and (not p ? 'memberId' or m.member_id=(p->>'memberId')::uuid)
     and not member_internal.blocked_between(m.actor_id,mine.actor_id) and (member_internal.standing(m.member_id)).joined order by m.since,m.member_id limit 51) x
   union all
   select * from (select r.member_id,r.actor_id,'removed',r.since,null::timestamptz,false from public.club_removals r cross join lateral member_internal.standing(r.member_id) s where list='removed' and r.club_id=c.club_id
     and (r.since,r.member_id)>(mark.at,mark.id) and (not p ? 'memberId' or r.member_id=(p->>'memberId')::uuid) and not exists(select 1 from public.club_members m where m.club_id=r.club_id and m.actor_id=r.actor_id)
     and s.joined and not s.consent_withdrawn and not member_internal.blocked_between(r.actor_id,mine.actor_id) and not r.late order by r.since,r.member_id limit 51) x)
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(f.since,f.member_id),'r',jsonb_build_object(
    'person',case when list in ('members','asked') or member_internal.profile_access(mine.actor_id,f.member_id) is not null then member_internal.person(f.member_id) else jsonb_build_object('state','hidden','memberId',f.member_id) end,
    'place',case f.place when 'removed' then 'none' else f.place end,'since',member_internal.moment(f.since),'offered',me.place='organiser' and f.offered,
    'can',member_internal.club_person_can(c.closed_at is not null,me.role_since,me.runners,f.actor_id=mine.actor_id,f.place,f.organiser_since,f.offered))) order by f.since,f.member_id)) into answer from found f;
 end if;
 return member_internal.safety_answer(view,answer);
end $$;
-- Only one's own places don't ask for the age answer.
create function public.read_clubs(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;
begin
 if not member_internal.club_query_ok(p_query,array['club','clubs','mine','people']) then perform member_internal.refuse_club('CLUBS_REQUEST_INVALID');end if;
 mine:=member_internal.reader_profile();
 if p_query->>'view'<>'mine' and not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.clubs_view(mine,p_query);
end $$;
create function public.public_clubs(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not member_internal.club_query_ok(p_query,array['club','clubs']) then perform member_internal.refuse_club('CLUBS_REQUEST_INVALID');end if;
 return member_internal.clubs_view(null,p_query)||'{"accountId":null}';
end $$;

alter table public.clubs enable row level security;alter table public.club_members enable row level security;
alter table public.club_removals enable row level security;alter table public.club_endings enable row level security;
revoke all on public.clubs,public.club_members,public.club_removals,public.club_endings from public,anon,authenticated,service_role;
revoke all on sequence public.club_endings_ending_id_seq from public,anon,authenticated,service_role;
revoke all on function member_internal.club_now(uuid),member_internal.club_apart(uuid,uuid,public.member_blocks),member_internal.club_place(uuid,uuid),member_internal.club_opens(uuid,public.clubs),
 member_internal.club_standing(public.clubs,uuid),member_internal.club_person_can(boolean,timestamptz,integer,boolean,text,timestamptz,boolean),member_internal.refuse_club(text),member_internal.forget_club_notices(uuid,uuid),
 member_internal.end_club_place(public.club_members,text,public.member_blocks),member_internal.give_club_place(uuid,uuid,uuid,text),member_internal.shut_club(uuid),member_internal.end_club_places(),
 member_internal.club_command_ok(jsonb),member_internal.club_query_ok(jsonb,text[]),member_internal.act_on_club(public.member_profiles,jsonb),member_internal.club_card(public.clubs,uuid),
 member_internal.clubs_view(public.member_profiles,jsonb),public.write_club(uuid,jsonb),public.read_clubs(jsonb),public.public_clubs(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.write_club(uuid,jsonb),public.read_clubs(jsonb) to authenticated;
grant execute on function public.public_clubs(jsonb) to service_role;
notify pgrst,'reload schema';
