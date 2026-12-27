-- Down 0200: 0199 as it was. Profiles, age and consent rows stay, and a closed profile stays closed.
lock table public.actors in access exclusive mode;
drop function public.confirm_member_age(uuid,boolean,text,text),public.save_member_profile(uuid,bigint,text,text),
 public.set_member_consent(uuid,boolean,text),public.close_membership(uuid),public.read_member_profile(uuid),public.find_members(text),
 public.read_member_records(),public.public_member_profile(uuid);
-- The trigger goes with its function: for a "drop trigger" Supabase also locks its own tables of sign-in and photos.
drop function member_internal.end_with_account() cascade;
-- The stored answers of these commands go: they serve only a request that is sent twice. Closing also stores one for an
-- account that never joined, and 0199's down file looks for profiles only. The lock above waited for every such command.
delete from member_internal.requests where kind in ('confirm_age','save_profile','set_consent','delete_account');
create or replace function setup_internal.disable_actor_with_account() returns trigger
language plpgsql volatile security definer set search_path='' as $$
begin
 update public.actors a set disabled_at=now() where a.auth_user_id=new.id and a.disabled_at is null;
 return null;
end $$;
drop function member_internal.person_page(uuid,uuid),member_internal.writer_profile(),member_internal.reader_profile(),
 member_internal.assert_can_act(uuid,text,text),member_internal.profile_access(uuid,uuid),member_internal.relation(uuid,uuid),
 member_internal.end_membership(uuid,boolean),member_internal.person(uuid),member_internal.moment(timestamptz);
notify pgrst,'reload schema';
