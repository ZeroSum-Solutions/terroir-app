-- 0204: moderators, their decisions, and suspensions. The contract is src/domains/pilot/safety/port.ts. The desk, a case,
-- and a person's own reports and notices are read through functions of a later migration.
-- Additive. Requires 0203, and replaces six helpers: is_hidden and reports_closed (0203), assert_can_act (suspension), and
-- person, profile_access and can_see (hidden by a moderator). content_reports gets one more check. A migration that adds a
-- page or a club adds its team to is_party.
--
-- A decision is never changed. An item is hidden while its latest hide or restore is a hide. A person is suspended while a
-- suspend made after their latest lift, in any case, still runs. A report is open until a dismiss, hide, warn or suspend
-- that saw it. Nothing here hides anything by itself, however many reports there are.
--
-- Locks, in this order: the account, the item, then for a suspend or a lift both people, the smaller actor id first. So
-- when two moderators suspend each other at once, the second finds that it may not decide any more.
--
-- Refusals (SQLSTATE, message), besides those of 0199 to 0203:
--   42501 SAFETY_SUSPENDED
--   42501 SAFETY_NOT_MODERATOR
--   PT409 SAFETY_CASE_CHANGED          another decision came after the moderator looked, or they name more reports than
--                                      there are; for a suspend or a lift also another suspension or lift of this person
--   PT409 SAFETY_ACTION_UNAVAILABLE    for example hiding what is hidden
do $$begin
 if to_regprocedure('member_internal.item_facts(text,uuid)') is null then
  raise exception using errcode='55000',message='MEMBER_MODERATION_REQUIRES_0203';end if;
end $$;

-- A report about what is not shared names who wrote it. Without that name nobody could tell a report about oneself, and a
-- moderator could judge their own item.
alter table public.content_reports add constraint content_reports_author_known check(shared or author_actor_id is not null);

-- Written by hand as postgres, never through the app.
create table public.moderator_grants (
 actor_id uuid primary key references public.actors(id) on delete restrict,
 granted_at timestamptz not null default clock_timestamp(),
 revoked_at timestamptz check(revoked_at>=granted_at)
);

-- reports_seen: a closing action closes the reports numbered 1 to this. id gives the order of the suspensions and lifts of
-- one person in different cases: those two are made under the lock on that person. author_actor_id is empty for what is
-- shared: nobody is told or suspended for it.
create table public.moderation_actions (
 id bigint generated always as identity primary key,
 decision_id uuid not null unique default gen_random_uuid(),
 kind text not null check(kind ~ '^[a-z][a-z_]{2,40}$'),
 item_id uuid not null,
 number integer not null check(number>0),
 action text not null check(action in ('dismiss','hide','restore','warn','suspend','lift')),
 rule text check(rule in ('spam','harassment','hate','threat','sexual','minor','private_details','impersonation','false_wine','other')),
 until timestamptz,
 note text not null check(member_internal.words_ok(note,1000)),
 reports_seen integer not null check(reports_seen>0),
 moderator_actor_id uuid not null references public.actors(id) on delete restrict,
 moderator_member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 author_actor_id uuid references public.actors(id) on delete restrict,
 item_made_at timestamptz,
 created_at timestamptz not null default clock_timestamp(),
 unique(kind,item_id,number),
 check((rule is not null)=(action in ('hide','warn','suspend'))),
 check(until is null or (action='suspend' and until>created_at)),
 check(author_actor_id is not null or action not in ('warn','suspend','lift')),
 check(author_actor_id<>moderator_actor_id)
);
create index moderation_actions_author_idx on public.moderation_actions(author_actor_id,id desc);
create index moderation_actions_moderator_idx on public.moderation_actions(moderator_actor_id);
create index moderation_actions_member_idx on public.moderation_actions(moderator_member_id);
create trigger moderation_actions_immutable before update or delete on public.moderation_actions for each row execute function member_internal.append_only();

