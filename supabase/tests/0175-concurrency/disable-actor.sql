-- Backend M: an operator disabling the fixture account while A is open. It must wait for A (A holds actor SHARE),
-- which the observer proves with pg_blocking_pids. The controller rolls M back after A ends.
begin;
set local application_name='terroir-0175-M';
update public.actors set disabled_at=now() where auth_user_id='f1759000-0000-4000-8000-000000000001' returning 'disable_done' done;
