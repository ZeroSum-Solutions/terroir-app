-- 0236: a club's tastings: plan one, say that you come, what is poured, and what people noted. The contract is src/domains/pilot/clubs/events.ts, with its
-- rules in event-rules.ts. Additive: four tables, a trigger on member_blocks and one on member_profiles, three functions for the app. Requires 0235.
-- Replaces write_club of 0235, which ends the seats with the place, item_facts, can_see, could_open and is_party, which learn `club_event` and `event_note`, and
-- lock_item, which locks a tasting by its row, as it does a club; and give_notices of 0233, which writes many notices at once.
--
-- A SEAT is one row for a person and a tasting: going, waiting or kept_out. It counts only beside a place in the club: in a tasting that has started the row of
-- somebody who left stays, for the reports, and opens nothing. kept_out holds for the person and not for the profile. went: kept out after the start, and going then.
-- A COVERED WINE has no shown_at. Only organisers are told which one it is. Every read that starts from a wine leaves it out, for them too.
-- A NOTE that was deleted keeps its row without the words, the stars and the wine, so that Safety still knows whose club it was in.
-- THE ADDRESS is answered by the view `event` alone, and stands in no report, notice or stored answer.
-- LOCKS: as in 0235, with the tasting after its club and a note after its tasting (lock_item each), all before the person (assert_can_act). Whatever ends places
-- or closes clubs takes every tasting that it changes after all the clubs, in order of id. Before its locks a command looks without one: it locks nothing for
-- somebody who can't see the tasting and has nothing of their own in it to take back.
-- TIME: the wall clock and the zone as they were typed, and the two moments they mean. A clock change that comes later moves nothing that is stored.
--
-- Refusals (SQLSTATE, message): 22023 REQUEST_INVALID, 23505 KEY_CONFLICT, 42501 NOT_FOUND, WINE_NOT_FOUND, NOT_MEMBER, NOT_ORGANISER and NOT_GUEST, PT409 STALE,
-- TIME_PAST, TIME_UNCLEAR, SEATS_TAKEN, WINE_HAS_NOTES and UNAVAILABLE, each after EVENTS_, CLUBS_NOT_FOUND, and those of 0199 to 0205.
do $$begin
 if to_regprocedure('member_internal.club_place(uuid,uuid)') is null then
  raise exception using errcode='55000',message='CLUB_EVENTS_REQUIRES_0235';end if;
end $$;

create table public.club_events (
 event_id uuid primary key default gen_random_uuid(),club_id uuid not null references public.clubs(club_id) on delete restrict,
 title text not null check(char_length(title) between 1 and 100),about text check(char_length(about) between 1 and 2000),area text check(char_length(area) between 1 and 80),
 address text check(char_length(address) between 1 and 300),audience text not null check(audience in ('everyone','club')),blind boolean not null,
 starts_local timestamp not null,time_zone text not null check(char_length(time_zone) between 1 and 60),minutes integer not null check(minutes between 15 and 1440),
 starts_at timestamptz not null,ends_at timestamptz not null,seats integer check(seats between 1 and 500),version integer not null default 1 check(version>=1),
 -- changed_by: who last changed the title, the words or the area.
 changed_by uuid not null references public.member_profiles(member_id) on delete restrict,planned_at timestamptz not null default clock_timestamp(),cancelled_at timestamptz,
 check(ends_at=starts_at+minutes*interval '1 minute'));
create index club_events_list_idx on public.club_events(club_id,starts_at,event_id);
create index club_events_changed_by_idx on public.club_events(changed_by);
create table public.event_rsvps (
 event_id uuid not null references public.club_events(event_id) on delete restrict,actor_id uuid not null references public.actors(id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,seat text not null check(seat in ('going','waiting','kept_out')),
 since timestamptz not null,went boolean not null default false check(not went or seat='kept_out'),primary key(event_id,actor_id));
create index event_rsvps_list_idx on public.event_rsvps(event_id,seat,since,member_id);
create index event_rsvps_actor_idx on public.event_rsvps(actor_id);
create index event_rsvps_member_idx on public.event_rsvps(member_id);
create table public.event_wines (
 pour_id uuid primary key default gen_random_uuid(),event_id uuid not null references public.club_events(event_id) on delete restrict,position smallint not null check(position between 1 and 40),
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,edition_id uuid references public.wine_page_editions(edition_id) on delete restrict,shown_at timestamptz);
create index event_wines_list_idx on public.event_wines(event_id,position);
create index event_wines_wine_idx on public.event_wines(wine_id,shown_at desc,pour_id desc);
create index event_wines_edition_idx on public.event_wines(edition_id);
create table public.event_notes (
 note_id uuid primary key default gen_random_uuid(),event_id uuid not null references public.club_events(event_id) on delete restrict,pour_id uuid references public.event_wines(pour_id) on delete restrict,
 actor_id uuid not null references public.actors(id) on delete restrict,member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 words text check(char_length(words) between 1 and 1000),half_stars smallint check(half_stars between 2 and 10),written_at timestamptz not null default clock_timestamp(),deleted_at timestamptz,
 check(case when deleted_at is null then pour_id is not null and num_nonnulls(words,half_stars)>0 else num_nonnulls(pour_id,words,half_stars)=0 end));
create unique index event_notes_one_idx on public.event_notes(pour_id,member_id);
create index event_notes_list_idx on public.event_notes(pour_id,written_at,note_id);
create index event_notes_mine_idx on public.event_notes(actor_id,written_at desc,note_id desc);
create index event_notes_event_idx on public.event_notes(event_id);
create index event_notes_member_idx on public.event_notes(member_id);
insert into public.surface_switches(kind,is_on) values('club_event',false),('event_note',false);
insert into public.write_allowances(action,hourly) values('plan_event',60),('answer_event',60),('event_note',200);

create function member_internal.refuse_event(p_code text) returns void language plpgsql stable set search_path='' as $$ begin raise exception using message=p_code,
 errcode=case when p_code='EVENTS_REQUEST_INVALID' then '22023' when p_code in ('EVENTS_NOT_FOUND','EVENTS_WINE_NOT_FOUND','EVENTS_NOT_MEMBER','EVENTS_NOT_ORGANISER','EVENTS_NOT_GUEST','SAFETY_SUSPENDED') then '42501' else 'PT409' end;end $$;
-- `eventTimeOf`. The offsets a day before and a day after stand on both sides of a clock change. Of the moments they give, none shows this wall clock when the
-- change skips it, and two do when it comes twice.
create function member_internal.event_start(p_local text,p_zone text) returns timestamptz language plpgsql stable security definer set search_path='' as $$
declare wall timestamp;found timestamptz[];
begin
 begin wall:=p_local::timestamp;exception when datetime_field_overflow then null;end;
 if wall is null or not setup_internal.known_time_zone(p_zone) then perform member_internal.refuse_event('EVENTS_REQUEST_INVALID');end if;
 found:=array(select distinct m.at from unnest(array[wall-interval '1 day',wall+interval '1 day']) d(t) cross join lateral (select (wall-((d.t at time zone 'UTC') at time zone p_zone-d.t)) at time zone 'UTC' at) m
  where m.at at time zone p_zone=wall);
 if cardinality(found)<>1 then perform member_internal.refuse_event('EVENTS_TIME_UNCLEAR');end if;
 return found[1];
end $$;
-- One person at a tasting, and what they can do there (`canSeeEvent`, `takesPart`, `eventActions`). p_actor is null for a visitor.
create function member_internal.event_standing(e public.club_events,p_actor uuid,out hidden boolean,out started boolean,out ended boolean,out opens boolean,out place text,out seat text,
 out since timestamptz,out takes_part boolean,out can text[]) language plpgsql stable security definer set search_path='' as $$
declare c public.clubs%rowtype;r public.event_rsvps%rowtype;is_in boolean;runs boolean;
begin
 select * into c from public.clubs x where x.club_id=e.club_id;
 select * into r from public.event_rsvps x where x.event_id=e.event_id and x.actor_id=p_actor;
 hidden:=member_internal.is_hidden('club_event',e.event_id) or member_internal.is_hidden('club',e.club_id);started:=e.starts_at<=clock_timestamp();ended:=e.ends_at<=clock_timestamp();
 place:=(member_internal.club_place(p_actor,e.club_id)).place;is_in:=place in ('member','organiser');runs:=place='organiser';
 seat:=case when is_in and not (runs and r.seat='kept_out') then r.seat end;seat:=coalesce(seat,'none');since:=case when seat<>'none' then r.since end;
 opens:=coalesce(not hidden and member_internal.club_opens(p_actor,c) and (e.audience='everyone' or (is_in and (select v.joined and v.age_confirmed from member_internal.actor_standing(p_actor) v))),false);
 takes_part:=coalesce(not hidden and started and (runs or seat='going'),false);
 can:=array_remove(array[case when is_in and c.closed_at is null and e.cancelled_at is null and not started and (seat='none' or (seat='waiting' and
   coalesce(e.seats>(select count(*) from public.event_rsvps x where x.event_id=e.event_id and x.seat='going'),true))) then 'come' end,
  case when seat in ('going','waiting') then 'stay_away' end,case when e.cancelled_at is null and takes_part then 'note' end,
  case when runs and c.closed_at is null and e.cancelled_at is null and not started then 'edit' end,case when runs and c.closed_at is null and e.cancelled_at is null and not ended then 'cancel' end,
  case when runs and c.closed_at is null and e.cancelled_at is null then 'wines' end],null);
end $$;
-- `canReadNote`, with what stands between two people. p_report looks past that, as a report does. A moderator's hide of the note is asked elsewhere.
create function member_internal.note_opens(p_viewer uuid,n public.event_notes,p_report boolean) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select v.joined and (n.actor_id=p_viewer or (v.age_confirmed and w.shown_at is not null and (member_internal.event_standing(e,p_viewer)).takes_part
   and (p_report or not (member_internal.blocked_between(p_viewer,n.actor_id) or (member_internal.standing(n.member_id)).consent_withdrawn))))
  from public.event_wines w join public.club_events e on e.event_id=w.event_id cross join lateral member_internal.actor_standing(p_viewer) v where w.pour_id=n.pour_id),false) $$;

