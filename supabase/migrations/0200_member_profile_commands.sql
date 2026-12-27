-- 0200: what a member does with their profile, and how others read it. The contract is
-- src/domains/pilot/people/port.ts. Functions, one trigger on public.actors, and one line more in 0182's trigger function; the
-- tables are 0199's. Additive. Requires 0182 and 0199.
--
-- Later migrations add blocks, follows, moderation and photos. Each of those changes one short helper here and no command:
--   assert_can_act   why a person may not write now        profile_access   how much of a profile a reader gets
--   relation         who follows whom                      end_membership   what goes when a profile closes
--   person           how a person is named
-- Until follows exist, a profile for followers shows its name and no more, and every relation is no/no.
--
-- Refusals (SQLSTATE, message), besides 0199's:
--   42501 PEOPLE_NOT_JOINED       the account has no open profile
--   42501 PEOPLE_AGE_NEEDED, PEOPLE_CONSENT_NEEDED    the latest answer does not count under today's version
--   PT409 PEOPLE_PROFILE_STALE    the profile changed after the page was opened
--   42501 PEOPLE_NOT_FOUND        one answer for every reason why a person can't be shown. It never says which
do $$begin
 if to_regprocedure('member_internal.standing(uuid)') is null then
  raise exception using errcode='55000',message='MEMBER_PROFILE_COMMANDS_REQUIRES_0199';end if;
end $$;

