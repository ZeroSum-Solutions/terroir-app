-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;

select plan(11);

-- C30 (db audit 2026-08-23): has_table_privilege('role', 'table',
-- 'select,insert,update,delete') uses Postgres's documented "ANY of the
-- listed privileges" semantics for a comma-separated privilege list, not
-- "ALL of them" — so a role missing insert/update/delete but retaining
-- select still reads as true. These two assertions exist to assert
-- CRUD-complete access; each privilege is now checked (and ANDed)
-- separately so a partial-grant regression (e.g. an accidental REVOKE)
-- actually fails the test instead of passing on SELECT alone. The other
-- two comma-list uses below (anon must have select on five tables; anon
-- must have NONE of insert/update/delete) are unaffected: "has select" is
-- a single privilege already, and "must-have-none-of" is correctly an
-- any-of check (any one of the three being grantable is already a fail).

-- Post-0151 pilot, stock (excluding legacy 0063 stock_adjustments), physical,
-- custody, collection, scope, receipt and agent tables intentionally revoke
-- direct CRUD from service_role (writes go through guarded SECURITY DEFINER
-- RPCs or are immutable/owner-managed).
select ok(
  not exists (
    select 1
    from pg_tables
    where schemaname = 'public'
      and tablename not like 'pilot\_%' escape '\'
      and (tablename not like 'stock\_%' escape '\' or tablename = 'stock_adjustments')
      and tablename not like 'physical\_%' escape '\'
      and tablename not like 'receipt\_%' escape '\'
      and tablename not like 'custody\_%' escape '\'
      and tablename not like 'collection\_%' escape '\'
      and tablename not like 'agent\_%' escape '\'
      and tablename not in (
        'actors', 'businesses', 'operating_groups', 'personal_contexts',
        'receipts', 'scope_grants', 'tenants', 'venues',
        'age_confirmations', 'member_consents', 'member_profiles',
        'member_blocks', 'member_mutes', 'surface_switches', 'write_allowances',
        'member_follows',
        'content_reports',
        'moderator_grants', 'moderation_actions',
        'member_media', 'member_media_uses', 'wine_pages', 'wine_page_editions', 'wine_page_links',
        'storage_units', 'slot_placements', 'slot_events', 'posts', 'post_items', 'comments', 'conversations', 'conversation_members', 'messages',
        'lessons', 'lesson_versions', 'lesson_progress', 'wine_watches', 'listings', 'listing_enquiries', 'listing_offers', 'listing_history', 'page_chats', 'closed_apart', 'club_rooms', 'room_marks',
        'notices', 'notice_marks', 'wine_reviews', 'wine_review_versions', 'wine_prices', 'producer_pages', 'producer_claims', 'producer_decisions', 'producer_places',
        'producer_invites', 'producer_history', 'producer_saves', 'producer_follows', 'clubs', 'club_members', 'club_removals', 'club_endings', 'club_events', 'event_rsvps', 'event_wines', 'event_notes', 'bottle_claims', 'wine_merges', 'wine_merge_decisions', 'wine_page_checks'
      )
      and not (
        has_table_privilege('service_role', format('%I.%I', schemaname, tablename), 'select')
        and has_table_privilege('service_role', format('%I.%I', schemaname, tablename), 'insert')
        and has_table_privilege('service_role', format('%I.%I', schemaname, tablename), 'update')
        and has_table_privilege('service_role', format('%I.%I', schemaname, tablename), 'delete')
      )
  ),
  'service_role has CRUD privileges on every legacy public table (excluding RPC-gated pilot/stock/agent tables)'
);

-- Three tables are deliberately excluded from the blanket CRUD check
-- below because their access model intentionally moved off raw grants:
--   - background_jobs (0083, C20 fix): authenticated write access goes
--     only through enqueue_invoice_extract_job (SECURITY DEFINER);
--     INSERT/UPDATE/DELETE are revoked from authenticated outright.
--   - import_batches / import_batch_rows (0076): authenticated has no
--     direct DELETE — rows are removed only via revert_import_batch, a
--     RLS-scoped RPC, never a raw client-side delete.
--   - import_sessions (0102): same pattern — no authenticated DELETE; a
--     session is never removed, only reverted (revert_import_session, 0110).
--   - the reference corpus (0131): xwines_catalog / xwines_vintage_ratings
--     are read-only reference data, granted SELECT only. Nothing in the
--     product writes them; they are loaded by a service-role seeding
--     script, so authenticated INSERT/UPDATE/DELETE would be a strictly
--     wider grant than any code path needs.
--   - producer_backfill_audit (0137): revoked from authenticated
--     ENTIRELY, deliberately and with a written rationale in that
--     migration — it holds every tenant's prior producer values, and RLS
--     with no policy is its second layer, not its only one.
--   - the P2 identity spine (0097): canonical_wines / wine_variants /
--     wine_aliases / identity_merge_log all have deliberately reduced
--     grants (e.g. canonical_wines is insert-only for authenticated, with
--     no direct SELECT). Their exact per-privilege shape is pinned by
--     0097_identity_spine_grants.sql, so they are only excluded here, not
--     re-pinned below.
-- The next assertion pins exactly what these tables DO still have, so a
-- further regression (e.g. SELECT itself getting revoked) is still caught.
select ok(
  not exists (
    select 1
    from pg_tables
    where schemaname = 'public'
      and tablename not like 'pilot\_%' escape '\'
      and (tablename not like 'stock\_%' escape '\' or tablename = 'stock_adjustments')
      and tablename not like 'physical\_%' escape '\'
      and tablename not like 'receipt\_%' escape '\'
      and tablename not like 'custody\_%' escape '\'
      and tablename not like 'collection\_%' escape '\'
      and tablename not like 'agent\_%' escape '\'
      and tablename not in (
        -- Pre-0151 RPC-gated / read-only / operator-only legacy tables
        'background_jobs', 'import_batches', 'import_batch_rows', 'import_sessions',
        'canonical_wines', 'wine_variants', 'wine_aliases', 'identity_merge_log',
        'xwines_catalog', 'xwines_vintage_ratings', 'producer_backfill_audit',
        -- Post-0131 reference/audit tables deliberately read-only or revoked for authenticated
        'descriptors', 'invoice_scan_deletions', 'lwin_xwines_links',
        'lwin_xwines_link_tombstones', 'wine_reference_notes', 'xwines_link_runs',
        -- Post-0152 canonical scope/ledger tables gated behind SECURITY DEFINER writers
        'actors', 'businesses', 'operating_groups', 'personal_contexts',
        'receipts', 'scope_grants', 'tenants', 'venues',
        'age_confirmations', 'member_consents', 'member_profiles',
        'member_blocks', 'member_mutes', 'surface_switches', 'write_allowances',
        'member_follows',
        'content_reports',
        'moderator_grants', 'moderation_actions',
        'member_media', 'member_media_uses', 'wine_pages', 'wine_page_editions', 'wine_page_links',
        'storage_units', 'slot_placements', 'slot_events', 'posts', 'post_items', 'comments', 'conversations', 'conversation_members', 'messages',
        'lessons', 'lesson_versions', 'lesson_progress', 'wine_watches', 'listings', 'listing_enquiries', 'listing_offers', 'listing_history', 'page_chats', 'closed_apart', 'club_rooms', 'room_marks',
        'notices', 'notice_marks', 'wine_reviews', 'wine_review_versions', 'wine_prices', 'producer_pages', 'producer_claims', 'producer_decisions', 'producer_places',
        'producer_invites', 'producer_history', 'producer_saves', 'producer_follows', 'clubs', 'club_members', 'club_removals', 'club_endings', 'club_events', 'event_rsvps', 'event_wines', 'event_notes', 'bottle_claims', 'wine_merges', 'wine_merge_decisions', 'wine_page_checks'
      )
      and not (
        has_table_privilege('authenticated', format('%I.%I', schemaname, tablename), 'select')
        and has_table_privilege('authenticated', format('%I.%I', schemaname, tablename), 'insert')
        and has_table_privilege('authenticated', format('%I.%I', schemaname, tablename), 'update')
        and has_table_privilege('authenticated', format('%I.%I', schemaname, tablename), 'delete')
      )
  ),
  'authenticated has table CRUD privileges mediated by RLS (except tables deliberately gated behind a SECURITY DEFINER/INVOKER RPC or read-only reference/pilot model)'
);

-- Positive pin on every table excluded above for being pilot/stock/agent or
-- post-0131 read-only/audit: authenticated must hold NO direct write privileges
-- (INSERT, UPDATE, or DELETE) on any of them, except append-only
-- invoice_scan_deletions which permits INSERT only (no UPDATE or DELETE).
select ok(
  not exists (
    select 1
    from pg_tables
    where schemaname = 'public'
      and (
        tablename like 'pilot\_%' escape '\'
        or (tablename like 'stock\_%' escape '\' and tablename <> 'stock_adjustments')
        or tablename like 'physical\_%' escape '\'
        or tablename like 'receipt\_%' escape '\'
        or tablename like 'custody\_%' escape '\'
        or tablename like 'collection\_%' escape '\'
        or tablename like 'agent\_%' escape '\'
        or tablename in (
          'descriptors', 'lwin_xwines_links', 'lwin_xwines_link_tombstones',
          'wine_reference_notes', 'xwines_link_runs',
          'actors', 'businesses', 'operating_groups', 'personal_contexts',
          'receipts', 'scope_grants', 'tenants', 'venues',
          'age_confirmations', 'member_consents', 'member_profiles',
        'member_blocks', 'member_mutes', 'surface_switches', 'write_allowances',
        'member_follows',
        'content_reports',
        'moderator_grants', 'moderation_actions',
        'member_media', 'member_media_uses', 'wine_pages', 'wine_page_editions', 'wine_page_links',
        'storage_units', 'slot_placements', 'slot_events', 'posts', 'post_items', 'comments', 'conversations', 'conversation_members', 'messages',
        'lessons', 'lesson_versions', 'lesson_progress', 'wine_watches', 'listings', 'listing_enquiries', 'listing_offers', 'listing_history', 'page_chats', 'closed_apart', 'club_rooms', 'room_marks',
        'notices', 'notice_marks', 'wine_reviews', 'wine_review_versions', 'wine_prices', 'producer_pages', 'producer_claims', 'producer_decisions', 'producer_places',
        'producer_invites', 'producer_history', 'producer_saves', 'producer_follows', 'clubs', 'club_members', 'club_removals', 'club_endings', 'club_events', 'event_rsvps', 'event_wines', 'event_notes', 'bottle_claims', 'wine_merges', 'wine_merge_decisions', 'wine_page_checks'
        )
      )
      and has_table_privilege('authenticated', format('%I.%I', schemaname, tablename), 'insert,update,delete')
  )
  and has_table_privilege('authenticated', 'public.invoice_scan_deletions', 'select')
  and has_table_privilege('authenticated', 'public.invoice_scan_deletions', 'insert')
  and not has_table_privilege('authenticated', 'public.invoice_scan_deletions', 'update')
  and not has_table_privilege('authenticated', 'public.invoice_scan_deletions', 'delete'),
  'every excluded pilot, stock, agent and read-only reference/audit table denies direct authenticated writes (and invoice_scan_deletions is append-only)'
);

-- Pins the three tables the assertion above excludes for being read-only
-- or operator-only, so excluding them narrows what is checked rather than
-- stopping it being checked. Both directions matter: a corpus table
-- gaining INSERT would let any authenticated session rewrite the shared
-- reference data every tenant reads, and producer_backfill_audit gaining
-- SELECT would expose one tenant's wine and restaurant ids to another —
-- which is the exact failure 0137's revoke exists to prevent.
select ok(
  has_table_privilege('authenticated', 'public.xwines_catalog', 'select')
    and not has_table_privilege('authenticated', 'public.xwines_catalog', 'insert')
    and not has_table_privilege('authenticated', 'public.xwines_catalog', 'update')
    and not has_table_privilege('authenticated', 'public.xwines_catalog', 'delete')
    and has_table_privilege('authenticated', 'public.xwines_vintage_ratings', 'select')
    and not has_table_privilege('authenticated', 'public.xwines_vintage_ratings', 'insert')
    and not has_table_privilege('authenticated', 'public.xwines_vintage_ratings', 'update')
    and not has_table_privilege('authenticated', 'public.xwines_vintage_ratings', 'delete')
    and not has_table_privilege('authenticated', 'public.producer_backfill_audit', 'select')
    and not has_table_privilege('authenticated', 'public.producer_backfill_audit', 'insert')
    and not has_table_privilege('authenticated', 'public.producer_backfill_audit', 'update')
    and not has_table_privilege('authenticated', 'public.producer_backfill_audit', 'delete'),
  'the read-only corpus tables are SELECT-only and the backfill audit is fully revoked for authenticated'
);

select ok(
  has_table_privilege('authenticated', 'public.background_jobs', 'select')
    and not has_table_privilege('authenticated', 'public.background_jobs', 'insert')
    and not has_table_privilege('authenticated', 'public.background_jobs', 'update')
    and not has_table_privilege('authenticated', 'public.background_jobs', 'delete')
    and has_table_privilege('authenticated', 'public.import_batches', 'select')
    and has_table_privilege('authenticated', 'public.import_batches', 'insert')
    and has_table_privilege('authenticated', 'public.import_batches', 'update')
    and not has_table_privilege('authenticated', 'public.import_batches', 'delete')
    and has_table_privilege('authenticated', 'public.import_batch_rows', 'select')
    and has_table_privilege('authenticated', 'public.import_batch_rows', 'insert')
    and has_table_privilege('authenticated', 'public.import_batch_rows', 'update')
    and not has_table_privilege('authenticated', 'public.import_batch_rows', 'delete')
    and has_table_privilege('authenticated', 'public.import_sessions', 'select')
    and has_table_privilege('authenticated', 'public.import_sessions', 'insert')
    and has_table_privilege('authenticated', 'public.import_sessions', 'update')
    and not has_table_privilege('authenticated', 'public.import_sessions', 'delete'),
  'the RPC-gated tables have exactly their intended reduced grants, not more and not less'
);

select ok(
  not exists (
    select 1
    from pg_tables
    where schemaname = 'public'
      and not rowsecurity
  ),
  'every public table has row-level security enabled'
);

-- C06 (0081) replaced anon's blanket table-level SELECT on wines and
-- restaurants with column-level grants (see 0081_anon_column_scoping.sql)
-- — has_table_privilege('anon', 'public.wines'/'restaurants', 'select')
-- now correctly returns false, since anon holds no table-level SELECT on
-- either. Asserting has_table_privilege there (the pre-0081 shape of this
-- test) would permanently fail against the new, intended model, so this
-- assertion now pins the table-level graph for the three tables that
-- genuinely keep a full table-level anon grant, and separately asserts
-- wines/restaurants have NONE (not just "don't require" — a stray
-- re-grant of table-level SELECT on either would defeat 0081's whole
-- point and must fail this test). The two assertions below pin exactly
-- which columns anon may read on wines and restaurants instead — a
-- column-level REVOKE layered on a table-level GRANT would not actually
-- restrict anything (the P2 lane hit this same trap independently), so
-- the real mechanism to assert against is "no table-level grant exists,
-- and only these specific columns are grantable."
select ok(
  has_table_privilege('anon', 'public.restaurants', 'select') = false
    and has_table_privilege('anon', 'public.wine_lists', 'select')
    and has_table_privilege('anon', 'public.wine_list_sections', 'select')
    and has_table_privilege('anon', 'public.wine_list_items', 'select')
    and has_table_privilege('anon', 'public.wines', 'select') = false,
  'anon reads the published-menu table graph through RLS; wines/restaurants have NO table-level select (column-scoped instead, see next two assertions)'
);

-- Pins the EXACT column-level SELECT grant on wines from 0081: every
-- listed column must be readable, and no column outside this list may be
-- (catches both a narrowed future grant silently breaking the public menu
-- and a widened one re-exposing pricing-strategy/ops-tuning columns like
-- pricing_target_pour_cost_pct, retail_min/max, or manual_overrides).
select ok(
  (
    select bool_and(has_column_privilege('anon', 'public.wines', c, 'select'))
    from unnest(array[
      'id', 'name', 'producer', 'vintage', 'varietal', 'region',
      'serving_temp_min', 'serving_temp_max', 'serving_temp_label', 'is_eightysixed',
      -- 0142: the published guest menu shows the bottle. A public-bucket
      -- image URL, carrying no pricing, cost, supplier or operational signal.
      'hero_image_url'
    ]) as c
  )
  and not exists (
    select 1
    from pg_attribute a
    where a.attrelid = 'public.wines'::regclass
      and a.attnum > 0
      and not a.attisdropped
      and a.attname not in (
        'id', 'name', 'producer', 'vintage', 'varietal', 'region',
        'serving_temp_min', 'serving_temp_max', 'serving_temp_label', 'is_eightysixed',
        'hero_image_url'
      )
      and has_column_privilege('anon', 'public.wines', a.attname, 'select')
  ),
  'anon can read exactly the intended wines columns (public menu display fields) and nothing else'
);

-- Same pin for restaurants: 0081 grants exactly id/name/eightysix_strategy/
-- logo_url (the public menu needs eightysix_strategy to decide hide-vs-mark
-- rendering); internal ops knobs (auto_eightysix_from_inventory,
-- eightysix_ml_threshold, default_target_pour_cost_pct,
-- default_target_markup_ratio) must stay unreadable.
select ok(
  (
    select bool_and(has_column_privilege('anon', 'public.restaurants', c, 'select'))
    from unnest(array['id', 'name', 'eightysix_strategy', 'logo_url']) as c
  )
  and not exists (
    select 1
    from pg_attribute a
    where a.attrelid = 'public.restaurants'::regclass
      and a.attnum > 0
      and not a.attisdropped
      and a.attname not in ('id', 'name', 'eightysix_strategy', 'logo_url')
      and has_column_privilege('anon', 'public.restaurants', a.attname, 'select')
  ),
  'anon can read exactly the intended restaurants columns (public menu display fields) and nothing else'
);

select ok(
  not exists (
    select 1
    from pg_tables
    where schemaname = 'public'
      and has_table_privilege(
        'anon',
        format('%I.%I', schemaname, tablename),
        'insert,update,delete'
      )
  ),
  'anon has no public-table write privileges'
);

select ok(
  (
    select count(distinct privilege_type) = 4
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) acl
    where d.defaclrole = 'postgres'::regrole
      and d.defaclnamespace = 'public'::regnamespace
      and d.defaclobjtype = 'r'
      and acl.grantee = 'service_role'::regrole
      and acl.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
  ),
  'future postgres-owned public tables grant service_role CRUD by default'
);

select * from finish();