create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 if p_kind='club' then perform 1 from public.clubs c where c.club_id=p_item for no key update;
 elsif p_kind='club_event' then perform 1 from public.club_events e where e.event_id=p_item for no key update;
 else perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_item:'||p_kind||':'||p_item,202));end if;
end $$;
-- The caller of these holds the club and the tasting. Later than every row of the tasting, also when the clock went back.
create function member_internal.event_now(p_event uuid) returns timestamptz language sql volatile security definer set search_path='' as $$
 select greatest(clock_timestamp(),(select max(r.since) from public.event_rsvps r where r.event_id=p_event)+interval '1 microsecond') $$;
-- Whom a notice about the tasting goes to: everyone who is going or waits.
create function member_internal.event_guests(p_event uuid) returns uuid[] language sql stable security definer set search_path='' as $$
 select array(select r.member_id from public.event_rsvps r join public.club_events e on e.event_id=r.event_id join public.club_members m on m.club_id=e.club_id and m.actor_id=r.actor_id and m.place in ('member','organiser')
  where r.event_id=p_event and r.seat<>'kept_out' and (member_internal.standing(r.member_id)).joined) $$;
-- `seatsToGive`: the free seats go to those who have waited longest. Somebody whose account is turned off keeps their turn. p_asked: whose yes this is.
create function member_internal.give_seats(p_event uuid,p_asked uuid default null) returns void language plpgsql volatile security definer set search_path='' as $$
declare e public.club_events%rowtype;going integer;lucky uuid[];begun timestamptz;
begin
 select * into e from public.club_events x where x.event_id=p_event;
 if e.cancelled_at is not null or e.starts_at<=clock_timestamp() then return;end if;
 select count(*) into going from public.event_rsvps r where r.event_id=p_event and r.seat='going';
 lucky:=array(select r.actor_id from public.event_rsvps r where r.event_id=p_event and r.seat='waiting' and (member_internal.standing(r.member_id)).joined order by r.since
  limit case when e.seats is not null then greatest(e.seats-going,0) end);
 begun:=member_internal.event_now(p_event);
 update public.event_rsvps r set seat='going',since=begun+l.n*interval '1 microsecond' from unnest(lucky) with ordinality l(id,n) where r.event_id=p_event and r.actor_id=l.id;
 perform member_internal.tell(array(select r.member_id from public.event_rsvps r where r.event_id=p_event and r.actor_id=any(lucky) and r.actor_id is distinct from p_asked),null,'event_seat',p_event,p_event);
end $$;
-- 0233's, which wrote them one at a time. Of more than 500 in a commit, those by nobody are now written in one go: a club that closes can cancel many tastings
-- of many people, and everybody else's notices wait for it. Those of a kind that the commit also takes back from the same person keep their turn.
create or replace function member_internal.give_notices() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare c member_internal.coming_notices%rowtype;
begin
 if not exists(select 1 from member_internal.coming_notices x where x.n=new.n) then return null;end if;
 perform member_internal.lock_notices(array(select x.to_id from member_internal.coming_notices x));
 if (select count(*) from member_internal.coming_notices)>500 then
  with these as (delete from member_internal.coming_notices x where x.by_id is null and not exists(select 1 from member_internal.coming_notices y where y.forget and y.to_id=x.to_id and y.kind=x.kind) returning x.*),
   once as (select distinct on(t.to_id,t.kind,t.about_id) t.* from these t order by t.to_id,t.kind,t.about_id,t.n desc)
  insert into public.notices as n(to_id,kind,about_id,opens_id,at) select o.to_id,o.kind,o.about_id,o.opens_id,
    greatest(clock_timestamp(),(select max(x.at) from public.notices x where x.to_id=o.to_id and not x.taken_back),member_internal.notices_seen_to(o.to_id))+row_number() over(partition by o.to_id order by o.n)*interval '1 microsecond'
   from once o join public.member_profiles p on p.member_id=o.to_id and p.closed_at is null
  on conflict on constraint notices_once_key do update set taken_back=false,
   at=(select case when r.again='always' or (r.again='hourly' and excluded.at>=n.at+interval '1 hour') then excluded.at else n.at end from member_internal.notice_rule(excluded.kind) r);
 end if;
 for c in select * from member_internal.coming_notices x order by x.n loop
  if c.forget then perform member_internal.forget_notice(c.to_id,c.by_id,c.kind,c.about_id);
  else perform member_internal.notify(c.to_id,c.by_id,c.kind,c.about_id,c.opens_id);end if;
 end loop;
 delete from member_internal.coming_notices where true;
 return null;
