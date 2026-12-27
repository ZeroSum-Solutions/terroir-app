-- 0199: member profiles. A person joins Terroir for themselves: one actor, one personal tenant with a grant on it, one
-- open profile, an age confirmation and a consent. A restaurant account can join too and keeps its restaurant. The
-- contract is src/domains/pilot/people/port.ts. Confirming age again, saving a profile, changing consent, closing and
-- reading other people come with 0200.
-- Additive. Requires 0198, and 0154 (capability columns), 0164 (grant gate), 0167 (venue_place_name), 0175
-- (setup_internal), 0182.
--
-- Refusals (SQLSTATE, message):
--   42501 SETUP_AUTH_REQUIRED, SETUP_ACTOR_DISABLED   from setup_internal (0175)
--   22023 PEOPLE_REQUEST_INVALID    a missing or malformed value
--   23505 PEOPLE_KEY_CONFLICT       the operation key was used for another request
--   PT409 PEOPLE_RULES_CHANGED      the age rule or the member terms are not today's version
--   42501 PEOPLE_AGE_NEEDED, PEOPLE_CONSENT_NEEDED    the answer was no; nothing is stored
--   22023 PEOPLE_HANDLE_RESERVED    23505 PEOPLE_HANDLE_TAKEN
--   40001 SCOPE_GRANTS_RETRY_TRANSACTION (0164)       the grant gate is busy: retry
do $$begin
 if to_regprocedure('member_internal.is_member_account(uuid)') is null
 or to_regprocedure('scope_internal.grant_membership_gate(boolean)') is null
 or to_regprocedure('setup_internal.keep_actor_off_without_account()') is null then
  raise exception using errcode='55000',message='MEMBER_PROFILES_REQUIRES_0198';end if;
end $$;

-- Today's rules, in one place. A new version is a new migration: everybody is then asked again before they share.
create function member_internal.rules(out age_version text,out consent_purpose text,out consent_version text,out data_region text)
language sql immutable set search_path='' as $$ select 'age-1','membership','membership-test-1','local-synthetic' $$;

