-- Committed synthetic fixture for the 0183 two-session schedules: two Auth accounts, one restaurant they both own, one wine.
-- Owner connection on the local candidate stack only. teardown.sql removes every row this file makes.
begin;
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,email_confirmed_at) values
 ('f1839000-0000-4000-8000-000000000001','authenticated','authenticated','race-0183-1@example.test','{}','{}',now(),now(),now()),
 ('f1839000-0000-4000-8000-000000000002','authenticated','authenticated','race-0183-2@example.test','{}','{}',now(),now(),now());
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1839000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.pilot_setup_create_restaurant('f1839000-0000-4000-8000-0000000000aa','Race 0183 Bistro','Race room','[]')->>'businessId' business_id;
select public.pilot_setup_add_wines('f1839000-0000-4000-8000-0000000000ab',(s->'owned'->0->>'businessId')::uuid,(s->'owned'->0->'venues'->0->>'venueId')::uuid,
 '[{"producer":"Race 0183 producer","wine":"Race 0183 wine","vintageKind":"non_vintage","volumeMl":750}]')->>'kind' wines_added
 from (select public.pilot_setup_status() s) x;
select public.pilot_team_set_access((s->'owned'->0->>'businessId')::uuid,null,'race-0183-2@example.test','owner')->>'kind' second_owner
 from (select public.pilot_setup_status() s) x;
commit;