end $$;
-- Shows the covered wines of a tasting that has started, once no organiser can.
create function member_internal.uncover_wines(p_event uuid) returns void language sql volatile security definer set search_path='' as $$
 update public.event_wines w set shown_at=clock_timestamp() from public.club_events e where e.event_id=p_event and w.event_id=p_event and w.shown_at is null and e.starts_at<=clock_timestamp() $$;
create function member_internal.call_off(p_event uuid) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 update public.club_events e set cancelled_at=clock_timestamp(),version=e.version+1 where e.event_id=p_event;
 perform member_internal.uncover_wines(p_event);
 perform member_internal.tell(member_internal.event_guests(p_event),null,'event_cancelled',p_event,p_event);
end $$;
-- After places ended or clubs closed: the seats of p_actors without a place in tastings that haven't started, and with p_closing, for a profile that closes,
-- all but what keeps them out. p_clubs have closed: their tastings are cancelled, or show their wines.
create function member_internal.settle_events(p_actors uuid[],p_clubs uuid[],p_closing boolean default false) returns void language plpgsql volatile security definer set search_path='' as $$
declare e public.club_events%rowtype;ids uuid[];freed integer;
begin
 ids:=array(select r.event_id from public.event_rsvps r join public.club_events x on x.event_id=r.event_id where r.actor_id=any(p_actors) and (p_closing or (r.seat<>'kept_out' and x.starts_at>clock_timestamp()
    and not exists(select 1 from public.club_members m where m.club_id=x.club_id and m.actor_id=r.actor_id and m.place in ('member','organiser'))))
  union select x.event_id from public.club_events x where x.club_id=any(p_clubs) and ((x.cancelled_at is null and x.ends_at>clock_timestamp())
   or exists(select 1 from public.event_wines w where w.event_id=x.event_id and w.shown_at is null)) order by 1);
 perform member_internal.lock_item('club_event',x) from unnest(ids) x;
 for e in select x.* from public.club_events x where x.event_id=any(ids) order by x.event_id loop
  -- First, so that nobody gets a seat in what is cancelled in the same go.
  if e.club_id=any(p_clubs) then
   if e.cancelled_at is null and e.ends_at>clock_timestamp() then perform member_internal.call_off(e.event_id);else perform member_internal.uncover_wines(e.event_id);end if;
  end if;
  delete from public.event_rsvps r where r.event_id=e.event_id and r.actor_id=any(p_actors) and r.seat<>'kept_out' and (p_closing or (e.starts_at>clock_timestamp()
   and not exists(select 1 from public.club_members m where m.club_id=e.club_id and m.actor_id=r.actor_id and m.place in ('member','organiser'))));
  get diagnostics freed=row_count;
  if p_closing then update public.event_rsvps r set went=false where r.event_id=e.event_id and r.actor_id=any(p_actors) and r.went;end if;
  if freed>0 then perform member_internal.give_seats(e.event_id);end if;
 end loop;
end $$;
create function member_internal.end_club_seats() returns trigger language plpgsql volatile security definer set search_path='' as $$
begin
 if tg_table_name='member_blocks' then perform member_internal.settle_events(array[new.blocker_actor_id,new.blocked_actor_id],'{}');
 -- Of the clubs that this profile was in, those that closed with it, a moment ago.
 else perform member_internal.settle_events(array[new.actor_id],array(select e.club_id from public.club_endings e join public.clubs c on c.club_id=e.club_id where e.actor_id=new.actor_id and c.closed_at>=now()),true);end if;
 return null;
