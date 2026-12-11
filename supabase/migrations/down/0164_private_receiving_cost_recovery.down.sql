-- Disposable owned target only; quiesced callers, one stop-on-error transaction.
-- Reverse dependent 0167/0166 before 0164. Never delete retained private recovery.
select scope_internal.grant_membership_gate(true);
do $$begin
 if to_regclass('public.pilot_pos_mapping_series') is not null
 or to_regprocedure('public.pilot_commit_pos_mapping(uuid,uuid,uuid,jsonb)') is not null
 or to_regprocedure('stock_internal.pos_c5_lock_actor()') is not null
 or to_regclass('public.pilot_venue_place_creations') is not null
 or to_regprocedure('public.pilot_commit_venue_place(uuid,uuid,uuid,jsonb)') is not null
 or to_regprocedure('stock_internal.lock_venue_place_scope(uuid,uuid,text)') is not null
 or exists(select 1 from pg_catalog.pg_proc p where p.oid not in
 ('stock_internal.lock_receiving_authority(uuid,uuid)'::regprocedure,'scope_internal.guard_scope_grant_membership()'::regprocedure,
 'stock_internal.guard_receiving_cost_reservation()'::regprocedure)
 and p.prosrc ~ '(^|[^a-zA-Z0-9_])grant_membership_gate[[:space:]]*\(') then
 raise exception using errcode='55000',message='SCOPE_GRANTS_GATE_REQUIRES_REVERSE_DOWN';end if;
end $$;
lock table public.pilot_receiving_cost_drafts in access exclusive mode;
do $$begin if exists(select 1 from public.pilot_receiving_cost_drafts) then
 raise exception using errcode='55000',message='RECEIVING_COST_DOWN_REQUIRES_EMPTY_EXTENSION';end if;end $$;
drop trigger stock_receiving_cost_prepared_integrity on public.stock_operations;
drop trigger stock_receiving_cost_reservation on public.stock_operations;
drop function stock_internal.check_receiving_cost_reservation();
drop function stock_internal.guard_receiving_cost_reservation();
drop function stock_internal.assert_receiving_cost_result(uuid,uuid,uuid,jsonb,jsonb);
drop function stock_internal.lock_receiving_cost_key(uuid,uuid,uuid);
drop function stock_internal.receiving_cost_payload(uuid,uuid,uuid,jsonb);
drop function public.pilot_commit_prepared_receiving_cost(uuid,uuid,uuid,integer,jsonb);
drop function public.pilot_write_receiving_cost_draft(uuid,uuid,uuid,integer,text,jsonb);
drop function public.pilot_read_receiving_cost_draft(uuid,uuid,uuid);
drop function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb);
alter function stock_internal.pilot_commit_receipt_before_cost_recovery(uuid,uuid,uuid,jsonb) rename to pilot_commit_receipt;
alter function stock_internal.pilot_commit_receipt(uuid,uuid,uuid,jsonb) set schema public;
revoke all on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;
drop function stock_internal.receiving_cost_response(public.pilot_receiving_cost_drafts);
drop table public.pilot_receiving_cost_drafts;
drop function stock_internal.valid_receiving_cost_submission(jsonb,jsonb);
drop function stock_internal.valid_receiving_cost_draft(jsonb,uuid,uuid);
drop function stock_internal.receiving_cost_minor(text,text);
drop function stock_internal.lock_receiving_cost_scope(uuid,uuid);
drop function stock_internal.lock_receiving_authority(uuid,uuid);
drop trigger scope_grants_membership_gate on public.scope_grants;
drop function scope_internal.guard_scope_grant_membership();
-- No CASCADE: undeclared dependencies must also prevent removal.
drop function scope_internal.grant_membership_gate(boolean);
notify pgrst,'reload schema';