create or replace function member_internal.is_hidden(p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select m.action='hide' from public.moderation_actions m where m.kind=p_kind and m.item_id=p_item and m.action in ('hide','restore') order by m.number desc limit 1),false) $$;

-- The suspensions of a person that still run.
create function member_internal.suspensions(p_actor uuid) returns setof public.moderation_actions
language sql stable security definer set search_path='' as $$
 select m.* from public.moderation_actions m where m.author_actor_id=p_actor and m.action='suspend' and (m.until is null or m.until>clock_timestamp())
  and m.id>coalesce((select max(l.id) from public.moderation_actions l where l.author_actor_id=p_actor and l.action='lift'),0) $$;
create function member_internal.is_suspended(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$ select exists(select 1 from member_internal.suspensions(p_actor)) $$;

-- The number of reports on an item that a closing action has seen. Every report with a higher number is open.
create or replace function member_internal.reports_closed(p_kind text,p_item uuid) returns integer
language sql stable security definer set search_path='' as $$
 select coalesce(max(m.reports_seen),0) from public.moderation_actions m where m.kind=p_kind and m.item_id=p_item and m.action in ('dismiss','hide','warn','suspend') $$;

-- Whether this person wrote the item, or a version of it that was reported, also under an earlier member id. Migrations
-- that add pages and clubs add their teams. A kind that is not named here is refused, so a migration that forgets this can't
-- let a team judge itself.
create function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind is distinct from 'member_profile' then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);
end $$;

-- Why this person may not open the desk, or null. Consent is not asked: a decision shares nothing.
create function member_internal.moderator_refusal(p_actor uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when not s.joined then 'PEOPLE_NOT_JOINED' when not s.age_confirmed then 'PEOPLE_AGE_NEEDED'
  when not exists(select 1 from public.moderator_grants g where g.actor_id=p_actor and g.revoked_at is null) then 'SAFETY_NOT_MODERATOR'
  when member_internal.is_suspended(p_actor) then 'SAFETY_SUSPENDED' end from member_internal.actor_standing(p_actor) s $$;

-- Why this person may not open or decide this case, or null. When a block stands between the moderator and the writer, a
-- report by somebody else is needed: a moderator can't report their way past a block. What is shared has no writer to
-- block. A party is told what somebody who made the case up is told.
create function member_internal.review_refusal(p_actor uuid,p_kind text,p_item uuid) returns text
language sql stable security definer set search_path='' as $$
 select coalesce(member_internal.moderator_refusal(p_actor),case when not exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item
    and (r.shared or r.reporter_actor_id<>p_actor or not coalesce(member_internal.blocked_between(p_actor,r.author_actor_id),false)))
   or member_internal.is_party(p_actor,p_kind,p_item) then 'SAFETY_NOT_FOUND' end) $$;