end $$;
-- Right after the triggers that end the places, by their names.
create trigger member_blocks_end_club_seats_trg after insert on public.member_blocks for each row execute function member_internal.end_club_seats();
create trigger member_profiles_end_club_seats_trg after update of closed_at on public.member_profiles for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_club_seats();
-- 0235's, and the seats.
create or replace function public.write_club(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare what text:=p_command->>'kind';answer text:='club_'||(p_command->>'kind');mine public.member_profiles%rowtype;prior jsonb;did jsonb;
begin
 if p_operation_key is null or answer not in ('club_start_club','club_save_club','club_close_club','club_join_club','club_leave_club','club_admit_person','club_remove_person','club_set_role')
  or not member_internal.club_command_ok(p_command) then perform member_internal.refuse_club('CLUBS_REQUEST_INVALID');end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('CLUBS',mine.actor_id,answer,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 perform member_internal.hold_profile(mine.member_id);
 did:=member_internal.act_on_club(mine,p_command);
 if did->>'outcome'='done' and what in ('leave_club','remove_person','close_club') then
  perform member_internal.settle_events(array(select p.actor_id from public.member_profiles p where what<>'close_club' and p.member_id=coalesce((p_command->>'memberId')::uuid,mine.member_id)),
   array(select (p_command->>'clubId')::uuid where what='close_club'));end if;
 return member_internal.remember(mine.actor_id,answer,p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',what,'clubId',p_command->'clubId')||did);
end $$;

-- The four functions that know each kind. A tasting is shared, as its club is, by whoever changed its words last. A note is its writer's.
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
 from public.clubs c join public.member_profiles a on a.member_id=c.changed_by where p_kind='club' and c.club_id=p_item
 union all
 select a.member_id,a.actor_id,true,false,e.planned_at,concat_ws(E'\n',e.title,e.area,e.about),'[]'::jsonb
 from public.club_events e join public.member_profiles a on a.member_id=e.changed_by where p_kind='club_event' and e.event_id=p_item
 union all
 select n.member_id,n.actor_id,false,n.deleted_at is not null,n.written_at,coalesce(n.words,''),'[]'::jsonb from public.event_notes n where p_kind='event_note' and n.note_id=p_item $$;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 -- Everyone. While a moderator hides it, the team that runs it alone, without those who are suspended.
 if p_kind='producer_page' then return exists(select 1 from public.producer_pages g where g.page_id=p_item)
  and (not member_internal.is_hidden('producer_page',p_item) or exists(select 1 from public.member_profiles p where p.actor_id=p_viewer and p.closed_at is null and member_internal.page_role(p.member_id,p_item) is not null and not member_internal.is_suspended(p_viewer)));end if;
 if p_kind='club' then return coalesce((select member_internal.club_opens(p_viewer,c) from public.clubs c where c.club_id=p_item),false);end if;
 if p_kind='club_event' then return coalesce((select (member_internal.event_standing(e,p_viewer)).opens from public.club_events e where e.event_id=p_item),false);end if;
 if p_kind='event_note' then return not member_internal.is_hidden('event_note',p_item) and coalesce((select member_internal.note_opens(p_viewer,n,false) from public.event_notes n where n.note_id=p_item),false);end if;
 return member_internal.can_see_but_pages(p_viewer,p_kind,p_item);
end $$;
-- `canReportClub`, `canReportEvent` and `canReportNote`: also for 30 days after somebody else ended the person's place, until their profile closes. An invite
-- opened the club and a tasting for everyone. A note opened for who took part, so there the place ended after the start, and the seat is the one the row holds.
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare e public.club_events%rowtype;n public.event_notes%rowtype;me record;club uuid;lost public.club_endings[];
begin
 if p_kind='producer_page' then return member_internal.can_see(p_actor,p_kind,p_item);end if;
 if p_kind not in ('club','club_event','event_note') then return member_internal.could_open_but_pages(p_actor,p_kind,p_item);end if;
 if p_kind='event_note' then select * into n from public.event_notes x where x.note_id=p_item;end if;
 if p_kind<>'club' then select * into e from public.club_events x where x.event_id=coalesce(n.event_id,p_item);end if;
 club:=case p_kind when 'club' then p_item else e.club_id end;
 if not exists(select 1 from public.clubs c cross join member_internal.actor_standing(p_actor) v where c.club_id=club and v.joined and v.age_confirmed) or member_internal.is_hidden('club',club) then return false;end if;
 lost:=array(select x from public.club_endings x join public.member_profiles p on p.member_id=x.member_id and p.closed_at is null
  where x.club_id=club and x.actor_id=p_actor and x.place<>'asked' and x.ended_by='other' and not x.came_back and x.ended_at>now()-interval '30 days');
 if p_kind='club' then return lost<>'{}' or member_internal.can_see(p_actor,'club',club);end if;
 me:=member_internal.event_standing(e,p_actor);
 if me.hidden then return false;end if;
 if p_kind='club_event' then return me.opens or exists(select 1 from unnest(lost) x where x.place<>'invited' or e.audience='everyone');end if;
 return member_internal.note_opens(p_actor,n,true) or (me.started and exists(select 1 from public.event_wines w where w.pour_id=n.pour_id and w.shown_at is not null)
  and (exists(select 1 from unnest(lost) x where x.ended_at>=e.starts_at and (x.place='organiser' or (x.place='member' and exists(select 1 from public.event_rsvps r where r.event_id=e.event_id and r.actor_id=p_actor and r.seat='going'))))
   or exists(select 1 from public.event_rsvps r where r.event_id=e.event_id and r.actor_id=p_actor and r.went and r.since>now()-interval '30 days')));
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

create function member_internal.event_command_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 with d as (select array['title','about','audience','blind','startsLocal','timeZone','minutes','area','address','seats'] details)
 select coalesce(case p->>'kind' when 'plan_event' then member_internal.keys_are(p,array['kind','clubId']||d.details)
   when 'save_event' then member_internal.keys_are(p,array['kind','eventId','expectedVersion']||d.details) when 'cancel_event' then member_internal.keys_are(p,array['kind','eventId'])
   when 'answer_event' then member_internal.keys_are(p,array['kind','eventId','coming']) and jsonb_typeof(p->'coming')='boolean'
   when 'keep_out' then member_internal.keys_are(p,array['kind','eventId','memberId','out']) and member_internal.id_ok(p->'memberId') and jsonb_typeof(p->'out')='boolean'
   when 'save_wines' then member_internal.keys_are(p,array['kind','eventId','expectedVersion','wines']) and jsonb_typeof(p->'wines')='array' and jsonb_array_length(p->'wines')<=40
    and (select coalesce(bool_and(case when x ? 'pourId' then member_internal.keys_are(x,array['pourId']) and member_internal.id_ok(x->'pourId')
      else member_internal.keys_are(x,array['wine']) and member_internal.keys_are(x->'wine',array['wineId','editionId']) and member_internal.id_ok(x#>'{wine,wineId}') and (x#>'{wine,editionId}'='null' or member_internal.id_ok(x#>'{wine,editionId}')) end),true)
     and count(x->'pourId')=count(distinct x->'pourId') from jsonb_array_elements(p->'wines') x)
   when 'show_wines' then member_internal.keys_are(p,array['kind','eventId','pourIds']) and jsonb_typeof(p->'pourIds')='array' and jsonb_array_length(p->'pourIds')<=40
    and (select bool_and(member_internal.id_ok(x)) and count(*)=count(distinct x) from jsonb_array_elements(p->'pourIds') x)
   when 'save_note' then member_internal.keys_are(p,array['kind','eventId','pourId','words','halfStars']) and member_internal.id_ok(p->'pourId') and (p->'words'='null' or member_internal.producer_words_ok(p->'words',1000,false))
    and (p->'halfStars')::text ~ '^([2-9]|10|null)$' and not (p->'words'='null' and p->'halfStars'='null')
   when 'delete_note' then member_internal.keys_are(p,array['kind','noteId']) and member_internal.id_ok(p->'noteId') end
  and (not p ? 'clubId' or member_internal.id_ok(p->'clubId')) and (not p ? 'eventId' or member_internal.id_ok(p->'eventId')) and (not p ? 'expectedVersion' or member_internal.version_ok(p->'expectedVersion'))
  and (not p ? 'title' or (member_internal.producer_words_ok(p->'title',100,true) and (p->'about'='null' or member_internal.producer_words_ok(p->'about',2000,false))
   and (p->'area'='null' or member_internal.producer_words_ok(p->'area',80,true)) and (p->'address'='null' or member_internal.producer_words_ok(p->'address',300,false))
   and p->'audience' in ('"everyone"','"club"') and jsonb_typeof(p->'blind')='boolean' and (p->'startsLocal')::text ~ '^"20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]"$'
   and (p->'timeZone')::text ~ '^"(?!Etc/)[A-Z][A-Za-z_]+(/[A-Za-z0-9_+-]+){1,2}"$' and char_length(p->>'timeZone')<=60 and case when (p->'minutes')::text ~ '^[1-9][0-9]{1,3}$' then (p->>'minutes')::integer between 15 and 1440 end
   and case when (p->'seats')::text ~ '^[1-9][0-9]{0,2}$' then (p->>'seats')::integer<=500 else p->'seats'='null' end)),false) from d $$;
create function member_internal.event_query_ok(p jsonb,p_views text[]) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p)='object' and p->>'view'=any(p_views) and case p->>'view' when 'event' then member_internal.keys_are(p,array['view','eventId'])
   when 'club_events' then member_internal.keys_are(p-'after',array['view','clubId','when']) when 'my_events' then member_internal.keys_are(p-'after',array['view','when'])
   when 'wine_events' then member_internal.keys_are(p-array['edition','after'],array['view','wine']) and member_internal.id_ok(p->'wine') and (not p ? 'edition' or member_internal.id_ok(p->'edition'))
   when 'guests' then member_internal.keys_are(p-'after',array['view','eventId','list']) and p->'list' in ('"going"','"waiting"','"kept_out"')
   when 'notes' then member_internal.keys_are(p-'after',array['view','eventId','pourId']) and member_internal.id_ok(p->'pourId') when 'my_notes' then p-array['view','after']='{}' end
  and (not p ? 'when' or p->'when' in ('"coming"','"past"')) and (not p ? 'clubId' or member_internal.id_ok(p->'clubId')) and (not p ? 'eventId' or member_internal.id_ok(p->'eventId'))
  and (not p ? 'after' or jsonb_typeof(p->'after')='string'),false) $$;

-- Every command but its key. What its answer adds to the kind, the key and the ids that the command named.
create function member_internal.act_on_event(mine public.member_profiles,p jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare what text:=p->>'kind';event uuid:=(p->>'eventId')::uuid;club uuid:=(p->>'clubId')::uuid;them uuid:=(p->>'memberId')::uuid;note uuid:=(p->>'noteId')::uuid;begins timestamptz;there boolean;
 adds text:=case when p->>'kind' in ('plan_event','save_event','save_wines','show_wines') then 'plan_event' when p->'coming'='true' then 'answer_event' when p->>'kind'='save_note' then 'event_note' end;
 -- back: an organiser only takes something back, and may do so in a tasting that a moderator hid.
 back boolean:=p->>'kind'='cancel_event' or coalesce(p->'out'='true',false);done boolean:=true;said boolean;moved boolean;him public.member_profiles%rowtype;his text;
 c public.clubs%rowtype;e public.club_events%rowtype;r public.event_rsvps%rowtype;n public.event_notes%rowtype;me record;
begin
 if what='plan_event' then
  there:=member_internal.can_see(mine.actor_id,'club',club);
  if there then perform member_internal.lock_item('club',club);end if;
  perform member_internal.assert_can_act(mine.actor_id,adds,'club_event');
  select * into c from public.clubs x where x.club_id=club;
  if not there or not member_internal.club_opens(mine.actor_id,c) then perform member_internal.refuse_club('CLUBS_NOT_FOUND');end if;
  if (member_internal.club_place(mine.actor_id,club)).place<>'organiser' then perform member_internal.refuse_event('EVENTS_NOT_ORGANISER');end if;
  if c.closed_at is not null then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
 else
  if what='delete_note' then select x.event_id into event from public.event_notes x where x.note_id=note and x.actor_id=mine.actor_id and x.deleted_at is null;end if;
  select * into e from public.club_events x where x.event_id=event;
  me:=member_internal.event_standing(e,mine.actor_id);
  there:=e.event_id is not null and case when what='delete_note' then true when p->'coming'='false' then me.seat in ('going','waiting') else me.opens or (back and me.place='organiser') end;
  if there then
   if them<>mine.member_id then perform member_internal.lock_pair(mine.actor_id,them);end if;
   perform member_internal.lock_item('club',e.club_id);perform member_internal.lock_item('club_event',event);
   if what='save_note' then select x.note_id into note from public.event_notes x where x.event_id=event and x.pour_id=(p->>'pourId')::uuid and x.member_id=mine.member_id;end if;
   if note is not null then perform member_internal.lock_item('event_note',note);end if;
  end if;
  if adds is not null then perform member_internal.assert_can_act(mine.actor_id,adds,case adds when 'event_note' then 'event_note' else 'club_event' end);end if;
  -- All of it again, now that nothing of the tasting can change.
  if there then
   select * into e from public.club_events x where x.event_id=event;select * into c from public.clubs x where x.club_id=e.club_id;
   select * into n from public.event_notes x where x.note_id=note and x.actor_id=mine.actor_id and x.deleted_at is null;
   me:=member_internal.event_standing(e,mine.actor_id);
  end if;
  -- The same for any id, real or not.
  if what='delete_note' then
   update public.event_notes x set pour_id=null,words=null,half_stars=null,deleted_at=clock_timestamp() where x.note_id=n.note_id;
   return jsonb_build_object('outcome',case when found then 'done' else 'unchanged' end);
  end if;
  if p->'coming'='false' then
   if not there or me.seat not in ('going','waiting') then return '{"seat":"none","outcome":"unchanged"}';end if;
   delete from public.event_rsvps x where x.event_id=event and x.actor_id=mine.actor_id;
   perform member_internal.give_seats(event);
   return '{"seat":"none","outcome":"done"}';
  end if;
  if not there or not (me.opens or (back and me.place='organiser')) then perform member_internal.refuse_event('EVENTS_NOT_FOUND');end if;
  if what='answer_event' then
   if me.place not in ('member','organiser') then perform member_internal.refuse_event('EVENTS_NOT_MEMBER');end if;
   -- A seat may have been free since somebody's account was turned off.
   if me.seat='waiting' then perform member_internal.give_seats(event,mine.actor_id);
   elsif me.seat<>'going' then
    if not 'come'=any(me.can) then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
    insert into public.event_rsvps as x(event_id,actor_id,member_id,seat,since) values(event,mine.actor_id,mine.member_id,'waiting',member_internal.event_now(event))
     on conflict (event_id,actor_id) do update set member_id=excluded.member_id,seat=excluded.seat,since=excluded.since,went=false;
    perform member_internal.give_seats(event,mine.actor_id);
   end if;
   select * into r from public.event_rsvps x where x.event_id=event and x.actor_id=mine.actor_id;
   return jsonb_build_object('seat',r.seat,'outcome',case when r.seat=me.seat then 'unchanged' else 'done' end);
  end if;
  if what='save_note' then
   if me.place<>'organiser' and me.seat<>'going' then perform member_internal.refuse_event('EVENTS_NOT_GUEST');end if;
   if n.note_id is not null and (n.words,n.half_stars) is not distinct from (p->>'words',(p->>'halfStars')::smallint) then return jsonb_build_object('noteId',note,'outcome','unchanged');end if;
   if not 'note'=any(me.can) then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
   if not exists(select 1 from public.event_wines w where w.event_id=event and w.pour_id=(p->>'pourId')::uuid) then perform member_internal.refuse_event('EVENTS_WINE_NOT_FOUND');end if;
   insert into public.event_notes as x(event_id,pour_id,actor_id,member_id,words,half_stars) values(event,(p->>'pourId')::uuid,mine.actor_id,mine.member_id,p->>'words',(p->>'halfStars')::smallint)
    on conflict (pour_id,member_id) do update set words=excluded.words,half_stars=excluded.half_stars returning x.note_id into note;
   return jsonb_build_object('noteId',note,'outcome','done');
  end if;
  if me.place<>'organiser' then perform member_internal.refuse_event('EVENTS_NOT_ORGANISER');end if;
  if what='keep_out' then
   select * into him from public.member_profiles x where x.member_id=them;
   -- The same whoever came back since: the id of a closed profile tells nothing of a new one.
   if him.member_id is null or him.closed_at is not null then
    if back then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
    return '{"outcome":"unchanged"}';
   end if;
   select * into r from public.event_rsvps x where x.event_id=event and x.actor_id=him.actor_id;
   his:=(select m.place from public.club_members m where m.club_id=e.club_id and m.actor_id=him.actor_id);
   if back then
    if r.seat='kept_out' and r.member_id=them and his is distinct from 'organiser' then return '{"outcome":"unchanged"}';end if;
    if c.closed_at is not null or his is distinct from 'member' then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
    if r.seat in ('going','waiting') and member_internal.is_suspended(mine.actor_id) then perform member_internal.refuse_event('SAFETY_SUSPENDED');end if;
    insert into public.event_rsvps as x(event_id,actor_id,member_id,seat,since,went) values(event,him.actor_id,them,'kept_out',member_internal.event_now(event),coalesce(r.seat='going' and me.started,false))
     on conflict (event_id,actor_id) do update set member_id=excluded.member_id,seat=excluded.seat,since=excluded.since,went=excluded.went;
   else
    if r.seat is distinct from 'kept_out' then return '{"outcome":"unchanged"}';end if;
    -- Kept out under an earlier profile. Nothing tells that it is the same person.
    done:=r.member_id=them;
    if done and c.closed_at is not null then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
    if r.went then update public.event_rsvps x set seat='going',since=member_internal.event_now(event),went=false where x.event_id=event and x.actor_id=him.actor_id;
    else delete from public.event_rsvps x where x.event_id=event and x.actor_id=him.actor_id;end if;
   end if;
   perform member_internal.give_seats(event);
   return jsonb_build_object('outcome',case when done then 'done' else 'unchanged' end);
  end if;
  if e.version<>(p->>'expectedVersion')::integer then perform member_internal.refuse_event('EVENTS_STALE');end if;
 end if;
 if what in ('plan_event','save_event') then
  said:=(e.title,e.about,e.area) is distinct from (p->>'title',p->>'about',p->>'area');
  moved:=(to_char(e.starts_local,'YYYY-MM-DD"T"HH24:MI'),e.time_zone,e.minutes,e.area,e.address) is distinct from (p->>'startsLocal',p->>'timeZone',(p->>'minutes')::integer,p->>'area',p->>'address')
   -- The zone's clocks have changed by a later law, and the stored moment hasn't followed.
   or e.starts_local<>e.starts_at at time zone e.time_zone;
  if what='save_event' then
   if not said and not moved and (e.audience,e.blind,e.seats) is not distinct from (p->>'audience',(p->>'blind')::boolean,(p->>'seats')::integer) then return jsonb_build_object('eventVersion',e.version,'outcome','unchanged');end if;
   if not 'edit'=any(me.can) then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
  end if;
  begins:=member_internal.event_start(p->>'startsLocal',p->>'timeZone');
  if begins<=clock_timestamp() then perform member_internal.refuse_event('EVENTS_TIME_PAST');end if;
  if what='plan_event' then
   insert into public.club_events(club_id,title,about,area,address,audience,blind,starts_local,time_zone,minutes,starts_at,ends_at,seats,changed_by)
    values(club,p->>'title',p->>'about',p->>'area',p->>'address',p->>'audience',(p->>'blind')::boolean,(p->>'startsLocal')::timestamp,p->>'timeZone',(p->>'minutes')::integer,begins,begins+(p->>'minutes')::integer*interval '1 minute',
     (p->>'seats')::integer,mine.member_id) returning event_id into event;
   return jsonb_build_object('eventId',event,'eventVersion',1,'outcome','done');
  end if;
  if (p->>'seats')::integer<(select count(*) from public.event_rsvps x where x.event_id=event and x.seat='going') then perform member_internal.refuse_event('EVENTS_SEATS_TAKEN');end if;
  update public.club_events x set title=p->>'title',about=p->>'about',area=p->>'area',address=p->>'address',audience=p->>'audience',blind=(p->>'blind')::boolean,starts_local=(p->>'startsLocal')::timestamp,time_zone=p->>'timeZone',
   minutes=(p->>'minutes')::integer,starts_at=begins,ends_at=begins+(p->>'minutes')::integer*interval '1 minute',seats=(p->>'seats')::integer,changed_by=case when said then mine.member_id else x.changed_by end,version=x.version+1 where x.event_id=event;
  if moved then perform member_internal.tell(member_internal.event_guests(event),null,'event_moved',event,event);end if;
  perform member_internal.give_seats(event);
 elsif what='cancel_event' then
  if e.cancelled_at is not null then return jsonb_build_object('eventVersion',e.version,'outcome','unchanged');end if;
  if me.ended then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
  if member_internal.is_suspended(mine.actor_id) and exists(select 1 from public.club_members o where o.club_id=e.club_id and o.place='organiser' and o.actor_id<>mine.actor_id and (member_internal.standing(o.member_id)).joined) then
   perform member_internal.refuse_event('SAFETY_SUSPENDED');end if;
  perform member_internal.call_off(event);
 elsif what='show_wines' then
  if exists(select 1 from jsonb_array_elements_text(p->'pourIds') x where not exists(select 1 from public.event_wines w where w.event_id=event and w.pour_id=x::uuid)) then perform member_internal.refuse_event('EVENTS_STALE');end if;
  if not exists(select 1 from public.event_wines w where w.event_id=event and w.shown_at is null and p->'pourIds' ? w.pour_id::text) then return jsonb_build_object('eventVersion',e.version,'outcome','unchanged');end if;
  if not 'wines'=any(me.can) then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
  update public.event_wines w set shown_at=clock_timestamp() where w.event_id=event and w.shown_at is null and p->'pourIds' ? w.pour_id::text;
  update public.club_events x set version=x.version+1 where x.event_id=event;
 else
  if exists(select 1 from jsonb_array_elements(p->'wines') x where x ? 'pourId' and not exists(select 1 from public.event_wines w where w.event_id=event and w.pour_id=(x->>'pourId')::uuid)) then perform member_internal.refuse_event('EVENTS_REQUEST_INVALID');end if;
  if p->'wines'=(select coalesce(jsonb_agg(jsonb_build_object('pourId',w.pour_id) order by w.position),'[]') from public.event_wines w where w.event_id=event) then return jsonb_build_object('eventVersion',e.version,'outcome','unchanged');end if;
  if not 'wines'=any(me.can) then perform member_internal.refuse_event('EVENTS_UNAVAILABLE');end if;
  if exists(select 1 from public.event_notes x where x.event_id=event and x.deleted_at is null and not p->'wines' @> jsonb_build_array(jsonb_build_object('pourId',x.pour_id))) then perform member_internal.refuse_event('EVENTS_WINE_HAS_NOTES');end if;
  delete from public.event_wines w where w.event_id=event and not p->'wines' @> jsonb_build_array(jsonb_build_object('pourId',w.pour_id));
  update public.event_wines w set position=x.n from jsonb_array_elements(p->'wines') with ordinality x(one,n) where w.event_id=event and w.pour_id=(x.one->>'pourId')::uuid;
  insert into public.event_wines(event_id,position,wine_id,edition_id,shown_at) select event,x.n,w.wine_id,w.edition_id,case when not e.blind then clock_timestamp() end
   from jsonb_array_elements(p->'wines') with ordinality x(one,n) cross join lateral member_internal.wine_now((x.one#>>'{wine,wineId}')::uuid,(x.one#>>'{wine,editionId}')::uuid) w where x.one ? 'wine';
  if (select count(*) from public.event_wines w where w.event_id=event)<>jsonb_array_length(p->'wines') then perform member_internal.refuse_event('EVENTS_WINE_NOT_FOUND');end if;
  update public.club_events x set version=x.version+1 where x.event_id=event;
 end if;
 return jsonb_build_object('eventVersion',e.version+1,'outcome','done');
end $$;
create function public.write_club_event(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare answer text:='event_'||(p_command->>'kind');mine public.member_profiles%rowtype;prior jsonb;
begin
 if p_operation_key is null or answer not in ('event_plan_event','event_save_event','event_cancel_event','event_answer_event','event_keep_out','event_save_wines','event_show_wines','event_save_note','event_delete_note')
  or not member_internal.event_command_ok(p_command) then perform member_internal.refuse_event('EVENTS_REQUEST_INVALID');end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('EVENTS',mine.actor_id,answer,p_operation_key,p_command);
 if prior is not null then return prior;end if;
 perform member_internal.hold_profile(mine.member_id);
 return member_internal.remember(mine.actor_id,answer,p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key)
  ||(select jsonb_object_agg(k,v) from jsonb_each(p_command) x(k,v) where k in ('kind','eventId','memberId','out','pourId','noteId'))||member_internal.act_on_event(mine,p_command));
end $$;

create function member_internal.event_time(e public.club_events) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('startsAt',member_internal.moment(e.starts_at),'startsLocal',to_char(e.starts_local,'YYYY-MM-DD"T"HH24:MI'),'timeZone',e.time_zone,'endsAt',member_internal.moment(e.ends_at),
  'endsLocal',to_char(e.ends_at at time zone e.time_zone,'YYYY-MM-DD"T"HH24:MI')) $$;
create function member_internal.event_card(e public.club_events) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('eventId',e.event_id,'clubId',e.club_id,'clubName',c.name,'title',e.title,'state',case when e.cancelled_at is null then 'planned' else 'cancelled' end,'time',member_internal.event_time(e),
  'audience',e.audience,'area',e.area,'seats',e.seats,'going',n.going,'waiting',n.waiting)
 from public.clubs c cross join lateral (select count(*) filter(where r.seat='going') going,count(*) filter(where r.seat='waiting') waiting from public.event_rsvps r
  join public.club_members m on m.club_id=c.club_id and m.actor_id=r.actor_id and m.place in ('member','organiser') where r.event_id=e.event_id) n where c.club_id=e.club_id $$;
-- mine is null for a visitor.
create function member_internal.events_view(mine public.member_profiles,p jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare view text:=p->>'view';list text:=p->>'list';past boolean:=coalesce(p->>'when'='past',false);c public.clubs%rowtype;e public.club_events%rowtype;w public.event_wines%rowtype;
 me record;mark record;ids uuid[];is_in boolean;answer jsonb;
begin
 if view<>'event' then
  mark:=member_internal.page_after('EVENTS',p->>'after');
  if not p ? 'after' and (view in ('guests','notes') or p->>'when'='coming') then mark.at:='-infinity';end if;
 end if;
 if p ? 'eventId' then
  select * into e from public.club_events x where x.event_id=(p->>'eventId')::uuid;
  me:=member_internal.event_standing(e,mine.actor_id);
  if not me.opens then perform member_internal.refuse_event('EVENTS_NOT_FOUND');end if;
  select * into c from public.clubs x where x.club_id=e.club_id;
 end if;
 if view='event' then
  answer:=member_internal.event_card(e)||jsonb_build_object('about',e.about,'blind',e.blind,'eventVersion',e.version,
   'address',case when e.cancelled_at is null and (me.place='organiser' or (me.seat='going' and not me.ended)) then e.address end,
   'wines',(select coalesce(jsonb_agg(jsonb_build_object('pourId',x.pour_id,'shownAt',member_internal.moment(x.shown_at),
     'wine',case when x.shown_at is not null or me.place='organiser' then member_internal.name_wine(x.wine_id,x.edition_id) end) order by x.position),'[]') from public.event_wines x where x.event_id=e.event_id),
   'me',case when mine.member_id is not null then jsonb_build_object('memberId',mine.member_id,'place',case me.place when 'removed' then 'none' else me.place end,
    'seat',case when me.seat in ('going','waiting') then me.seat else 'none' end,'since',case when me.seat in ('going','waiting') then member_internal.moment(me.since) end,'can',me.can) end);
 elsif view in ('club_events','my_events') then
  if view='club_events' then
   select * into c from public.clubs x where x.club_id=(p->>'clubId')::uuid;
   if not found or not member_internal.club_opens(mine.actor_id,c) then perform member_internal.refuse_club('CLUBS_NOT_FOUND');end if;
   is_in:=(member_internal.club_place(mine.actor_id,c.club_id)).place in ('member','organiser');
   ids:=array(select x.event_id from public.club_events x where x.club_id=c.club_id and (is_in or x.audience='everyone'));
  else ids:=array(select x.event_id from public.event_rsvps x where x.actor_id=mine.actor_id union select x.event_id from public.event_notes x where x.actor_id=mine.actor_id and x.deleted_at is null);end if;
  -- One person's rows or one club's, sorted first, so that each is asked only until the page is full.
  with found as (select o.e,o.n,s.seat from (select x e,row_number() over(order by x.starts_at,x.event_id)*case when past then -1 else 1 end n from public.club_events x
    where x.event_id=any(ids) and (x.ends_at<=clock_timestamp())=past and case when past then (x.starts_at,x.event_id)<(mark.at,mark.id) else (x.starts_at,x.event_id)>(mark.at,mark.id) end order by 2 offset 0) o
   cross join lateral member_internal.event_standing(o.e,mine.actor_id) s where s.opens and (view='club_events' or s.seat in ('going','waiting')
    or exists(select 1 from public.event_notes t where t.event_id=(o.e).event_id and t.actor_id=mine.actor_id and t.deleted_at is null)) order by o.n limit 51)
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark((f.e).starts_at,(f.e).event_id),'r',case when view='club_events' then member_internal.event_card(f.e)
    else jsonb_build_object('event',member_internal.event_card(f.e),'seat',case when f.seat in ('going','waiting') then f.seat else 'none' end) end) order by f.n)) into answer from found f;
 elsif view='wine_events' then
  -- The clubs are asked first in one go, only to pass over the many that this reader can't open.
  with found as (select o.w,o.e,n.wine from (select x w,t e from public.event_wines x join public.club_events t on t.event_id=x.event_id join public.clubs k on k.club_id=t.club_id
     where x.wine_id=any(member_internal.wine_ids((p->>'wine')::uuid)) and (not p ? 'edition' or x.edition_id=any(member_internal.wine_edition_ids((p->>'edition')::uuid))) and x.shown_at is not null and t.cancelled_at is null
      and (x.shown_at,x.pour_id)<(mark.at,mark.id) and ((t.audience='everyone' and k.access<>'private' and k.closed_at is null) or exists(select 1 from public.club_members m where m.club_id=k.club_id and m.actor_id=mine.actor_id))
     order by x.shown_at desc,x.pour_id desc offset 0) o cross join lateral (select member_internal.name_wine((o.w).wine_id,(o.w).edition_id) wine) n
   where n.wine is not null and (member_internal.event_standing(o.e,mine.actor_id)).opens limit 51)
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark((f.w).shown_at,(f.w).pour_id),'r',jsonb_build_object('event',member_internal.event_card(f.e),'pourId',(f.w).pour_id,
    'shownAt',member_internal.moment((f.w).shown_at),'wine',f.wine)) order by (f.w).shown_at desc,(f.w).pour_id desc)) into answer from found f;
 elsif view='guests' then
  if me.place<>'organiser' and not (list='going' and me.seat='going') then perform member_internal.refuse_event(case when list='going' then 'EVENTS_NOT_GUEST' else 'EVENTS_NOT_ORGANISER' end);end if;
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.since,x.member_id),'r',jsonb_build_object('person',member_internal.person(x.member_id),'since',member_internal.moment(x.since),
    'canChange',me.place='organiser' and x.place='member' and c.closed_at is null)) order by x.since,x.member_id)) into answer
   from (select r.member_id,r.since,m.place from public.event_rsvps r join public.club_members m on m.club_id=e.club_id and m.actor_id=r.actor_id and m.place in ('member','organiser')
    where r.event_id=e.event_id and r.seat=list and not (list='kept_out' and m.place='organiser') and (r.since,r.member_id)>(mark.at,mark.id) and not member_internal.blocked_between(r.actor_id,mine.actor_id)
     and (member_internal.standing(r.member_id)).joined order by r.since,r.member_id limit 51) x;
 elsif view='notes' then
  select * into w from public.event_wines x where x.event_id=e.event_id and x.pour_id=(p->>'pourId')::uuid;
  if not found then perform member_internal.refuse_event('EVENTS_WINE_NOT_FOUND');end if;
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.written_at,x.note_id),'r',jsonb_build_object('noteId',x.note_id,'words',x.words,'halfStars',x.half_stars,
    'writtenAt',member_internal.moment(x.written_at),'person',member_internal.person(x.member_id),'mine',x.actor_id=mine.actor_id)) order by x.written_at,x.note_id)) into answer
   from (select * from public.event_notes n where n.pour_id=w.pour_id and (n.written_at,n.note_id)>(mark.at,mark.id) and (n.actor_id=mine.actor_id or (w.shown_at is not null and me.takes_part and not member_internal.is_hidden('event_note',n.note_id)
     and not member_internal.blocked_between(n.actor_id,mine.actor_id) and not (member_internal.standing(n.member_id)).consent_withdrawn)) order by n.written_at,n.note_id limit 51) x;
 else
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.page_mark(x.written_at,x.note_id),'r',jsonb_build_object('noteId',x.note_id,'words',x.words,'halfStars',x.half_stars,'writtenAt',member_internal.moment(x.written_at),
    'eventId',x.event_id,'title',case when not (member_internal.is_hidden('club_event',x.event_id) or member_internal.is_hidden('club',t.club_id)) then t.title end,'time',member_internal.event_time(t),'pourId',x.pour_id,
    'wine',case when o.shown_at is not null then member_internal.name_wine(o.wine_id,o.edition_id) end)) order by x.written_at desc,x.note_id desc)) into answer
   from (select * from public.event_notes n where n.actor_id=mine.actor_id and n.deleted_at is null and (n.written_at,n.note_id)<(mark.at,mark.id) order by n.written_at desc,n.note_id desc limit 51) x
    join public.club_events t on t.event_id=x.event_id join public.event_wines o on o.pour_id=x.pour_id;
 end if;
 return member_internal.safety_answer(view,answer);
