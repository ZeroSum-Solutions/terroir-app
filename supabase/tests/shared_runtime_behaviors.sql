-- Shared runtime behavioral regression tests (rollback-only).
-- Covers the five shared paths that legacy ACL lockdowns must never break:
--   1. New-user signup trigger (`handle_new_user`)
--   2. Authenticated storage upload/download (`storage.objects` via `is_member`)
--   3. Foreign-owner denial on `storage.objects`
--   4. Anonymous published-list access (and private-column / draft-list denial)
--   5. Scheduled idempotency cleanup (`0020` `cleanup_scan_idempotency`)
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;

select plan(15);

-- 1. Signup trigger: inserting into auth.users provisions a restaurant and owner membership.
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('f9000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'shared-a@test.invalid', '{}', '{"restaurant_name":"Shared Bistro A"}', now(), now()),
  ('f9000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'shared-b@test.invalid', '{}', '{"restaurant_name":"Shared Bistro B"}', now(), now());

create temporary table _shared_ctx (label text primary key, user_id uuid not null, restaurant_id uuid not null) on commit drop;
insert into _shared_ctx (label, user_id, restaurant_id)
select case when m.user_id = 'f9000000-0000-4000-8000-000000000001' then 'a' else 'b' end, m.user_id, m.restaurant_id
from public.memberships m
where m.user_id in ('f9000000-0000-4000-8000-000000000001', 'f9000000-0000-4000-8000-000000000002')
  and m.role = 'owner';
grant select on _shared_ctx to authenticated, anon;

select is((select count(*)::int from _shared_ctx), 2, 'signup trigger: handle_new_user provisions an owner membership for each new user');
select isnt((select restaurant_id from _shared_ctx where label = 'a'), (select restaurant_id from _shared_ctx where label = 'b'),
  'signup trigger: distinct users receive distinct restaurants');

-- Seed one published wine list, one unpublished draft list, and one wine for Bistro A.
insert into public.wines (id, restaurant_id, name, producer, vintage, varietal, region, pricing_target_pour_cost_pct)
values ('f9010000-0000-4000-8000-000000000001', (select restaurant_id from _shared_ctx where label = 'a'),
  'Synthetic Blanc', 'Synthetic Estate', 2021, 'Chardonnay', 'Burgundy', 28.50);

insert into public.wine_lists (id, restaurant_id, name, slug, is_published)
values
  ('f9020000-0000-4000-8000-000000000001', (select restaurant_id from _shared_ctx where label = 'a'), 'Published Menu', 'synthetic-published-menu', true),
  ('f9020000-0000-4000-8000-000000000002', (select restaurant_id from _shared_ctx where label = 'a'), 'Draft Menu', 'synthetic-draft-menu', false);

insert into public.wine_list_sections (id, wine_list_id, name, position)
values ('f9040000-0000-4000-8000-000000000001', 'f9020000-0000-4000-8000-000000000001', 'Whites', 0);

insert into public.wine_list_items (id, section_id, wine_id, restaurant_id, position, bottle_price)
values ('f9050000-0000-4000-8000-000000000001', 'f9040000-0000-4000-8000-000000000001',
  'f9010000-0000-4000-8000-000000000001', (select restaurant_id from _shared_ctx where label = 'a'), 0, 95.00);

-- Seed expired (30h old) and fresh (1h old) scan_idempotency rows for cleanup check.
insert into public.scan_idempotency (key, restaurant_id, response_status, response_body, created_at)
values
  ('f9030000-0000-4000-8000-000000000001', (select restaurant_id from _shared_ctx where label = 'a'), 200, '{"ok":true}', now() - interval '30 hours'),
  ('f9030000-0000-4000-8000-000000000002', (select restaurant_id from _shared_ctx where label = 'a'), 200, '{"ok":true}', now() - interval '1 hour');

-- 2. Authenticated storage upload/read for Bistro A member.
set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', 'f9000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

select lives_ok(
  $$insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoice-images', (select restaurant_id::text from _shared_ctx where label = 'a') || '/inv-1.jpg',
            'f9000000-0000-4000-8000-000000000001', '{"mimetype":"image/jpeg"}'::jsonb)$$,
  'storage: authenticated member can upload to own restaurant invoice-images folder'
);

select is(
  (select count(*)::int from storage.objects where bucket_id = 'invoice-images'
    and name = (select restaurant_id::text from _shared_ctx where label = 'a') || '/inv-1.jpg'),
  1,
  'storage: authenticated member can read own restaurant invoice-images object'
);

select lives_ok(
  $$insert into storage.objects (bucket_id, name, owner, metadata)
    values ('wine-images', (select restaurant_id::text from _shared_ctx where label = 'a') || '/label-1.jpg',
            'f9000000-0000-4000-8000-000000000001', '{"mimetype":"image/jpeg"}'::jsonb)$$,
  'storage: authenticated member can upload to own restaurant wine-images folder'
);

-- 3. Foreign-owner denial on storage.objects (Bistro B cannot read or upload into Bistro A folders).
select set_config('request.jwt.claims', jsonb_build_object('sub', 'f9000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);

select is(
  (select count(*)::int from storage.objects where bucket_id = 'invoice-images'
    and name = (select restaurant_id::text from _shared_ctx where label = 'a') || '/inv-1.jpg'),
  0,
  'storage: foreign owner cannot read another restaurant invoice-images object'
);

select throws_ok(
  $$insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoice-images', (select restaurant_id::text from _shared_ctx where label = 'a') || '/foreign.jpg',
            'f9000000-0000-4000-8000-000000000002', '{"mimetype":"image/jpeg"}'::jsonb)$$,
  '42501', null,
  'storage: foreign owner cannot upload into another restaurant invoice-images folder'
);

select throws_ok(
  $$insert into storage.objects (bucket_id, name, owner, metadata)
    values ('wine-images', (select restaurant_id::text from _shared_ctx where label = 'a') || '/foreign-label.jpg',
            'f9000000-0000-4000-8000-000000000002', '{"mimetype":"image/jpeg"}'::jsonb)$$,
  '42501', null,
  'storage: foreign owner cannot upload into another restaurant wine-images folder'
);

-- 4. Anonymous published-list access and private-column / draft denial.
reset role;
set local role anon;
select set_config('request.jwt.claims', '{}', true);

select is(
  (select count(*)::int from public.wine_lists where id = 'f9020000-0000-4000-8000-000000000001'),
  1,
  'anon: published wine list is readable'
);

select is(
  (select count(*)::int from public.wine_lists where id = 'f9020000-0000-4000-8000-000000000002'),
  0,
  'anon: unpublished wine list is hidden'
);

select is(
  (select name from public.restaurants where id = (select restaurant_id from _shared_ctx where label = 'a')),
  'Shared Bistro A',
  'anon: allowed restaurant display columns are readable for published menu'
);

select is(
  (select w.name from public.wine_list_items i join public.wines w on w.id = i.wine_id where i.id = 'f9050000-0000-4000-8000-000000000001'),
  'Synthetic Blanc',
  'anon: allowed wine display columns are readable through a published wine list item'
);

select throws_ok(
  $$select pricing_target_pour_cost_pct from public.wines limit 1$$,
  '42501', null,
  'anon: private wine pricing_target_pour_cost_pct column is denied'
);

-- 5. Scheduled cleanup (0020): cron job exists and cleanup removes expired rows while keeping fresh ones.
reset role;
select is(
  (select count(*)::int from cron.job where jobname = 'cleanup_scan_idempotency_hourly'),
  1,
  'cleanup: 0020 pg_cron schedule cleanup_scan_idempotency_hourly is registered'
);

select public.cleanup_scan_idempotency();

select results_eq(
  $$select key from public.scan_idempotency
    where key in ('f9030000-0000-4000-8000-000000000001', 'f9030000-0000-4000-8000-000000000002')
    order by key$$,
  $$values ('f9030000-0000-4000-8000-000000000002'::uuid)$$,
  'cleanup: cleanup_scan_idempotency removes expired (>24h) keys and preserves fresh keys'
);

select * from finish();