create function member_internal.moment(p timestamptz) returns text language sql stable set search_path='' as $$
 select to_char(p at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') $$;

-- How any answer names a person. A closed profile or a dead account has no id, so nobody can tell which remarks were
-- one person's.
create function member_internal.person(p_member_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when not s.joined then jsonb_build_object('state','former')
  when s.consent_withdrawn then jsonb_build_object('state','hidden','memberId',p_member_id)
  else (select jsonb_build_object('state','member','memberId',p.member_id,'handle',p.handle,'displayName',p.display_name)
   from public.member_profiles p where p.member_id=p_member_id) end
 from member_internal.standing(p_member_id) s $$;

-- The first reason why this person may not write now. Every write that adds, changes or sends something asks it, with the
-- account lock held. p_kind is the kind of item written, or null when nobody can report what is written.
create function member_internal.assert_can_act(p_actor uuid,p_action text,p_kind text) returns void
language plpgsql volatile security definer set search_path='' as $$
declare s record;
begin
 select * into s from member_internal.actor_standing(p_actor);
 if not s.joined then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 if not s.age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not s.consent_given then raise exception using errcode='42501',message='PEOPLE_CONSENT_NEEDED';end if;
end $$;

-- How much of a profile this actor gets, or a visitor when p_viewer is null: 'full', 'name_only' or null for nothing. A
-- signed-in person without an open profile and a current age answer gets what a visitor gets. It doesn't ask whether the
-- profile is the viewer's own.
create function member_internal.profile_access(p_viewer uuid,p_member_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when p.audience='everyone' or (p.audience='members' and v.reads) then 'full' when p.audience='followers' and v.reads then 'name_only' end
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s
  cross join lateral (select t.joined and t.age_confirmed reads from member_internal.actor_standing(p_viewer) t) v
 where p.member_id=p_member_id and s.joined and not s.consent_withdrawn $$;

create function member_internal.relation(p_viewer uuid,p_member_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$ select jsonb_build_object('iFollow','no','followsMe','no') $$;

-- Closes the profile: the name goes, the handle stays so that nobody gets it, and the stored answers of all the person's
-- keys go. No grant is touched. p_account_goes: the server deletes the account next.
create function member_internal.end_membership(p_actor uuid,p_account_goes boolean) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare gone uuid;
begin
 update public.member_profiles p set closed_at=greatest(clock_timestamp(),p.joined_at),display_name=null,version=p.version+1
  where p.actor_id=p_actor and p.closed_at is null returning p.member_id into gone;
 delete from member_internal.requests x where x.actor_id=p_actor;
 return gone is not null;
end $$;

-- The signed-in person's open profile, for a read. It locks nothing and makes no actor.
create function member_internal.reader_profile() returns public.member_profiles
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=setup_internal.require_session();a public.actors%rowtype;mine public.member_profiles%rowtype;
begin
 select * into a from public.actors x where x.auth_user_id=uid;
 if a.disabled_at is not null then raise exception using errcode='42501',message='SETUP_ACTOR_DISABLED';end if;
 select * into mine from public.member_profiles p where p.actor_id=a.id and p.closed_at is null;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 return mine;
end $$;

-- The same for a write: under the account lock, which every command that changes a profile takes, with the actor held on. A
-- command that waited there while its account was deleted then finds nobody signed in.
create function member_internal.writer_profile() returns public.member_profiles
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;
begin
 perform member_internal.lock_account();
 perform 1 from public.actors a where a.auth_user_id=auth.uid() for share;
 mine:=member_internal.reader_profile();
 perform setup_internal.caller_actor(false);
 return mine;
end $$;

create function public.confirm_member_age(p_operation_key uuid,p_old_enough boolean,p_age_version text,p_country text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb;prior jsonb;r record;done timestamptz;
begin
 if p_operation_key is null or p_old_enough is null or coalesce(p_country !~ '^[A-Z]{2}$',true)
 or coalesce(p_age_version !~ '^[a-z0-9-]{1,40}$',true) then raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 req:=jsonb_build_array(p_old_enough,p_age_version,p_country);
 prior:=member_internal.replay('PEOPLE',mine.actor_id,'confirm_age',p_operation_key,req);
 if prior is not null then return prior;end if;
 select * into r from member_internal.rules();
 if p_age_version<>r.age_version then raise exception using errcode='PT409',message='PEOPLE_RULES_CHANGED';end if;
 if not p_old_enough then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 insert into public.age_confirmations(member_id,rule_version,country,data_region)
  values(mine.member_id,r.age_version,p_country,r.data_region) returning confirmed_at into done;
 return member_internal.remember(mine.actor_id,'confirm_age',p_operation_key,req,jsonb_build_object('version',1,'kind','confirm_age',
  'ruleVersion',r.age_version,'country',p_country,'confirmedAt',member_internal.moment(done)));
end $$;

-- Showing less of oneself under the same name is never refused for age or consent. Everything else others see needs both.
create function public.save_member_profile(p_operation_key uuid,p_expected_version bigint,p_display_name text,p_audience text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb;prior jsonb;outcome text:='unchanged';widest_first constant text[]:=array['everyone','members','followers','only_me'];
begin
 if p_operation_key is null or p_expected_version is null or not member_internal.name_ok(p_display_name)
 or array_position(widest_first,p_audience) is null then raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 req:=jsonb_build_array(p_expected_version,p_display_name,p_audience);
 prior:=member_internal.replay('PEOPLE',mine.actor_id,'save_profile',p_operation_key,req);
 if prior is not null then return prior;end if;
 if mine.version<>p_expected_version then raise exception using errcode='PT409',message='PEOPLE_PROFILE_STALE';end if;
 if mine.display_name<>p_display_name or mine.audience<>p_audience then
  if mine.display_name<>p_display_name or array_position(widest_first,p_audience)<array_position(widest_first,mine.audience) then
   perform member_internal.assert_can_act(mine.actor_id,'profile','member_profile');end if;
  update public.member_profiles p set display_name=p_display_name,audience=p_audience,version=p.version+1 where p.member_id=mine.member_id returning * into mine;
  outcome:='saved';
 end if;
 return member_internal.remember(mine.actor_id,'save_profile',p_operation_key,req,jsonb_build_object('version',1,'kind','save_profile',
  'outcome',outcome,'profile',member_internal.own_profile(mine)));
end $$;

-- A yes must name today's terms. A no is saved whatever it names, and its row keeps the version that was agreed to.
create function public.set_member_consent(p_operation_key uuid,p_agreed boolean,p_consent_version text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb;prior jsonb;r record;latest public.member_consents%rowtype;outcome text:='unchanged';
begin
 if p_operation_key is null or p_agreed is null or coalesce(p_consent_version !~ '^[a-z0-9-]{1,40}$',true) then
  raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 req:=jsonb_build_array(p_agreed,p_consent_version);
 prior:=member_internal.replay('PEOPLE',mine.actor_id,'set_consent',p_operation_key,req);
 if prior is not null then return prior;end if;
 select * into r from member_internal.rules();
 if p_agreed and p_consent_version<>r.consent_version then raise exception using errcode='PT409',message='PEOPLE_RULES_CHANGED';end if;
 select * into latest from public.member_consents c where c.member_id=mine.member_id and c.purpose=r.consent_purpose order by c.id desc limit 1;
 if latest.agreed is distinct from p_agreed or (p_agreed and latest.version<>r.consent_version) then
  insert into public.member_consents(member_id,purpose,version,agreed,data_region)
   values(mine.member_id,r.consent_purpose,case when p_agreed then r.consent_version else coalesce(latest.version,r.consent_version) end,p_agreed,r.data_region)
   returning * into latest;
  outcome:='saved';
 end if;
 return member_internal.remember(mine.actor_id,'set_consent',p_operation_key,req,jsonb_build_object('version',1,'kind','set_consent','outcome',outcome,
  'consent',jsonb_build_object('agreed',latest.agreed,'version',latest.version)));
end $$;

-- deleteAccount tells the server whether joining made this account and no restaurant uses it. A marked account that never
-- joined, or whose deletion failed, gets the same answer again.
create function public.close_membership(p_operation_key uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uid uuid:=member_internal.lock_account();a uuid;marked boolean;goes boolean;prior jsonb;answer jsonb;
begin
 if p_operation_key is null then raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 marked:=member_internal.is_member_account(uid);
 goes:=marked and not exists(select 1 from public.memberships m where m.user_id=uid)
  and not exists(select 1 from public.scope_grants g join public.actors x on x.id=g.actor_id where x.auth_user_id=uid and g.tenant_kind='business' and g.revoked_at is null);
 answer:=jsonb_build_object('version',1,'kind','delete_account','deleteAccount',goes);
 if not exists(select 1 from public.actors x where x.auth_user_id=uid) then
  if not marked then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
  return answer||jsonb_build_object('replayed',false);
 end if;
 perform 1 from public.actors x where x.auth_user_id=uid for share;
 a:=setup_internal.caller_actor(false);
 prior:=member_internal.replay('PEOPLE',a,'delete_account',p_operation_key,'[]');
 -- The server repeats a command to try a failed deletion again. An account that goes takes a profile made in between along.
 if prior is not null and not (goes and exists(select 1 from public.member_profiles p where p.actor_id=a and p.closed_at is null)) then return prior;end if;
 if not member_internal.end_membership(a,goes) and not marked then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 return member_internal.remember(a,'delete_account',p_operation_key,'[]',answer);
end $$;

-- An account that is deleted takes its open profile along, also one made after close_membership answered, and also when an
-- administrator had turned the actor off before. A deleted account that keeps its row comes here through the function that
-- turns its actor off (0182, whole, with one line more). One whose row goes unlinks its actor (0152).
create or replace function setup_internal.disable_actor_with_account() returns trigger
language plpgsql volatile security definer set search_path='' as $$
begin
 update public.actors a set disabled_at=now() where a.auth_user_id=new.id and a.disabled_at is null;
 if new.deleted_at is not null then perform member_internal.end_membership(a.id,true) from public.actors a where a.auth_user_id=new.id;end if;
 return null;
end $$;
create function member_internal.end_with_account() returns trigger
language plpgsql volatile security definer set search_path='' as $$
begin
 perform member_internal.end_membership(new.id,true);
 return null;
end $$;
create trigger actors_member_ends_trg after update of auth_user_id on public.actors for each row
 when (new.auth_user_id is null and old.auth_user_id is not null) execute function member_internal.end_with_account();

-- One person's page for another reader, or for a visitor when p_viewer is null. One refusal, whatever the reason.
create function member_internal.person_page(p_viewer uuid,p_member_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare access text:=member_internal.profile_access(p_viewer,p_member_id);
begin
 if p_member_id is null then raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 if access is null then raise exception using errcode='42501',message='PEOPLE_NOT_FOUND';end if;
 return jsonb_build_object('version',1,'view','person','detail',access,'person',member_internal.person(p_member_id),'isMe',false,
  'relation',case when p_viewer is not null then member_internal.relation(p_viewer,p_member_id) end);
end $$;

-- The reader's own page always shows their own name, also after they withdrew consent.
create function public.read_member_profile(p_member_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();
begin
 if p_member_id=mine.member_id then
  return jsonb_build_object('version',1,'view','person','detail','full','isMe',true,'relation',null,
   'person',jsonb_build_object('state','member','memberId',mine.member_id,'handle',mine.handle,'displayName',mine.display_name));
 end if;
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 return member_internal.person_page(mine.actor_id,p_member_id);
end $$;

-- For the app server only, after it checked the visitor's age cookie. It takes no reader: a visitor sees what is open to
-- everyone.
create function public.public_member_profile(p_member_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$ select member_internal.person_page(null,p_member_id) $$;

-- A whole handle finds anyone but "only_me". The start of one finds only profiles open to everyone or members, so nobody
-- can list the people who chose followers. '~' sorts after every character of a handle.
create function public.find_members(p_handle text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();found_people jsonb;
begin
 if coalesce(p_handle !~ '^[a-z][a-z0-9_]{2,29}$',true) then raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 if not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 select coalesce(jsonb_agg(member_internal.person(f.member_id) order by f.whole desc,f.handle),'[]') into found_people from (
  select p.member_id,p.handle,p.handle=p_handle as whole
  from public.member_profiles p where p.handle>=p_handle and p.handle<p_handle||'~' and p.closed_at is null
   and (p.audience in ('everyone','members') or (p.handle=p_handle and p.audience='followers'))
   and member_internal.profile_access(mine.actor_id,p.member_id) is not null
  order by whole desc,p.handle limit 20) f;
 return jsonb_build_object('version',1,'view','find','people',found_people);
end $$;

-- Everything 0199 holds about the reader, closed profiles too, oldest first. It needs no open profile.
create function public.read_member_records() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare membership jsonb:=public.read_my_membership();ids uuid[];closed jsonb;ages jsonb;consents jsonb;
begin
 select coalesce(array_agg(p.member_id),'{}'),coalesce(jsonb_agg(jsonb_build_object('memberId',p.member_id,'handle',p.handle,
   'closedAt',member_internal.moment(p.closed_at)) order by p.closed_at) filter(where p.closed_at is not null),'[]') into ids,closed
  from public.member_profiles p join public.actors a on a.id=p.actor_id where a.auth_user_id=auth.uid();
 select coalesce(jsonb_agg(jsonb_build_object('ruleVersion',x.rule_version,'country',x.country,'confirmedAt',member_internal.moment(x.confirmed_at),
   'dataRegion',x.data_region) order by x.id),'[]') into ages from public.age_confirmations x where x.member_id=any(ids);
 select coalesce(jsonb_agg(jsonb_build_object('purpose',x.purpose,'version',x.version,'agreed',x.agreed,'recordedAt',member_internal.moment(x.recorded_at),
   'dataRegion',x.data_region) order by x.id),'[]') into consents from public.member_consents x where x.member_id=any(ids);
 return jsonb_build_object('version',1,'view','records','readAt',member_internal.moment(clock_timestamp()),'membership',membership,
  'closedProfiles',closed,'ageConfirmations',ages,'consents',consents);
end $$;

revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.confirm_member_age(uuid,boolean,text,text),public.save_member_profile(uuid,bigint,text,text),
 public.set_member_consent(uuid,boolean,text),public.close_membership(uuid),public.read_member_profile(uuid),public.find_members(text),
 public.read_member_records(),public.public_member_profile(uuid) from public,anon,authenticated,service_role;
grant execute on function public.confirm_member_age(uuid,boolean,text,text),public.save_member_profile(uuid,bigint,text,text),
 public.set_member_consent(uuid,boolean,text),public.close_membership(uuid),public.read_member_profile(uuid),public.find_members(text),
 public.read_member_records() to authenticated;
grant execute on function public.public_member_profile(uuid) to service_role;
notify pgrst,'reload schema';
