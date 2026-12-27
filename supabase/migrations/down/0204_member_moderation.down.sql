-- Down 0204: 0203 as it was. It stops once a moderator exists or anything was decided: hidden items would show again and
-- suspended people could write again.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.member_profiles,public.content_reports,public.moderation_actions,public.moderator_grants in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.moderation_actions) or exists(select 1 from public.moderator_grants) then
  raise exception using errcode='55000',message='MEMBER_MODERATION_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop function public.decide_case(uuid,text,uuid,text,text,integer,text,integer,integer,integer);
create or replace function member_internal.is_hidden(p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$ select false $$;
create or replace function member_internal.reports_closed(p_kind text,p_item uuid) returns integer
language sql stable security definer set search_path='' as $$ select 0 $$;
create or replace function member_internal.person(p_member_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when not s.joined then jsonb_build_object('state','former')
  when s.consent_withdrawn then jsonb_build_object('state','hidden','memberId',p_member_id)
  else (select jsonb_build_object('state','member','memberId',p.member_id,'handle',p.handle,'displayName',p.display_name)
   from public.member_profiles p where p.member_id=p_member_id) end
 from member_internal.standing(p_member_id) s $$;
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
create or replace function member_internal.profile_access(p_viewer uuid,p_member_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when p.audience='everyone' or (p.audience='members' and v.reads) then 'full'
   when p.audience='followers' and v.reads then case when member_internal.relation(p_viewer,p_member_id)->>'iFollow'='yes' then 'full' else 'name_only' end end
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s
  cross join lateral (select t.joined and t.age_confirmed reads from member_internal.actor_standing(p_viewer) t) v
 where p.member_id=p_member_id and s.joined and not s.consent_withdrawn and not member_internal.blocked_between(p_viewer,p.actor_id) $$;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
  return coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false);
 end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;
-- The triggers go with their function: for a "drop trigger" Supabase also locks its own tables of sign-in and photos.
drop function member_internal.refuse_suspended() cascade;
drop function member_internal.case_facts(text,uuid),member_internal.can_review_photo(uuid,uuid),member_internal.is_evidence(uuid),
 member_internal.can_review(uuid,text,uuid),member_internal.review_refusal(uuid,text,uuid),member_internal.moderator_refusal(uuid),member_internal.is_party(uuid,text,uuid),
 member_internal.is_suspended(uuid),member_internal.suspensions(uuid);
drop table public.moderation_actions,public.moderator_grants;
alter table public.content_reports drop constraint content_reports_author_known;
delete from member_internal.requests where kind='decide';
notify pgrst,'reload schema';