create function member_internal.handle_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(char_length(p) between 3 and 30 and p ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$',false) $$;

-- The port's reserved list. A contract test compares the two.
create function member_internal.handle_reserved(p text) returns boolean language sql immutable set search_path='' as $$
 select starts_with(p,'terroir') or p=any(array[
  'about','account','admin','administrator','anonymous','api','app','collection','contact','deleted','everyone',
  'followers','former_member','guest','help','hidden','home','inbox','info','join','legal','login','market','member',
  'members','mod','moderation','moderator','name_hidden','news','null','official','owner','people','pilot','privacy',
  'producer','producers','root','safety','security','settings','staff','support','system','team','terms','test',
  'undefined','unknown','user','verified','wine','wines','www']) $$;

-- A shown name: 1 to 60 characters, trimmed, with a letter or a digit, no control or invisible character, no '@', and none
-- of our own labels. A name past the app's rules would break every page it is on. Joiners and variation marks are part of
-- some scripts, so they may be in a name. Before it is compared with our labels, every character that Unicode calls
-- ignorable (Default_Ignorable_Code_Point) goes, then spaces are joined, then the ends are trimmed. The outlined letters
-- U+1CCD6 to U+1CCEF count as A to Z: the app's Unicode folds them, this PostgreSQL's (15.1) does not yet.
create function member_internal.ignorable(p integer) returns boolean language sql immutable set search_path='' as $$
 select p in (0xad,0x34f,0x61c,0x115f,0x1160,0x17b4,0x17b5,0x3164,0xfeff,0xffa0) or p between 0x180b and 0x180f or p between 0x200b and 0x200f
  or p between 0x202a and 0x202e or p between 0x2060 and 0x206f or p between 0xfe00 and 0xfe0f or p between 0xfff0 and 0xfff8
  or p between 0x1bca0 and 0x1bca3 or p between 0x1d173 and 0x1d17a or p between 0xe0000 and 0xe0fff $$;
create function member_internal.name_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(stock_internal.venue_place_name(p) and char_length(p)<=60 and p ~ '[[:alnum:]]'
  and (select not bool_or(ascii(c) in (0xad,0x61c,0x115f,0x1160,0x200b,0x200e,0x200f,0x2800,0x3164,0xfeff,0xffa0)
    or ascii(c) between 0x2028 and 0x202e or ascii(c) between 0x2060 and 0x206f or ascii(c) between 0xfff9 and 0xfffb) from unnest(string_to_array(p,null)) c)
  and (select position('@' in n)=0 and not starts_with(n,'terroir') and n not in ('former member','name hidden')
   from (select lower(btrim(regexp_replace(string_agg(case when ascii(c) between 117974 and 117999 then chr(ascii(c)-117877) else c end,'' order by i) filter(where not member_internal.ignorable(ascii(c))),
     '[[:space:]]+',' ','g'))) n from unnest(string_to_array(normalize(p,nfkc),null)) with ordinality u(c,i)) plain),false) $$;

-- One row per time somebody joined. member_id is the public id: content, follows, age and consent point at it, never at
-- the actor. A closed profile keeps its id and handle, so nobody else can take the handle, and loses its name.
create table public.member_profiles (
 member_id uuid primary key default gen_random_uuid(),
 actor_id uuid not null references public.actors(id) on delete restrict,
 personal_tenant_id uuid not null references public.personal_contexts(id) on delete restrict,
 handle text collate "C" not null unique check(member_internal.handle_ok(handle)),
 display_name text check(display_name is null or member_internal.name_ok(display_name)),
 audience text not null default 'followers' check(audience in ('everyone','members','followers','only_me')),
 version bigint not null default 1 check(version>0),
 joined_at timestamptz not null default clock_timestamp(),
 closed_at timestamptz check(closed_at>=joined_at),
 check((closed_at is null)=(display_name is not null))
);
create unique index member_profiles_open_uq on public.member_profiles(actor_id) where closed_at is null;
create index member_profiles_actor_idx on public.member_profiles(actor_id);
create index member_profiles_tenant_idx on public.member_profiles(personal_tenant_id);

-- Only a yes is stored, with its rule and country. Never a birth date.
create table public.age_confirmations (
 id bigint generated always as identity primary key,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 rule_version text not null check(rule_version ~ '^[a-z0-9-]{1,40}$'),
 country text not null check(country ~ '^[A-Z]{2}$'),
 confirmed_at timestamptz not null default clock_timestamp(),
 data_region text not null check(data_region='local-synthetic')
);
create index age_confirmations_member_idx on public.age_confirmations(member_id,id desc);

create table public.member_consents (
 id bigint generated always as identity primary key,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 purpose text not null check(purpose='membership'),
 version text not null check(version ~ '^[a-z0-9-]{1,40}$'),
 agreed boolean not null,
 recorded_at timestamptz not null default clock_timestamp(),
 data_region text not null check(data_region='local-synthetic')
);
create index member_consents_member_idx on public.member_consents(member_id,purpose,id desc);

create function member_internal.append_only() returns trigger language plpgsql set search_path='' as $$
begin raise exception using errcode='23514',message='MEMBER_HISTORY_IMMUTABLE';end $$;
create trigger age_confirmations_immutable before update or delete on public.age_confirmations
 for each row execute function member_internal.append_only();
create trigger member_consents_immutable before update or delete on public.member_consents
 for each row execute function member_internal.append_only();

-- Where a member stands. Joined: the profile is open and the account is live, so neither turned off nor deleted. The latest
-- row decides, and an old version counts as not given; only a "no" counts as withdrawn. What is shown asks by member id.
create function member_internal.standing(p_member_id uuid,out joined boolean,out age_confirmed boolean,out consent_given boolean,out consent_withdrawn boolean)
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.member_profiles p join public.actors a on a.id=p.actor_id
    join auth.users u on u.id=a.auth_user_id and u.deleted_at is null
   where p.member_id=p_member_id and p.closed_at is null and a.disabled_at is null),
  coalesce(y.rule_version=r.age_version,false),coalesce(c.agreed and c.version=r.consent_version,false),coalesce(not c.agreed,false)
 from member_internal.rules() r
 left join lateral (select x.rule_version from public.age_confirmations x where x.member_id=p_member_id order by x.id desc limit 1) y on true
 left join lateral (select x.agreed,x.version from public.member_consents x where x.member_id=p_member_id and x.purpose=r.consent_purpose
  order by x.id desc limit 1) c on true $$;

-- The same for the person behind an actor. What somebody does asks this one: without an open profile they have not joined.
create function member_internal.actor_standing(p_actor uuid,out joined boolean,out age_confirmed boolean,out consent_given boolean,out consent_withdrawn boolean)
language sql stable security definer set search_path='' as $$
 select * from member_internal.standing((select p.member_id from public.member_profiles p where p.actor_id=p_actor and p.closed_at is null)) $$;

