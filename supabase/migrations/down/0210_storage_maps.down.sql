-- Down 0210: 0209 as it was. It stops while a unit is there, or a bottle ever had a slot, or an answer about a map is kept.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.actors in access exclusive mode;
lock table public.tenants,public.personal_contexts,public.custody_locations,public.physical_bottles,public.storage_units,public.slot_placements,public.slot_events,
 public.write_allowances,member_internal.allowance_uses,member_internal.requests in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.storage_units) or exists(select 1 from public.slot_events) or exists(select 1 from member_internal.requests where kind='storage_map') then raise exception using errcode='55000',message='STORAGE_MAPS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
drop trigger physical_bottles_empty_slot_trg on public.physical_bottles;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
  return not member_internal.is_hidden(p_kind,p_item) and (
   coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false));
 end if;
 -- Everyone, while the page itself stands. One that was merged is gone: a lane asks wine_now first.
 if p_kind='wine_page' then return exists(select 1 from member_internal.wine_now(p_item,null) n where n.wine_id=p_item);end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;
create or replace function member_internal.end_membership(p_actor uuid,p_account_goes boolean) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare gone uuid;
begin
 update public.member_profiles p set closed_at=greatest(clock_timestamp(),p.joined_at),display_name=null,version=p.version+1
  where p.actor_id=p_actor and p.closed_at is null returning p.member_id into gone;
 if p_account_goes then perform member_internal.remove_member_media(p_actor);end if;
 delete from member_internal.requests x where x.actor_id=p_actor and (p_account_goes or x.kind not in ('upload_media','delete_media','link_wine','unlink_wine'));
 return gone is not null;
end $$;
drop function public.run_storage_command(uuid,uuid,jsonb),member_internal.arrange_bottles(public.storage_units,jsonb,timestamptz),member_internal.assert_storage_place(uuid,uuid),
 member_internal.slots_after(uuid,jsonb),member_internal.bottle_spot(uuid),member_internal.empty_slot(),member_internal.leave_slots(uuid[],text,timestamptz);
drop table public.slot_events,public.slot_placements,public.storage_units;
drop function member_internal.slot_name(jsonb,integer,integer,integer),member_internal.has_slot(jsonb,integer,integer,integer),member_internal.storage_command_ok(jsonb),
 member_internal.address_ok(jsonb),member_internal.corners_ok(jsonb),member_internal.grid_ok(jsonb,boolean),member_internal.has_keys(jsonb,text[]),
 member_internal.id_ok(jsonb),member_internal.whole_between(jsonb,integer,integer);
delete from public.write_allowances where action='storage_map';
delete from member_internal.requests where kind='storage_map';
notify pgrst,'reload schema';
