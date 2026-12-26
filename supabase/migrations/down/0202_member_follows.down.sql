-- Down 0202: 0201 as it was. It stops while anybody follows anyone, or waits to: the older schema has no place for it.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.member_profiles in access exclusive mode;
lock table public.member_blocks,public.member_follows in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.member_follows) then raise exception using errcode='55000',message='MEMBER_FOLLOWS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.follow_member(uuid,uuid),public.unfollow_member(uuid,uuid),public.answer_follow(uuid,uuid,boolean),public.remove_follower(uuid,uuid),
 public.read_my_follows(text,text),member_internal.change_follow(uuid,text,uuid,boolean);
create or replace function member_internal.profile_access(p_viewer uuid,p_member_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when p.audience='everyone' or (p.audience='members' and v.reads) then 'full' when p.audience='followers' and v.reads then 'name_only' end
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s
  cross join lateral (select t.joined and t.age_confirmed reads from member_internal.actor_standing(p_viewer) t) v
 where p.member_id=p_member_id and s.joined and not s.consent_withdrawn and not member_internal.blocked_between(p_viewer,p.actor_id) $$;
create or replace function member_internal.relation(p_viewer uuid,p_member_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$ select jsonb_build_object('iFollow','no','followsMe','no') $$;
-- The triggers go with their function: for a "drop trigger" Supabase also locks its own tables of sign-in and photos.
drop function member_internal.end_follows() cascade;
drop function member_internal.next_version() cascade;
drop table public.member_follows;
delete from public.write_allowances where action in ('follow','answer_follow');
delete from member_internal.requests where kind in ('follow','unfollow','answer_follow','remove_follower');
notify pgrst,'reload schema';
