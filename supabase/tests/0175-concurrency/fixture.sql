-- Committed synthetic fixture for the 0175 two-session schedules: one Auth account that creates its restaurant.
-- Owner connection on the local candidate stack only. teardown.sql removes every row this file makes.
begin;
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,email_confirmed_at)
values('f1759000-0000-4000-8000-000000000001','authenticated','authenticated','race-0175@example.test','{}','{}',now(),now(),now());
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1759000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.pilot_setup_create_restaurant('f1759000-0000-4000-8000-0000000000aa','Race 0175 Bistro','Race room','[]')->>'businessId' business_id;
commit;
