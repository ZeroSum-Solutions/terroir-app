-- 0193: a delivery that a standing count includes is not taken back or replaced.
-- A person's correction of a delivery (reverse or replace) retires its bottles. A count of those bottles that stands would then
-- stand on bottles that are gone, and "six received, six counted, corrected to eight" ends with stock saying eight. The person
-- counts the difference instead. The refusal is the code the screen already knows for a delivery that cannot be corrected,
-- STOCK_REVERSAL_UNAVAILABLE, with its screen words; no screen changes. This is the safe default: if the owner would rather let
-- a counted delivery be corrected, the correction would also have to restate the count, which needs a different design.
-- A count stands unless it is an assistant count that was undone, or the count that undid it (the same rule as 0187 and 0191).
-- A delivery is included when any session that holds one of its lots, or one of its bottles, has a count recorded that stands.
-- The correction command runs first, so a wrong account, an invalid command, a used key and a replay are answered as before:
-- a key answered before is answered again, also after a count. When the check refuses, everything the correction wrote is
-- undone with it. The check runs after the correction took its locks, which include the venue row the count commit also takes.
-- Known limit: a delivery that was counted and then replaced before this migration leaves a replacement no count includes,
-- so it can still be corrected; counting it closes that.
create function stock_internal.count_stands(p_operation uuid) returns boolean language sql stable set search_path='' as $$
 select not exists(select 1 from public.stock_operations so join public.agent_proposals ap on ap.owner_tenant_id=so.owner_tenant_id
 and so.venue_id is not null and ap.venue_id=so.venue_id and ap.kind='count.commit' and ap.undo_state='undone'
 and so.operation_key in (ap.operation_key,ap.undo_operation_key) where so.id=p_operation) $$;
create function stock_internal.receipt_counted(p_tenant uuid,p_receipt uuid) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from public.pilot_count_reconciliations r where stock_internal.count_stands(r.operation_id)
 and exists(select 1 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id
 where rl.receipt_id=p_receipt and rl.owner_tenant_id=p_tenant and l.owner_tenant_id=p_tenant
 and (exists(select 1 from public.pilot_count_lot_snapshots s where s.session_id=r.session_id and s.lot_id=l.id)
 or exists(select 1 from public.pilot_count_bottle_snapshots s join public.physical_bottles b on b.id=s.bottle_id
 where s.session_id=r.session_id and b.lot_id=l.id)))) $$;
revoke all on function stock_internal.count_stands(uuid),stock_internal.receipt_counted(uuid,uuid) from public,anon,authenticated,service_role;

alter function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_receipt(uuid,uuid,uuid,jsonb) rename to pilot_commit_receipt_before_counted_delivery;
revoke all on function stock_internal.pilot_commit_receipt_before_counted_delivery(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_receipt(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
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

-- The assistant's own undo of a delivery, and the flag that offers it, see a person's count as closing the delivery too.
alter function agent_internal.receipt_counted(uuid,uuid) rename to receipt_counted_before_person_count;
create function agent_internal.receipt_counted(t uuid,receipt uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select agent_internal.receipt_counted_before_person_count(t,receipt) or stock_internal.receipt_counted(t,receipt) $$;
revoke all on function agent_internal.receipt_counted_before_person_count(uuid,uuid),agent_internal.receipt_counted(uuid,uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
