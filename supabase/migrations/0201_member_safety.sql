-- 0201: blocks, mutes, switches and allowances, and the helpers every later surface asks: may this person write
-- (assert_can_act), may this reader see it (can_see), may these two be in contact (can_contact). The contract is
-- src/domains/pilot/safety/port.ts. Follows come with 0202; reports, moderators and suspensions with 0204.
-- Additive. Requires 0200, and replaces two of its helpers: assert_can_act (switch and allowance) and profile_access
-- (blocks).
--
-- A block or a mute belongs to the person behind a member id, so closing a profile and joining again escapes neither.
-- The row keeps the member id it was made with. Every answer goes by that id alone: when the same person comes back with
-- a new one, nothing here says so.
--
-- Refusals (SQLSTATE, message), besides 0199's and 0200's:
--   22023 SAFETY_REQUEST_INVALID, SAFETY_SELF
--   23505 SAFETY_KEY_CONFLICT       the operation key was used for another request
--   42501 SAFETY_NOT_FOUND          the id never belonged to anyone
--   42501 SAFETY_NOT_OPEN           this kind of content is switched off, or its tables have not landed
--   54000 SAFETY_SLOW_DOWN          the hourly allowance is used up, or the action has none
do $$begin
 if to_regprocedure('member_internal.profile_access(uuid,uuid)') is null then
  raise exception using errcode='55000',message='MEMBER_SAFETY_REQUIRES_0200';end if;
end $$;

