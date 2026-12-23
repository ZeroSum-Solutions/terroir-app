-- Committed synthetic fixture for the 0182 two-session schedules. Account 1 owns a restaurant, account 2 has no actor,
-- account 3 has an actor that is off. Owner connection on the local candidate stack only. teardown.sql removes it all.
-- The sign-up trigger (0001, 0053) gives each account a restaurant of the older screens with an id of its own choosing.
-- Here, in the transaction that made them, no other one can exist, so each account records the id of its own.
begin;
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,email_confirmed_at)
select ('f1829000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'authenticated','authenticated','race-0182-'||i||'@example.test','{}',jsonb_build_object('restaurant_name','Race 0182 older '||i),now(),now(),now()
from generate_series(1,3) i;
update auth.users u set raw_app_meta_data=jsonb_build_object('race_0182_restaurant',(select m.restaurant_id from public.memberships m where m.user_id=u.id))
where u.id in ('f1829000-0000-4000-8000-000000000001','f1829000-0000-4000-8000-000000000002','f1829000-0000-4000-8000-000000000003');
insert into public.actors(auth_user_id,disabled_at) values('f1829000-0000-4000-8000-000000000003','2026-01-02T03:04:05Z');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1829000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.pilot_setup_create_restaurant('f1829000-0000-4000-8000-0000000000aa','Race 0182 Bistro','Race room','[]')->>'kind' fixture;
commit;
