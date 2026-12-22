-- Backend A: an owner setup write as the fixture account, left open so it keeps its actor SHARE lock.
-- With H holding KEY SHARE it must return at once (SHARE and KEY SHARE do not conflict). The controller rolls A back.
begin;
set local application_name='terroir-0175-A';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1759000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.pilot_setup_update_venue((s->'owned'->0->>'businessId')::uuid,(s->'owned'->0->'venues'->0->>'venueId')::uuid,null,'["Race shelf"]')->>'kind' setup_done
 from (select public.pilot_setup_status() s) x;
