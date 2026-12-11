begin isolation level read committed;
set local statement_timeout='15s';
set local lock_timeout='10s';
set local idle_in_transaction_session_timeout='30s';
set local application_name='c6-s11-waiter';
select jsonb_build_object('marker','C6_SESSION','application_name',current_setting('application_name'),'pid',pg_backend_pid(),'xid',pg_current_xact_id()::text)::text;
update public.scope_grants
set revoked_at=clock_timestamp(),revoked_by_actor_id='f1532000-0000-4000-8000-000000000001'
where id='f1536000-0000-4000-8000-000000000002' and revoked_at is null and revoked_by_actor_id is null;
commit;
