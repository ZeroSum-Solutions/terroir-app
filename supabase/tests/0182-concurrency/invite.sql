-- Backend C: the owner gives account 2 access, which creates its actor. Stays open: no COMMIT here.
begin;
create function pg_temp.answer(p_call text) returns text language plpgsql as $$
begin execute p_call;return 'accepted';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.business() returns uuid language sql security definer as $$ select g.tenant_id from public.scope_grants g
 join public.actors a on a.id=g.actor_id where a.auth_user_id='f1829000-0000-4000-8000-000000000001' and g.role_label='owner' and g.revoked_at is null $$;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1829000-0000-4000-8000-000000000001","role":"authenticated"}',true) claims;
select pg_temp.answer($$select public.pilot_team_set_access(pg_temp.business(),null,'race-0182-2@example.test','owner')$$) answer;
