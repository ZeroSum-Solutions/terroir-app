-- One session. A setup call under REPEATABLE READ is refused before any table row is read or locked (25001), so no check in
-- 0175 can run against a snapshot older than the lock it took. Rolled back.
begin isolation level repeatable read;
set local application_name='terroir-0175-rr';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1759000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $rr$ begin
 begin perform public.pilot_setup_status(); raise exception 'RR_ADMITTED status';
 exception when sqlstate '25001' then if sqlerrm<>'SETUP_READ_COMMITTED_REQUIRED' then raise; end if; end;
 begin perform public.pilot_setup_add_venue(gen_random_uuid(),(select tenant_id from public.scope_grants limit 0),'Never',null); raise exception 'RR_ADMITTED add_venue';
 exception when sqlstate '25001' then if sqlerrm<>'SETUP_READ_COMMITTED_REQUIRED' then raise; end if; end;
 raise notice 'RR_REFUSED both';
end $rr$;
rollback;
