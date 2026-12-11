-- Root-owned privileged revocation session. Run on a separately prepared synthetic target/schedule.
begin;
set local statement_timeout='15s';
set local lock_timeout='10s';
update public.scope_grants set revoked_at=clock_timestamp(),revoked_by_actor_id='f1532000-0000-4000-8000-000000000001'
 where id='f1536000-0000-4000-8000-000000000001';
select pg_sleep(3);
commit;
