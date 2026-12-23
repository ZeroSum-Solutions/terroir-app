-- Backend C: account 2 creates its own restaurant, which creates its actor. Stays open: no COMMIT here.
begin;
create function pg_temp.answer(p_call text) returns text language plpgsql as $$
begin execute p_call;return 'accepted';exception when others then return sqlstate||' '||sqlerrm;end $$;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1829000-0000-4000-8000-000000000002","role":"authenticated"}',true) claims;
select pg_temp.answer($$select public.pilot_setup_create_restaurant('f1829000-0000-4000-8000-0000000000ab','Race 0182 Second','Second room','[]')$$) answer;