create function member_internal.can_review(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$ select member_internal.review_refusal(p_actor,p_kind,p_item) is null $$;

-- A photo named in an open report stays: its bytes may not go, and whoever may review that case may look at it.
create function member_internal.is_evidence(p_photo uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.content_reports r where r.photo_ids @> array[p_photo] and r.number>member_internal.reports_closed(r.kind,r.item_id)) $$;
create function member_internal.can_review_photo(p_actor uuid,p_photo uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.content_reports r where r.photo_ids @> array[p_photo] and r.number>member_internal.reports_closed(r.kind,r.item_id)
  and member_internal.can_review(p_actor,r.kind,r.item_id)) $$;

-- 0200's, and a name a moderator hid is hidden.
create or replace function member_internal.person(p_member_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when not s.joined then jsonb_build_object('state','former')
  when s.consent_withdrawn or member_internal.is_hidden('member_profile',p_member_id) then jsonb_build_object('state','hidden','memberId',p_member_id)
  else (select jsonb_build_object('state','member','memberId',p.member_id,'handle',p.handle,'displayName',p.display_name)
   from public.member_profiles p where p.member_id=p_member_id) end
 from member_internal.standing(p_member_id) s $$;

-- 0201's with the suspension.
create or replace function member_internal.assert_can_act(p_actor uuid,p_action text,p_kind text) returns void
language plpgsql volatile security definer set search_path='' as $$
declare s record;
begin
 select * into s from member_internal.actor_standing(p_actor);
 if not s.joined then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 if not s.age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not s.consent_given then raise exception using errcode='42501',message='PEOPLE_CONSENT_NEEDED';end if;
 if member_internal.is_suspended(p_actor) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
 if p_kind is not null and not exists(select 1 from public.surface_switches w where w.kind=p_kind and w.is_on) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 perform member_internal.use_allowance(p_actor,p_action);
end $$;

-- 0202's, and nobody gets a profile whose name a moderator hid.
create or replace function member_internal.profile_access(p_viewer uuid,p_member_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when p.audience='everyone' or (p.audience='members' and v.reads) then 'full'
   when p.audience='followers' and v.reads then case when member_internal.relation(p_viewer,p_member_id)->>'iFollow'='yes' then 'full' else 'name_only' end end
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s
  cross join lateral (select t.joined and t.age_confirmed reads from member_internal.actor_standing(p_viewer) t) v
 where p.member_id=p_member_id and s.joined and not s.consent_withdrawn and not member_internal.blocked_between(p_viewer,p.actor_id)
  and not member_internal.is_hidden('member_profile',p_member_id) $$;

-- 0201's, and what a moderator hid is hidden from everybody, its writer too.
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
  return not member_internal.is_hidden(p_kind,p_item) and (
   coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false));
 end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;

-- With the same account, leaving and joining again does not end a suspension. An account made for membership alone is
-- deleted when its owner leaves; whoever then signs up anew is a new person here.
create function member_internal.refuse_suspended() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if member_internal.is_suspended(new.actor_id) then raise exception using errcode='42501',message='SAFETY_SUSPENDED';end if;
 return new;
end $$;
create trigger member_profiles_suspended_trg before insert on public.member_profiles for each row execute function member_internal.refuse_suspended();
-- A save asks again once it holds its row: the suspension may have come while it waited for it. As in 0200, the same name
-- with a narrower audience is always allowed.
create trigger member_profiles_suspended_save_trg before update of display_name,audience on public.member_profiles for each row
 when (new.display_name<>old.display_name
  or array_position(array['everyone','members','followers','only_me'],new.audience)<array_position(array['everyone','members','followers','only_me'],old.audience))
 execute function member_internal.refuse_suspended();

-- A case as it stands now, for a decision and for the desk. The writer is the one the item names today, or, once it is gone,
-- the one its latest report names. person: they wrote it alone and their account is there, so they can be warned.
create function member_internal.case_facts(p_kind text,p_item uuid,out state text,out author_actor_id uuid,out author_member_id uuid,out made_at timestamptz,
 out reports integer,out open_reports integer,out decisions integer,out suspensions integer,out actions text[])
language plpgsql stable security definer set search_path='' as $$
declare f record;last public.content_reports%rowtype;person boolean;
begin
 select * into f from member_internal.item_facts(p_kind,p_item);
 select * into last from public.content_reports r where r.kind=p_kind and r.item_id=p_item order by r.number desc limit 1;
 state:=case when coalesce(f.deleted,true) then 'deleted' when member_internal.is_hidden(p_kind,p_item) then 'hidden' else 'visible' end;
 if not coalesce(f.shared,last.shared,false) then
  author_actor_id:=coalesce(f.author_actor_id,last.author_actor_id);author_member_id:=coalesce(f.author_member_id,last.author_member_id);end if;
 made_at:=f.made_at;
 person:=exists(select 1 from public.actors a join auth.users u on u.id=a.auth_user_id and u.deleted_at is null where a.id=case_facts.author_actor_id);
 reports:=coalesce(last.number,0);open_reports:=reports-least(reports,member_internal.reports_closed(p_kind,p_item));
 decisions:=(select count(*) from public.moderation_actions m where m.kind=p_kind and m.item_id=p_item);
 suspensions:=(select count(*) from public.moderation_actions m where m.author_actor_id=case_facts.author_actor_id and m.action in ('suspend','lift'));
 actions:=array_remove(array[case when open_reports>0 then 'dismiss' end,case state when 'visible' then 'hide' when 'hidden' then 'restore' end,
  case when person then 'warn' end,case when person then 'suspend' end,case when person and member_internal.is_suspended(author_actor_id) then 'lift' end],null);
end $$;

-- One decision. The moderator says what they had seen. A newer decision stops it; a newer report doesn't, and stays open.
create function public.decide_case(p_operation_key uuid,p_kind text,p_item uuid,p_action text,p_rule text,p_days integer,p_note text,
 p_seen_reports integer,p_seen_decisions integer,p_seen_suspensions integer) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb;prior jsonb;refusal text;person uuid;c record;decision uuid;at timestamptz;
begin
 if p_operation_key is null or p_item is null or coalesce(p_kind !~ '^[a-z][a-z_]{2,40}$',true) or not member_internal.words_ok(p_note,1000)
 or coalesce(p_action not in ('dismiss','hide','restore','warn','suspend','lift'),true) or (p_rule is not null)<>(p_action in ('hide','warn','suspend'))
 or coalesce(p_rule not in ('spam','harassment','hate','threat','sexual','minor','private_details','impersonation','false_wine','other'),false)
 or (p_days is not null and (p_action<>'suspend' or p_days not in (1,7,30)))
 or coalesce(p_seen_reports<1,true) or coalesce(p_seen_decisions<0,true) or coalesce(p_seen_suspensions<0,true) then
  raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 req:=jsonb_build_array(p_kind,p_item,p_action,p_rule,p_days,p_note,p_seen_reports,p_seen_decisions,p_seen_suspensions);
 prior:=member_internal.replay('SAFETY',mine.actor_id,'decide',p_operation_key,req);
 if prior is not null then return prior;end if;
 perform member_internal.lock_item(p_kind,p_item);
 if p_action in ('suspend','lift') then
  for person in select x from unnest(array[mine.actor_id,(member_internal.case_facts(p_kind,p_item)).author_actor_id]) x where x is not null order by x loop
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_person:'||person,202));end loop;
 end if;
 refusal:=member_internal.review_refusal(mine.actor_id,p_kind,p_item);
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 select * into c from member_internal.case_facts(p_kind,p_item);
 if p_seen_reports>c.reports or p_seen_decisions<>c.decisions or (p_action in ('suspend','lift') and p_seen_suspensions<>c.suspensions) then
  raise exception using errcode='PT409',message='SAFETY_CASE_CHANGED';end if;
 if not p_action=any(c.actions) then raise exception using errcode='PT409',message='SAFETY_ACTION_UNAVAILABLE';end if;
 at:=clock_timestamp();
 insert into public.moderation_actions(kind,item_id,number,action,rule,until,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,item_made_at,created_at)
  values(p_kind,p_item,c.decisions+1,p_action,p_rule,at+make_interval(days=>p_days),p_note,p_seen_reports,mine.actor_id,mine.member_id,
   c.author_actor_id,c.made_at,at) returning decision_id into decision;
 return member_internal.remember(mine.actor_id,'decide',p_operation_key,req,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','decide',
  'item',jsonb_build_object('kind',p_kind,'id',p_item),'action',p_action,'decisionId',decision));
end $$;

alter table public.moderator_grants enable row level security;
alter table public.moderation_actions enable row level security;
revoke all on public.moderator_grants,public.moderation_actions from public,anon,authenticated,service_role;
revoke all on sequence public.moderation_actions_id_seq from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.decide_case(uuid,text,uuid,text,text,integer,text,integer,integer,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.decide_case(uuid,text,uuid,text,text,integer,text,integer,integer,integer) to authenticated;
notify pgrst,'reload schema';