create table public.member_blocks (
 blocker_actor_id uuid not null references public.actors(id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 blocked_actor_id uuid not null references public.actors(id) on delete restrict,
 handle text,
 display_name text,
 created_at timestamptz not null default clock_timestamp(),
 primary key(blocker_actor_id,member_id),
 check(blocker_actor_id<>blocked_actor_id),
 check((handle is null)=(display_name is null))
);
create index member_blocks_blocked_idx on public.member_blocks(blocked_actor_id,blocker_actor_id);
create index member_blocks_member_idx on public.member_blocks(member_id);
create table public.member_mutes (
 muter_actor_id uuid not null references public.actors(id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 muted_actor_id uuid not null references public.actors(id) on delete restrict,
 handle text,
 display_name text,
 created_at timestamptz not null default clock_timestamp(),
 primary key(muter_actor_id,member_id),
 check(muter_actor_id<>muted_actor_id),
 check((handle is null)=(display_name is null))
);
create index member_mutes_muted_idx on public.member_mutes(muted_actor_id,muter_actor_id);
create index member_mutes_member_idx on public.member_mutes(member_id);

-- One row per kind of content whose tables have landed. Migrations and a local script write it, never the app. A new kind
-- lands switched off. Profiles are on: they can be blocked from here on, and shown only to people who confirmed their age.
create table public.surface_switches (
 kind text primary key check(kind ~ '^[a-z][a-z_]{2,40}$'),
 is_on boolean not null default false,
 changed_at timestamptz not null default clock_timestamp()
);
insert into public.surface_switches(kind,is_on) values('member_profile',true);

-- How often one person may do a thing in a rolling hour. Each use is its own row, so undoing a thing gives no use back.
create table public.write_allowances (
 action text primary key check(action ~ '^[a-z][a-z_]{2,40}$'),
 hourly integer not null check(hourly between 1 and 100000)
);
insert into public.write_allowances(action,hourly) values('profile',20);
create table member_internal.allowance_uses (
 id bigint generated always as identity primary key,
 actor_id uuid not null references public.actors(id) on delete cascade,
 action text not null references public.write_allowances(action) on delete cascade,
 used_at timestamptz not null default clock_timestamp()
);
create index allowance_uses_actor_idx on member_internal.allowance_uses(actor_id,action,used_at);

create function member_internal.blocked_between(p_one uuid,p_other uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.member_blocks b where (b.blocker_actor_id=p_one and b.blocked_actor_id=p_other) or (b.blocker_actor_id=p_other and b.blocked_actor_id=p_one)) $$;

-- Thins out lists and closes nothing.
create function member_internal.has_muted(p_viewer uuid,p_person uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.member_mutes m where m.muter_actor_id=p_viewer and m.muted_actor_id=p_person) $$;

-- Every command on two people calls this after the account lock. It gives the actor behind a member id, or null, and holds
-- two things: the pair, so a follow or a message can't land after the block that should have stopped it, and the other
-- person's open profile, so nothing about a person is written while they leave. That is not always the id asked for: a
-- block may name an earlier one. Nobody holds their own profile here, so two people who act on each other don't wait in a
-- circle. The actor comes before the profile, as when an account is deleted. A command asks whether its caller may act after
-- this, or a suspension could come while it waits here and the write still land.
create function member_internal.lock_pair(p_actor uuid,p_member_id uuid) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare other uuid;
begin
 select p.actor_id into other from public.member_profiles p where p.member_id=p_member_id;
 perform 1 from public.actors a where a.id=other for key share;
 perform 1 from public.member_profiles p where p.actor_id=other and p.closed_at is null for share;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('member_pair:'||least(p_actor,other)||':'||greatest(p_actor,other),200));
 return other;
end $$;

-- Records one use of an allowance in the caller's transaction, so a command looks for a replay before it asks, and a refused
-- command uses nothing. An action without a row is refused, never unlimited. Uses older than an hour have no effect and go.
create function member_internal.use_allowance(p_actor uuid,p_action text) returns void
language plpgsql volatile security definer set search_path='' as $$
declare hour_ago timestamptz;
begin
 perform member_internal.lock_account();
 hour_ago:=clock_timestamp()-interval '1 hour';
 delete from member_internal.allowance_uses u where u.actor_id=p_actor and u.action=p_action and u.used_at<=hour_ago;
 if (select count(*) from member_internal.allowance_uses u where u.actor_id=p_actor and u.action=p_action)
  >=coalesce((select a.hourly from public.write_allowances a where a.action=p_action),0) then raise exception using errcode='54000',message='SAFETY_SLOW_DOWN';end if;
 insert into member_internal.allowance_uses(actor_id,action) values(p_actor,p_action);
end $$;

-- 0200's with the switch and the allowance.
create or replace function member_internal.assert_can_act(p_actor uuid,p_action text,p_kind text) returns void
language plpgsql volatile security definer set search_path='' as $$
declare s record;
begin
 select * into s from member_internal.actor_standing(p_actor);
 if not s.joined then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 if not s.age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not s.consent_given then raise exception using errcode='42501',message='PEOPLE_CONSENT_NEEDED';end if;
 if p_kind is not null and not exists(select 1 from public.surface_switches w where w.kind=p_kind and w.is_on) then
  raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 perform member_internal.use_allowance(p_actor,p_action);
end $$;

-- 0200's with blocks: whoever blocked the other, neither gets anything of the other's profile while signed in.
create or replace function member_internal.profile_access(p_viewer uuid,p_member_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when p.audience='everyone' or (p.audience='members' and v.reads) then 'full' when p.audience='followers' and v.reads then 'name_only' end
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s
  cross join lateral (select t.joined and t.age_confirmed reads from member_internal.actor_standing(p_viewer) t) v
 where p.member_id=p_member_id and s.joined and not s.consent_withdrawn and not member_internal.blocked_between(p_viewer,p.actor_id) $$;

-- When a profile closes, its name goes from other people's lists too.
create function member_internal.forget_held_name() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update public.member_blocks b set handle=null,display_name=null where b.blocked_actor_id=new.actor_id and b.handle is not null;
 update public.member_mutes m set handle=null,display_name=null where m.muted_actor_id=new.actor_id and m.handle is not null;
 return null;
end $$;
create trigger member_profiles_held_name_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.forget_held_name();

-- May this reader see this item. p_viewer is an actor, or null for a visitor whose age the server checked. It doesn't ask a
-- signed-in reader for the age answer when the item is open to everyone or their own: a read they can call checks that
-- first. Each migration that adds a kind adds it here.
create function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
  return coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false);
 end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;

-- A message, an invite, a follow, an RSVP or an enquiry from one person to another, both by actor id: both have joined,
-- the second has not withdrawn consent, and neither blocked the other. The caller holds lock_pair.
create function member_internal.can_contact(p_from uuid,p_to uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce(p_from<>p_to and not member_internal.blocked_between(p_from,p_to)
  and (select s.joined from member_internal.actor_standing(p_from) s) and (select s.joined and not s.consent_withdrawn from member_internal.actor_standing(p_to) s),false) $$;

-- Block, unblock, mute and unmute. They only reduce contact, so nothing but a membership is asked: no rate, age, consent
-- or suspension. The answer is the same whatever the other person did. The name is kept as it was, but only when the caller
-- could open that person's page at this moment, or blocking an id would read a name nobody showed them.
create function public.set_member_contact(p_operation_key uuid,p_kind text,p_member_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;other uuid;who jsonb;changed boolean;
begin
 if p_operation_key is null or p_member_id is null or coalesce(p_kind not in ('block','unblock','mute','unmute'),true) then
  raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('SAFETY',mine.actor_id,p_kind,p_operation_key,to_jsonb(p_member_id));
 if prior is not null then return prior;end if;
 other:=member_internal.lock_pair(mine.actor_id,p_member_id);
 if other is null then raise exception using errcode='42501',message='SAFETY_NOT_FOUND';end if;
 if other=mine.actor_id then raise exception using errcode='22023',message='SAFETY_SELF';end if;
 if p_kind in ('block','mute') and (member_internal.standing(mine.member_id)).age_confirmed and member_internal.profile_access(mine.actor_id,p_member_id) is not null then
  who:=member_internal.person(p_member_id);end if;
 if p_kind='block' then
  insert into public.member_blocks(blocker_actor_id,member_id,blocked_actor_id,handle,display_name)
   values(mine.actor_id,p_member_id,other,who->>'handle',who->>'displayName') on conflict do nothing;
 elsif p_kind='unblock' then
  delete from public.member_blocks b where b.blocker_actor_id=mine.actor_id and b.member_id=p_member_id;
 elsif p_kind='mute' then
  insert into public.member_mutes(muter_actor_id,member_id,muted_actor_id,handle,display_name)
   values(mine.actor_id,p_member_id,other,who->>'handle',who->>'displayName') on conflict do nothing;
 else
  delete from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.member_id=p_member_id;
 end if;
 changed:=found;
 return member_internal.remember(mine.actor_id,p_kind,p_operation_key,to_jsonb(p_member_id),jsonb_build_object('version',1,'operationKey',p_operation_key,
  'kind',p_kind,'memberId',p_member_id,'outcome',case when changed then 'done' else 'unchanged' end));
end $$;

-- A place in a list that runs newest first, then by id. The app sends it back as it got it.
create function member_internal.page_mark(p_at timestamptz,p_id uuid) returns text language sql stable set search_path='' as $$
 select member_internal.moment(p_at)||'_'||p_id $$;
create function member_internal.page_after(p_area text,p_mark text,out at timestamptz,out id uuid)
language plpgsql stable set search_path='' as $$
begin
 if p_mark is null then at:='infinity';id:='00000000-0000-0000-0000-000000000000';return;end if;
 if p_mark !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{6}Z_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
  raise exception using errcode='22023',message=p_area||'_REQUEST_INVALID';end if;
 at:=split_part(p_mark,'_',1)::timestamptz;id:=split_part(p_mark,'_',2)::uuid;
exception when datetime_field_overflow or invalid_datetime_format then raise exception using errcode='22023',message=p_area||'_REQUEST_INVALID';
end $$;

-- What the caller did about one person, never what that person did. An id that doesn't exist answers the same.
create function public.read_member_contact(p_member_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();
begin
 if p_member_id is null then raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 return jsonb_build_object('version',1,'accountId',auth.uid(),'view','relation','body',jsonb_build_object('memberId',p_member_id,
  'blocked',exists(select 1 from public.member_blocks b where b.blocker_actor_id=mine.actor_id and b.member_id=p_member_id),
  'muted',exists(select 1 from public.member_mutes m where m.muter_actor_id=mine.actor_id and m.member_id=p_member_id)));
end $$;

-- The caller's own list of blocks or mutes, 50 at a time. A kept name is left out while that person's name is hidden from
-- everyone (see person). Nothing says why a name is missing.
create function public.read_held_members(p_view text,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;page jsonb;
begin
 if coalesce(p_view not in ('blocks','mutes'),true) then raise exception using errcode='22023',message='SAFETY_REQUEST_INVALID';end if;
 select * into mark from member_internal.page_after('SAFETY',p_after);
 with held as (
  select b.member_id,b.handle,b.display_name,b.created_at from public.member_blocks b where p_view='blocks' and b.blocker_actor_id=mine.actor_id
  union all select m.member_id,m.handle,m.display_name,m.created_at from public.member_mutes m where p_view='mutes' and m.muter_actor_id=mine.actor_id
 ), listed as (
  select h.*,row_number() over(order by h.created_at desc,h.member_id) n from held h
  where h.created_at<mark.at or (h.created_at=mark.at and h.member_id>mark.id) order by n limit 51
 )
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('memberId',l.member_id,'at',member_internal.moment(l.created_at),
   'name',case when l.handle is not null and member_internal.person(l.member_id)->>'state'='member' then jsonb_build_object('handle',l.handle,'displayName',l.display_name) end) order by l.n) filter(where l.n<=50),'[]'),
  'next',case when count(*)>50 then (select member_internal.page_mark(x.created_at,x.member_id) from listed x where x.n=50) end) into page from listed l;
 return jsonb_build_object('version',1,'accountId',auth.uid(),'view',p_view,'body',page);
end $$;

alter table public.member_blocks enable row level security;
alter table public.member_mutes enable row level security;
alter table public.surface_switches enable row level security;
alter table public.write_allowances enable row level security;
alter table member_internal.allowance_uses enable row level security;
revoke all on public.member_blocks,public.member_mutes,public.surface_switches,public.write_allowances from public,anon,authenticated,service_role;
revoke all on all tables in schema member_internal from public,anon,authenticated,service_role;
revoke all on sequence member_internal.allowance_uses_id_seq from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.set_member_contact(uuid,text,uuid),public.read_member_contact(uuid),public.read_held_members(text,text) from public,anon,authenticated,service_role;
grant execute on function public.set_member_contact(uuid,text,uuid),public.read_member_contact(uuid),public.read_held_members(text,text) to authenticated;
notify pgrst,'reload schema';