-- The person's own view of their profile.
create function member_internal.own_profile(p public.member_profiles) returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('memberId',p.member_id,'handle',p.handle,'displayName',p.display_name,'audience',p.audience,'profileVersion',p.version) $$;

-- One table of operation keys for every member command, this migration's and later ones': a person uses a key for one
-- command only. Of the request only a digest is kept: a post or a message must not live on here after its author deletes
-- it. An answer can hold the person's own name, so closing a profile (0200) deletes their rows. kind has a shape, not a
-- list, so a later migration adds a command without touching this constraint.
create table member_internal.requests (
 actor_id uuid not null references public.actors(id) on delete cascade,
 kind text not null check(kind ~ '^[a-z][a-z_]{2,40}$'),
 request_key uuid not null,
 request_digest text not null check(request_digest ~ '^[0-9a-f]{64}$'),
 result jsonb not null check(jsonb_typeof(result)='object' and octet_length(result::text)<=16384),
 created_at timestamptz not null default clock_timestamp(),
 primary key(actor_id,request_key)
);
alter table member_internal.requests enable row level security;

create function member_internal.request_digest(p_request jsonb) returns text
language sql immutable strict set search_path='' as $$
 select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_request::text,'UTF8')),'hex') $$;

-- The first answer for this key, marked as replayed, or null. The same key with another request or another command is
-- refused, under the calling area's own name, for example PEOPLE_KEY_CONFLICT.
create function member_internal.replay(p_area text,p_actor uuid,p_kind text,p_key uuid,p_request jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r member_internal.requests%rowtype;
begin
 if p_actor is null or p_key is null or p_request is null then raise exception using errcode='22023',message=p_area||'_REQUEST_INVALID';end if;
 select * into r from member_internal.requests x where x.actor_id=p_actor and x.request_key=p_key;
 if not found then return null;end if;
 if r.kind<>p_kind or r.request_digest<>member_internal.request_digest(p_request) then
  raise exception using errcode='23505',message=p_area||'_KEY_CONFLICT';end if;
 return r.result||jsonb_build_object('replayed',true);
end $$;

create function member_internal.remember(p_actor uuid,p_kind text,p_key uuid,p_request jsonb,p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
begin
 insert into member_internal.requests(actor_id,kind,request_key,request_digest,result)
 values(p_actor,p_kind,p_key,member_internal.request_digest(p_request),p_result);
 return p_result||jsonb_build_object('replayed',false);
end $$;

-- The person's own tenant and their grant on it: service and collection rights on, every business right off. A tenant
-- the person already owns is kept with its name (the oldest open one), and its active grant gains the two rights. A new
-- tenant has a plain name, not the person's.
-- The grant gate is taken only when a grant is written. It is one lock for every restaurant: while it is held, their
-- stock commands are refused and sent again. So the person's own grant row, which their bottle commands also lock, is
-- waited for first.
create function member_internal.personal_scope(p_actor uuid) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare t uuid;ready boolean;
begin
 select p.id into t from public.personal_contexts p join public.tenants x on x.id=p.id
  where p.owner_actor_id=p_actor and x.archived_at is null order by x.created_at,x.id limit 1;
 select g.can_service and g.can_manage_collection into ready from public.scope_grants g
  where g.actor_id=p_actor and g.tenant_id=t and g.scope_kind='personal' and g.revoked_at is null for no key update;
 if ready then return t;end if;
 perform scope_internal.grant_membership_gate(true);
 if t is null then
  insert into public.tenants(kind,name) values('personal','My cellar') returning id into t;
  insert into public.personal_contexts(id,owner_actor_id) values(t,p_actor);
 end if;
 update public.scope_grants g set can_service=true,can_manage_collection=true
  where g.actor_id=p_actor and g.tenant_id=t and g.scope_kind='personal' and g.revoked_at is null;
 if not found then
  insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_service,can_manage_collection,granted_by_actor_id)
  values(p_actor,t,'personal','personal','owner',true,true,p_actor);
 end if;
 return t;
end $$;

-- The lock that serializes every command of one account, the same one 0175 uses, and then the signed-in account's id.
create function member_internal.lock_account() returns uuid
language plpgsql volatile security definer set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pilot_setup:'||auth.uid()::text,175));
 return setup_internal.require_session();
end $$;

-- Joining, with the person's own session. The account lock makes two joins by one person follow each other, so the second
-- finds the profile and changes nothing. Every refusal but one comes before the grant gate, also a handle that is taken:
-- only when two people pick the same handle at once does the second find out at the insert.
create function public.join_terroir(p_operation_key uuid,p_handle text,p_display_name text,p_old_enough boolean,p_age_version text,
 p_country text,p_agreed boolean,p_consent_version text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare a uuid;req jsonb;prior jsonb;mine public.member_profiles%rowtype;r record;outcome text:='already_joined';
begin
 perform member_internal.lock_account();
 if p_operation_key is null or not member_internal.handle_ok(p_handle) or not member_internal.name_ok(p_display_name)
 or p_old_enough is null or p_agreed is null or coalesce(p_country !~ '^[A-Z]{2}$',true)
 or coalesce(p_age_version !~ '^[a-z0-9-]{1,40}$',true) or coalesce(p_consent_version !~ '^[a-z0-9-]{1,40}$',true) then
  raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 a:=setup_internal.caller_actor(true);
 req:=jsonb_build_array(p_handle,p_display_name,p_old_enough,p_age_version,p_country,p_agreed,p_consent_version);
 prior:=member_internal.replay('PEOPLE',a,'join',p_operation_key,req);
 if prior is not null then return prior;end if;
 select * into mine from public.member_profiles p where p.actor_id=a and p.closed_at is null;
 if not found then
  select * into r from member_internal.rules();
  if p_age_version<>r.age_version or p_consent_version<>r.consent_version then
   raise exception using errcode='PT409',message='PEOPLE_RULES_CHANGED';end if;
  if not p_old_enough then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
  if not p_agreed then raise exception using errcode='42501',message='PEOPLE_CONSENT_NEEDED';end if;
  if member_internal.handle_reserved(p_handle) then raise exception using errcode='22023',message='PEOPLE_HANDLE_RESERVED';end if;
  if exists(select 1 from public.member_profiles p where p.handle=p_handle) then raise exception using errcode='23505',message='PEOPLE_HANDLE_TAKEN';end if;
  insert into public.member_profiles(actor_id,personal_tenant_id,handle,display_name)
   values(a,member_internal.personal_scope(a),p_handle,p_display_name) on conflict (handle) do nothing returning * into mine;
  if mine.member_id is null then raise exception using errcode='23505',message='PEOPLE_HANDLE_TAKEN';end if;
  insert into public.age_confirmations(member_id,rule_version,country,data_region) values(mine.member_id,r.age_version,p_country,r.data_region);
  insert into public.member_consents(member_id,purpose,version,agreed,data_region)
   values(mine.member_id,r.consent_purpose,r.consent_version,true,r.data_region);
  outcome:='joined';
 end if;
 return member_internal.remember(a,'join',p_operation_key,req,jsonb_build_object('version',1,'kind','join','outcome',outcome,
  'tenantId',mine.personal_tenant_id,'profile',member_internal.own_profile(mine)));
end $$;

-- Where the signed-in account stands. It makes no actor, so a page can ask before anybody joins.
create function public.read_my_membership() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=setup_internal.require_session();a public.actors%rowtype;mine public.member_profiles%rowtype;s record;base jsonb;
begin
 select * into a from public.actors x where x.auth_user_id=uid;
 if a.disabled_at is not null then raise exception using errcode='42501',message='SETUP_ACTOR_DISABLED';end if;
 base:=jsonb_build_object('version',1,'view','me','accountId',uid,'marked',member_internal.is_member_account(uid));
 select * into mine from public.member_profiles p where p.actor_id=a.id and p.closed_at is null;
 if not found then return base||jsonb_build_object('state','not_joined');end if;
 select * into s from member_internal.standing(mine.member_id);
 return base||jsonb_build_object('state','joined','tenantId',mine.personal_tenant_id,'profile',member_internal.own_profile(mine),
  'ageConfirmed',s.age_confirmed,'consent',case when s.consent_given then 'given' when s.consent_withdrawn then 'withdrawn' else 'outdated' end);
end $$;

-- No API role reads or writes a table here or runs a private helper. One command and one read, for signed-in people.
alter table public.member_profiles enable row level security;
alter table public.age_confirmations enable row level security;
alter table public.member_consents enable row level security;
revoke all on public.member_profiles,public.age_confirmations,public.member_consents from public,anon,authenticated,service_role;
revoke all on sequence public.age_confirmations_id_seq,public.member_consents_id_seq from public,anon,authenticated,service_role;
revoke all on all tables in schema member_internal from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.read_my_membership(),public.join_terroir(uuid,text,text,boolean,text,text,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.read_my_membership(),public.join_terroir(uuid,text,text,boolean,text,text,boolean,text) to authenticated;
notify pgrst,'reload schema';
