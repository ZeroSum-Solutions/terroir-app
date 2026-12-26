-- 0202: who follows whom. The contract is src/domains/pilot/people/port.ts. Wines and producers are followed through
-- tables of their own, in the migrations that make them.
-- Additive. Requires 0201, and replaces two of 0200's helpers: relation, and profile_access (a follower who got a yes sees
-- a profile for followers).
--
-- A follow is between two open profiles, by member id. It ends when either profile closes and when either person blocks
-- the other, on whatever path: two triggers see to that. Unblocking brings nothing back.
-- Besides that, a person who joins again gets a profile whose version goes on from the closed one's.
--
-- Refusals (SQLSTATE, message), besides those of 0199 to 0201:
--   22023 PEOPLE_SELF
--   42501 PEOPLE_NOT_FOUND          following somebody whose page can't be opened, whatever the reason
--   PT409 PEOPLE_REQUEST_GONE       the request that is answered no longer waits, or never did
do $$begin
 if to_regprocedure('member_internal.lock_pair(uuid,uuid)') is null then
  raise exception using errcode='55000',message='MEMBER_FOLLOWS_REQUIRES_0201';end if;
end $$;

-- since: when it was asked, and from the yes on, when that was given.
create table public.member_follows (
 follower_id uuid not null references public.member_profiles(member_id) on delete restrict,
 followed_id uuid not null references public.member_profiles(member_id) on delete restrict,
 state text not null check(state in ('requested','yes')),
 since timestamptz not null default clock_timestamp(),
 primary key(follower_id,followed_id),
 check(follower_id<>followed_id)
);
create index member_follows_followed_idx on public.member_follows(followed_id,state,since desc,follower_id);
create index member_follows_follower_idx on public.member_follows(follower_id,state,since desc,followed_id);
insert into public.write_allowances(action,hourly) values('follow',60),('answer_follow',120);

create function member_internal.end_follows() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='member_blocks' then
  delete from public.member_follows f using public.member_profiles a,public.member_profiles b
   where a.member_id=f.follower_id and b.member_id=f.followed_id and ((a.actor_id=new.blocker_actor_id and b.actor_id=new.blocked_actor_id)
    or (a.actor_id=new.blocked_actor_id and b.actor_id=new.blocker_actor_id));
 else
  delete from public.member_follows f where f.follower_id=new.member_id or f.followed_id=new.member_id;
 end if;
 return null;
end $$;
create trigger member_blocks_end_follows_trg after insert on public.member_blocks for each row execute function member_internal.end_follows();
create trigger member_profiles_end_follows_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_follows();

-- A page is saved under the number of the version it was opened on, and names no profile. So a new profile goes on counting
-- where the closed ones of that person stopped, or a page left open on an older one could save over it. A higher number that
-- the row brings along stays, and a closed row is stored as it is, so a restore changes no version.
create function member_internal.next_version() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 new.version:=greatest(new.version,(select max(p.version)+1 from public.member_profiles p where p.actor_id=new.actor_id and p.closed_at is not null));
 return new;
end $$;
create trigger member_profiles_next_version_trg before insert on public.member_profiles
 for each row when (new.closed_at is null) execute function member_internal.next_version();

