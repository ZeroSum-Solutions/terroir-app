-- Down 0199: no members. It stops while anybody has joined: their age confirmation, consent and profile are theirs, and
-- the older schema cannot hold them. The accounts that 0198 announced stay.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.personal_contexts,public.member_profiles,public.age_confirmations,public.member_consents,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.member_profiles) then raise exception using errcode='55000',message='MEMBER_PROFILES_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.join_terroir(uuid,text,text,boolean,text,text,boolean,text),public.read_my_membership(),member_internal.own_profile(public.member_profiles),
 member_internal.personal_scope(uuid),member_internal.remember(uuid,text,uuid,jsonb,jsonb),member_internal.replay(text,uuid,text,uuid,jsonb),
 member_internal.request_digest(jsonb),member_internal.actor_standing(uuid),member_internal.standing(uuid),member_internal.lock_account();
drop table member_internal.requests,public.age_confirmations,public.member_consents,public.member_profiles;
drop function member_internal.append_only(),member_internal.name_ok(text),member_internal.ignorable(integer),member_internal.handle_reserved(text),member_internal.handle_ok(text),member_internal.rules();
notify pgrst,'reload schema';
