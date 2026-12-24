-- 0194: a count is refused when it would add bottles to a delivery that was taken back or replaced.
-- A correction retires the bottles of a delivery and zeroes its stock, but a count sent for it afterwards (from a stale
-- plan, or straight to the API) could raise it from zero again: bottles of a delivery that no longer exists. A count that
-- lowers it, or finds it at zero, is still recorded: it adds nothing. A replacement delivery and a delivery that stands count as before.
-- The check runs after the count command it wraps (0191, which wraps 0168), so a wrong account, an invalid command, a used key,
-- a replay and the 0191 refusals are answered first, and when it refuses everything that command wrote is undone with it:
-- no key is kept and the session stays open. A replayed key returns its first answer.
-- The code is PHYSICAL_COUNT_DELIVERY_REVERSED, 22023 like the other refusals that are not about a stale snapshot.
create function stock_internal.lot_delivery_reversed(p_lot uuid) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id
 join public.stock_movements m on m.receipt_id=rl.receipt_id and m.owner_tenant_id=l.owner_tenant_id and m.kind='receive'
 join public.stock_movements r on r.reverses_movement_id=m.id and r.owner_tenant_id=m.owner_tenant_id
 where l.id=p_lot) $$;
revoke all on function stock_internal.lot_delivery_reversed(uuid) from public,anon,authenticated,service_role;

alter function public.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) rename to pilot_commit_count_before_reversed_delivery;
revoke all on function stock_internal.pilot_commit_count_before_reversed_delivery(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare result_value jsonb;
begin
 result_value:=stock_internal.pilot_commit_count_before_reversed_delivery(p_tenant_id,p_venue_id,p_operation_key,p_command);
 if result_value->'replayed'='false'::jsonb and exists(select 1 from public.stock_operations so
 join public.stock_movements m on m.operation_id=so.id and m.owner_tenant_id=so.owner_tenant_id and m.kind='count'
 join public.stock_postings p on p.movement_id=m.id and p.owner_tenant_id=m.owner_tenant_id and p.quantity_delta>0
 join public.stock_accounts a on a.id=p.account_id and a.kind<>'external_receipt'
 where so.owner_tenant_id=p_tenant_id and so.venue_id is not distinct from p_venue_id and so.operation_key=p_operation_key
 and stock_internal.lot_delivery_reversed(p.lot_id)) then
 raise exception using errcode='22023',message='PHYSICAL_COUNT_DELIVERY_REVERSED'; end if;
 return result_value;
end $$;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