end $$;
-- Only one's own notes don't ask for the age answer.
create function public.read_club_events(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;
begin
 if not member_internal.event_query_ok(p_query,array['event','club_events','my_events','wine_events','guests','notes','my_notes']) then perform member_internal.refuse_event('EVENTS_REQUEST_INVALID');end if;
 mine:=member_internal.reader_profile();
 if p_query->>'view'<>'my_notes' and not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.events_view(mine,p_query);
end $$;
create function public.public_club_events(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not member_internal.event_query_ok(p_query,array['event','club_events','wine_events']) then perform member_internal.refuse_event('EVENTS_REQUEST_INVALID');end if;
 return member_internal.events_view(null,p_query)||'{"accountId":null}';
end $$;

alter table public.club_events enable row level security;alter table public.event_rsvps enable row level security;
alter table public.event_wines enable row level security;alter table public.event_notes enable row level security;
revoke all on public.club_events,public.event_rsvps,public.event_wines,public.event_notes from public,anon,authenticated,service_role;
revoke all on function member_internal.refuse_event(text),member_internal.event_start(text,text),member_internal.event_standing(public.club_events,uuid),member_internal.note_opens(uuid,public.event_notes,boolean),
 member_internal.event_now(uuid),member_internal.event_guests(uuid),member_internal.give_seats(uuid,uuid),member_internal.uncover_wines(uuid),member_internal.call_off(uuid),
 member_internal.settle_events(uuid[],uuid[],boolean),member_internal.end_club_seats(),member_internal.event_command_ok(jsonb),member_internal.event_query_ok(jsonb,text[]),
 member_internal.act_on_event(public.member_profiles,jsonb),member_internal.event_time(public.club_events),member_internal.event_card(public.club_events),member_internal.events_view(public.member_profiles,jsonb),
 public.write_club_event(uuid,jsonb),public.read_club_events(jsonb),public.public_club_events(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.write_club_event(uuid,jsonb),public.read_club_events(jsonb) to authenticated;
grant execute on function public.public_club_events(jsonb) to service_role;
notify pgrst,'reload schema';
