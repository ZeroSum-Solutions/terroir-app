-- Down 0197: a counted delivery is refused again, as 0193 left it. No stored row is changed.
-- It stops while a correction of a counted delivery is recorded: those rows are history, and the older schema cannot hold them.
select scope_internal.grant_membership_gate(true);
lock table public.stock_operations in access exclusive mode;
do $$ begin if exists(select 1 from public.stock_operations where kind in ('count_set_aside','count_carry')) then
 raise exception using errcode='55000',message='COUNT_CORRECTIONS_RECORDED';end if;end $$;
drop function public.pilot_receipt_corrections(uuid,uuid,uuid[]);
create or replace function public.pilot_commit_receipt(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare result_value jsonb;known boolean;
begin
 -- A reverse or replace takes the same locks as the command it wraps, in the same order (the person's grants as 0164 takes them,
 -- the business, the venue), before this function looks at whether its key was used. A retry of a correction that is still running
 -- waits here for the first call to end, then sees its key and gets the stored answer, whatever was counted in between. The same
 -- order keeps two corrections from waiting on each other. A person with no right to correct at this place locks no business or
 -- venue here and is refused by the command itself.
 if p_command->>'kind' in ('reverse','replace') then
  perform stock_internal.lock_receiving_authority(p_business_id,p_venue_id);
  if exists(select 1 from public.scope_grants sg where sg.actor_id=scope_internal.current_actor_id() and sg.tenant_id=p_business_id
   and sg.revoked_at is null and sg.can_correct and (sg.scope_kind='business_all' or (sg.scope_kind='venue' and sg.venue_id=p_venue_id))) then
   perform 1 from public.tenants t join public.businesses b on b.id=t.id
    where t.id=p_business_id and t.kind='business' and t.archived_at is null for update of t;
   if found then
    perform 1 from public.venues v where v.id=p_venue_id and v.business_id=p_business_id and v.archived_at is null for update;
   end if;
  end if;
 end if;
 -- A key recorded before this call is a replay: its first answer stands, whatever was counted since.
 known:=exists(select 1 from public.stock_operations so where so.owner_tenant_id=p_business_id and so.venue_id=p_venue_id and so.operation_key=p_operation_key);
 result_value:=stock_internal.pilot_commit_receipt_before_counted_delivery(p_business_id,p_venue_id,p_operation_key,p_command);
 if not known and p_command->>'kind' in ('reverse','replace')
 and stock_internal.receipt_counted(p_business_id,(p_command->>'receipt_id')::uuid) then
 raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE'; end if;
 return result_value;
end $$;
revoke all on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_operation_before_count_correction(uuid) rename to check_operation;
drop function stock_internal.check_count_restated(public.stock_operations);
drop function stock_internal.restate_count(uuid,uuid,public.scope_grants,text,uuid,uuid,uuid,bigint,jsonb);
drop function stock_internal.count_carried(uuid,uuid);
drop function stock_internal.count_correction_key(uuid,text);
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link',
 'pos_import','pos_import_v2','pos_mapping','venue_place_create','venue_sealed_move','bottle_disposal','pour_comp',
 'physical_materialize_batch','venue_sealed_batch_move'));
notify pgrst,'reload schema';
