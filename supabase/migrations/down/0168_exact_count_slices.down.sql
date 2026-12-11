-- Quiesced owned target, reverse dependent chain, one stop-on-error transaction.
select scope_internal.grant_membership_gate(true);
lock table public.pilot_count_exact_selectors,public.pilot_count_sessions in access exclusive mode;
do $$begin
 if exists(select 1 from public.pilot_count_exact_selectors) or exists(select 1 from public.pilot_count_sessions) then
 raise exception using errcode='55000',message='EXACT_COUNT_DOWN_REQUIRES_EMPTY_SESSIONS';end if;
end $$;
drop function public.pilot_begin_count(uuid,uuid,uuid,jsonb);
drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_begin_count_before_exact_slices(uuid,uuid,uuid,jsonb) rename to pilot_begin_count;
alter function stock_internal.pilot_begin_count(uuid,uuid,uuid,jsonb) set schema public;
alter function stock_internal.pilot_commit_count_before_exact_slices(uuid,uuid,uuid,jsonb) rename to pilot_commit_count;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema public;
revoke all on function public.pilot_begin_count(uuid,uuid,uuid,jsonb),public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_begin_count(uuid,uuid,uuid,jsonb),public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
drop trigger pilot_count_exact_bottle_integrity on public.pilot_count_bottle_snapshots;
drop trigger pilot_count_exact_lot_integrity on public.pilot_count_lot_snapshots;
drop trigger pilot_count_exact_reconciliation_integrity on public.pilot_count_reconciliations;
drop trigger pilot_count_exact_selectors_capture on public.pilot_count_exact_selectors;
drop function stock_internal.capture_exact_count_selector();
drop trigger pilot_count_exact_selectors_integrity on public.pilot_count_exact_selectors;
drop function stock_internal.exact_count_selector_changed();
drop function stock_internal.check_operation(uuid);
alter function stock_internal.check_operation_before_exact_slices(uuid) rename to check_operation;
drop table public.pilot_count_exact_selectors;
drop function stock_internal.exact_count_selector(jsonb);
drop function stock_internal.assert_exact_count_command(jsonb,uuid,uuid,uuid,uuid);
drop function stock_internal.lock_exact_count_scope(uuid,uuid);
notify pgrst,'reload schema';