create or replace function member_internal.relation(p_viewer uuid,p_member_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('iFollow',coalesce(max(f.state) filter(where f.followed_id=p_member_id),'no'),
  'followsMe',coalesce(max(f.state) filter(where f.follower_id=p_member_id),'no'))
 from public.member_profiles me join public.member_follows f on (f.follower_id=me.member_id and f.followed_id=p_member_id) or (f.follower_id=p_member_id and f.followed_id=me.member_id)
 where me.actor_id=p_viewer and me.closed_at is null $$;

-- 0201's with follows.
create or replace function member_internal.profile_access(p_viewer uuid,p_member_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when p.audience='everyone' or (p.audience='members' and v.reads) then 'full'
   when p.audience='followers' and v.reads then case when member_internal.relation(p_viewer,p_member_id)->>'iFollow'='yes' then 'full' else 'name_only' end end
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s
  cross join lateral (select t.joined and t.age_confirmed reads from member_internal.actor_standing(p_viewer) t) v
 where p.member_id=p_member_id and s.joined and not s.consent_withdrawn and not member_internal.blocked_between(p_viewer,p.actor_id) $$;

-- Follow, unfollow, answer a request, and remove a follower. Following and a "yes" are writes, so they ask assert_can_act.
-- The rest take something back and go by the row alone: they answer the same for any id, real or not.
create function member_internal.change_follow(p_key uuid,p_kind text,p_member_id uuid,p_accept boolean) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;req jsonb:=jsonb_build_array(p_member_id,p_accept);prior jsonb;access text;open_to text;
begin
 if p_key is null or p_member_id is null or coalesce(p_kind not in ('follow','unfollow','answer_follow','remove_follower'),true)
  or (p_kind='answer_follow' and p_accept is null) then
  raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('PEOPLE',mine.actor_id,p_kind,p_key,req);
 if prior is not null then return prior;end if;
 perform member_internal.lock_pair(mine.actor_id,p_member_id);
 if p_kind='follow' or p_accept then perform member_internal.assert_can_act(mine.actor_id,p_kind,null);end if;
 if p_kind='follow' then
  if p_member_id=mine.member_id then raise exception using errcode='22023',message='PEOPLE_SELF';end if;
  access:=member_internal.profile_access(mine.actor_id,p_member_id);
  if access is null then raise exception using errcode='42501',message='PEOPLE_NOT_FOUND';end if;
  select p.audience into open_to from public.member_profiles p where p.member_id=p_member_id;
  insert into public.member_follows as f(follower_id,followed_id,state)
   values(mine.member_id,p_member_id,case when open_to in ('everyone','members') then 'yes' else 'requested' end)
   on conflict (follower_id,followed_id) do update set state='yes',since=excluded.since where f.state='requested' and excluded.state='yes';
 elsif p_kind='unfollow' then
  delete from public.member_follows f where f.follower_id=mine.member_id and f.followed_id=p_member_id;
 elsif p_kind='remove_follower' then
  delete from public.member_follows f where f.follower_id=p_member_id and f.followed_id=mine.member_id;
 else
  if p_accept then update public.member_follows f set state='yes',since=clock_timestamp() where f.follower_id=p_member_id and f.followed_id=mine.member_id and f.state='requested';
  else delete from public.member_follows f where f.follower_id=p_member_id and f.followed_id=mine.member_id and f.state='requested';end if;
  if not found then raise exception using errcode='PT409',message='PEOPLE_REQUEST_GONE';end if;
 end if;
 return member_internal.remember(mine.actor_id,p_kind,p_key,req,jsonb_build_object('version',1,'kind',p_kind,'memberId',p_member_id,
  'relation',member_internal.relation(mine.actor_id,p_member_id)));
end $$;

create function public.follow_member(p_operation_key uuid,p_member_id uuid) returns jsonb language sql volatile security definer set search_path='' as $$
 select member_internal.change_follow(p_operation_key,'follow',p_member_id,null) $$;
create function public.unfollow_member(p_operation_key uuid,p_member_id uuid) returns jsonb language sql volatile security definer set search_path='' as $$
 select member_internal.change_follow(p_operation_key,'unfollow',p_member_id,null) $$;
create function public.answer_follow(p_operation_key uuid,p_member_id uuid,p_accept boolean) returns jsonb language sql volatile security definer set search_path='' as $$
 select member_internal.change_follow(p_operation_key,'answer_follow',p_member_id,p_accept) $$;
create function public.remove_follower(p_operation_key uuid,p_member_id uuid) returns jsonb language sql volatile security definer set search_path='' as $$
 select member_internal.change_follow(p_operation_key,'remove_follower',p_member_id,null) $$;

-- The reader's own lists, 50 at a time, newest first. Nobody sees another person's. Whoever is gone is left out, also while
-- the account is only turned off: nextCursor would give out the id that a former person doesn't have any more.
create function public.read_my_follows(p_view text,p_after text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();mark record;page jsonb;
begin
 if coalesce(p_view not in ('followers','following','requests'),true) then raise exception using errcode='22023',message='PEOPLE_REQUEST_INVALID';end if;
 select * into mark from member_internal.page_after('PEOPLE',p_after);
 -- Each part stops at 51 rows by itself, so a page of a long list reads its own rows only.
 with listed as (
  select r.*,row_number() over(order by r.since desc,r.other) n from (
   (select f.follower_id as other,f.since from public.member_follows f
     where p_view in ('followers','requests') and f.followed_id=mine.member_id and f.state=case p_view when 'requests' then 'requested' else 'yes' end
      and f.since<=mark.at and (f.since<mark.at or f.follower_id>mark.id) and (member_internal.standing(f.follower_id)).joined
     order by f.since desc,f.follower_id limit 51)
   union all
   (select f.followed_id,f.since from public.member_follows f
     where p_view='following' and f.follower_id=mine.member_id and f.state='yes'
      and f.since<=mark.at and (f.since<mark.at or f.followed_id>mark.id) and (member_internal.standing(f.followed_id)).joined
     order by f.since desc,f.followed_id limit 51)) r
 )
 select jsonb_build_object('people',coalesce(jsonb_agg(jsonb_build_object('person',member_internal.person(l.other),'since',member_internal.moment(l.since)) order by l.n)
   filter(where l.n<=50),'[]'),
  'nextCursor',case when count(*)>50 then (select member_internal.page_mark(x.since,x.other) from listed x where x.n=50) end) into page from listed l;
 return jsonb_build_object('version',1,'view',p_view,'accountId',auth.uid())||page;
end $$;

alter table public.member_follows enable row level security;
revoke all on public.member_follows from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.follow_member(uuid,uuid),public.unfollow_member(uuid,uuid),public.answer_follow(uuid,uuid,boolean),
 public.remove_follower(uuid,uuid),public.read_my_follows(text,text) from public,anon,authenticated,service_role;
grant execute on function public.follow_member(uuid,uuid),public.unfollow_member(uuid,uuid),public.answer_follow(uuid,uuid,boolean),
 public.remove_follower(uuid,uuid),public.read_my_follows(text,text) to authenticated;
notify pgrst,'reload schema';
