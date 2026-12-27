-- Down 0201: 0200 as it was. It stops while somebody has blocked or muted anyone: the older schema would show them to each
-- other again, and nobody would be told. Uses of an allowance go; they matter for an hour.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.member_blocks,public.member_mutes,public.surface_switches,public.write_allowances,member_internal.allowance_uses in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.member_blocks) or exists(select 1 from public.member_mutes) then
  raise exception using errcode='55000',message='MEMBER_SAFETY_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.set_member_contact(uuid,text,uuid),public.read_member_contact(uuid),public.read_held_members(text,text);
create or replace function member_internal.assert_can_act(p_actor uuid,p_action text,p_kind text) returns void
language plpgsql volatile security definer set search_path='' as $$
declare s record;
begin
 select * into s from member_internal.actor_standing(p_actor);
 if not s.joined then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 if not s.age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if not s.consent_given then raise exception using errcode='42501',message='PEOPLE_CONSENT_NEEDED';end if;
end $$;
create or replace function member_internal.profile_access(p_viewer uuid,p_member_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when p.audience='everyone' or (p.audience='members' and v.reads) then 'full' when p.audience='followers' and v.reads then 'name_only' end
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s
  cross join lateral (select t.joined and t.age_confirmed reads from member_internal.actor_standing(p_viewer) t) v
 where p.member_id=p_member_id and s.joined and not s.consent_withdrawn $$;
-- The trigger goes with its function: for a "drop trigger" Supabase also locks its own tables of sign-in and photos.
drop function member_internal.forget_held_name() cascade;
drop function member_internal.can_see(uuid,text,uuid),member_internal.can_contact(uuid,uuid),member_internal.page_after(text,text),
 member_internal.page_mark(timestamptz,uuid),member_internal.lock_pair(uuid,uuid),member_internal.use_allowance(uuid,text),member_internal.has_muted(uuid,uuid),member_internal.blocked_between(uuid,uuid);
drop table member_internal.allowance_uses,public.write_allowances,public.surface_switches,public.member_mutes,public.member_blocks;
delete from member_internal.requests where kind in ('block','unblock','mute','unmute');
notify pgrst,'reload schema';
