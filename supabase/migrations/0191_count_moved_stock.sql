-- 0191: a sealed count is refused when it can no longer be true.
-- 1. Stock of the same wine moved at that place after the count's snapshot, outside the counted deliveries (another
--    delivery recorded, a bottle opened, a count of a neighbouring delivery). The count's own numbers still pass their own
--    checks, so sending it would add the moved bottles a second time.
-- 2. A newer count of the same delivery at that place stands, including one that found no difference and posted nothing.
-- Both leave nothing behind: no key kept, the session still open. The person starts a new count and sends a corrected number.
-- A session that was already recorded is passed on untouched, so a replayed key is answered as before. Wraps the public command (the 0168 version) and changes nothing inside it.
-- Every stock command of a venue holds that venue's row, and a delivery holds it exclusively (0153), so nothing can be recorded
-- between the check and the count. One gap remains: a delivery whose request started a few milliseconds before the count began, and
-- waited for the venue, is stamped with its start time, which is before the snapshot, and is not seen. Install with callers quiesced.
alter function public.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) rename to pilot_commit_count_before_moved_stock;
revoke all on function stock_internal.pilot_commit_count_before_moved_stock(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare g public.scope_grants%rowtype; ses public.pilot_count_sessions%rowtype;
begin
 g:=stock_internal.lock_exact_count_scope(p_tenant_id,p_venue_id);
 if p_operation_key is not null and jsonb_typeof(p_command)='object' and p_command->'version'='2'::jsonb
 and jsonb_typeof(p_command->'sealedEntries')='array' and jsonb_typeof(p_command->'sessionId')='string'
 and p_command->>'sessionId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 then
 select * into ses from public.pilot_count_sessions where id=(p_command->>'sessionId')::uuid and owner_tenant_id=p_tenant_id
 and venue_id is not distinct from p_venue_id and actor_ref=g.actor_id;
 if found and not exists(select 1 from public.pilot_count_reconciliations where session_id=ses.id) then
 if exists(select 1 from public.pilot_count_lot_snapshots s join public.pilot_count_lot_snapshots t on t.lot_id=s.lot_id and t.account_id=s.account_id and t.session_id<>s.session_id
 join public.pilot_count_reconciliations r on r.session_id=t.session_id where s.session_id=ses.id and r.observed_at>ses.cutoff) then
 raise exception using errcode='PT409',message='PHYSICAL_COUNT_SUPERSEDED'; end if;
 if exists(select 1 from public.pilot_count_lot_snapshots s join public.stock_lots l on l.id=s.lot_id
 join public.stock_balances b on b.account_id=s.account_id join public.stock_lots o on o.id=b.lot_id and o.package_id=l.package_id
 where s.session_id=ses.id and b.updated_at>ses.cutoff
 and not exists(select 1 from public.pilot_count_lot_snapshots t where t.session_id=ses.id and t.lot_id=b.lot_id and t.account_id=b.account_id)) then
 raise exception using errcode='PT409',message='PHYSICAL_COUNT_STOCK_MOVED'; end if;
 end if; end if;
 return stock_internal.pilot_commit_count_before_moved_stock(p_tenant_id,p_venue_id,p_operation_key,p_command);
end $$;
revoke all on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
