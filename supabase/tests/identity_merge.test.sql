-- merge_wines and merge_canonical_wines, called the way the application calls them: merge_wines by a
-- signed-in owner (role authenticated with JWT claims), merge_canonical_wines and the raw deletes by the
-- service role. Fixture rows are written as postgres. Moved from the retired live vitest suite
-- src/domains/identity/merge.test.ts. Grants are pinned in 0097_identity_spine_grants.sql, the forced
-- cascade-order proof in 0098_wine_variants_restrict_safety.sql and the FK name coverage in
-- 0100_merge_completeness.sql; this file adds the behaviour those leave out.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select plan(34);

-- Ids: f7a10000 restaurants, f7a11000 the owner, f7a12000 wines, f7a13000 canonical wines, f7a14000 variants.
create function pg_temp.id(kind text, i integer) returns uuid language sql immutable as $$
 select (case kind when 'restaurant' then 'f7a10000' when 'user' then 'f7a11000' when 'wine' then 'f7a12000'
  when 'canonical' then 'f7a13000' when 'variant' then 'f7a14000' end||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_owner() returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.id('user',1),'role','authenticated')::text,true) $$;
-- One row per FK-to-wines child table, each pointing at the given wine. The id of every planted
-- row is recorded in planted, so the assertions can follow each row by id, not only by count.
create temporary table planted(wine uuid, tbl text, id text, primary key (tbl, id));
create function pg_temp.plant(w uuid, tag text) returns void language plpgsql as $$
declare r uuid := pg_temp.id('restaurant',1); list uuid; section uuid; reason uuid; batch uuid; row_id text;
begin
  insert into public.inventory_items (wine_id, restaurant_id, quantity, unit_cost) values (w, r, 1, 10) returning id::text into row_id;
  insert into planted values (w, 'inventory_items', row_id);
  insert into public.pour_events (wine_id, restaurant_id, ml_delta, kind) values (w, r, -50, 'pour') returning id::text into row_id;
  insert into planted values (w, 'pour_events', row_id);
  insert into public.open_bottles (wine_id, restaurant_id, remaining_ml) values (w, r, 700) returning id::text into row_id;
  insert into planted values (w, 'open_bottles', row_id);
  insert into public.wine_lists (restaurant_id, name) values (r, 'Merge list '||tag) returning id into list;
  insert into public.wine_list_sections (wine_list_id, name) values (list, 'Reds') returning id into section;
  insert into public.wine_list_items (section_id, wine_id, restaurant_id, position) values (section, w, r, 1) returning id::text into row_id;
  insert into planted values (w, 'wine_list_items', row_id);
  insert into public.availability_events (wine_id, restaurant_id, direction) values (w, r, 'eightysixed') returning id::text into row_id;
  insert into planted values (w, 'availability_events', row_id);
  insert into public.bottle_closeouts (restaurant_id, wine_id, preservation_method, theoretical_remaining_ml, actual_remaining_ml) values (r, w, 'none', 0, 0) returning id::text into row_id;
  insert into planted values (w, 'bottle_closeouts', row_id);
  insert into public.reason_codes (restaurant_id, code, label, category) values (r, 'MERGE_'||upper(tag), 'Merge comp '||tag, 'comp') returning id into reason;
  insert into public.stock_adjustments (restaurant_id, wine_id, kind, bottles, reason_code_id, acting_user_id) values (r, w, 'comp', 1, reason, pg_temp.id('user',1)) returning id::text into row_id;
  insert into planted values (w, 'stock_adjustments', row_id);
  insert into public.pricing_recommendations (restaurant_id, wine_id, class, rationale) values (r, w, 'hold', 'Merge test') returning id::text into row_id;
  insert into planted values (w, 'pricing_recommendations', row_id);
  insert into public.cellar_health (restaurant_id, wine_id, segment, reason) values (r, w, 'healthy', 'Merge test') returning id::text into row_id;
  insert into planted values (w, 'cellar_health', row_id);
  insert into public.import_batches (restaurant_id, filename, total_rows, content_sha256) values (r, 'merge-'||tag||'.csv', 1, repeat(md5(tag),2)) returning id into batch;
  insert into public.import_batch_rows (batch_id, restaurant_id, row_number, raw, row_state, applied_wine_id) values (batch, r, 1, '{}', 'valid', w) returning id::text into row_id;
  insert into planted values (w, 'import_batch_rows', row_id);
end $$;
-- The id of every row in each FK-to-wines child table that points at the given wine.
create function pg_temp.child_ids(w uuid) returns table(tbl text, id text) language sql as $$
 select 'inventory_items', id::text from public.inventory_items where wine_id = w
 union all select 'pour_events', id::text from public.pour_events where wine_id = w
 union all select 'open_bottles', id::text from public.open_bottles where wine_id = w
 union all select 'wine_list_items', id::text from public.wine_list_items where wine_id = w
 union all select 'availability_events', id::text from public.availability_events where wine_id = w
 union all select 'bottle_closeouts', id::text from public.bottle_closeouts where wine_id = w
 union all select 'stock_adjustments', id::text from public.stock_adjustments where wine_id = w
 union all select 'pricing_recommendations', id::text from public.pricing_recommendations where wine_id = w
 union all select 'cellar_health', id::text from public.cellar_health where wine_id = w
 union all select 'import_batch_rows', id::text from public.import_batch_rows where applied_wine_id = w $$;
-- Rows in each FK-to-wines child table that point at the given wine, keyed by the merge_wines result key.
create function pg_temp.children(w uuid) returns table(key text, n bigint) language sql as $$
 select 'moved_inventory_items', count(*) from public.inventory_items where wine_id = w
 union all select 'moved_pour_events', count(*) from public.pour_events where wine_id = w
 union all select 'moved_open_bottles', count(*) from public.open_bottles where wine_id = w
 union all select 'moved_wine_list_items', count(*) from public.wine_list_items where wine_id = w
 union all select 'moved_availability_events', count(*) from public.availability_events where wine_id = w
 union all select 'moved_bottle_closeouts', count(*) from public.bottle_closeouts where wine_id = w
 union all select 'moved_stock_adjustments', count(*) from public.stock_adjustments where wine_id = w
 union all select 'moved_pricing_recommendations', count(*) from public.pricing_recommendations where wine_id = w
 union all select 'moved_cellar_health', count(*) from public.cellar_health where wine_id = w
 union all select 'moved_import_batch_rows', count(*) from public.import_batch_rows where applied_wine_id = w $$;
create temporary table merge_results(key text primary key, value jsonb);
grant all on merge_results to authenticated, service_role;
create temporary table merge_before(key text primary key, n bigint);

-- Fixture: one owner, restaurants 1 (the owner's) and 2 (teardown), wines 1/2 (one lineage), 3/4 (variant conflict), 5 (variant delete).
insert into auth.users (id, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values (pg_temp.id('user',1), 'authenticated', 'authenticated', '{}', '{}', now(), now());
insert into public.restaurants (id, name) values (pg_temp.id('restaurant',1), 'Merge Tenant'), (pg_temp.id('restaurant',2), 'Merge Teardown');
insert into public.memberships (user_id, restaurant_id, role) values (pg_temp.id('user',1), pg_temp.id('restaurant',1), 'owner');
insert into public.canonical_wines (id, producer, cuvee) values
 (pg_temp.id('canonical',1), 'Merge Cellars', 'Merge Cuvee'), (pg_temp.id('canonical',2), 'Conflict One', 'One'),
 (pg_temp.id('canonical',3), 'Conflict Two', 'Two'), (pg_temp.id('canonical',4), 'Canonical Source', 'Cuvee'),
 (pg_temp.id('canonical',5), 'Canonical Target', 'Cuvee'), (pg_temp.id('canonical',6), 'Safety Cellars', 'Safety Cuvee'),
 (pg_temp.id('canonical',7), 'Teardown Cellars', 'Teardown Cuvee');
insert into public.wine_variants (id, restaurant_id, canonical_wine_id, vintage, size_ml) values
 (pg_temp.id('variant',1), pg_temp.id('restaurant',1), pg_temp.id('canonical',1), 2020, 750),
 (pg_temp.id('variant',2), pg_temp.id('restaurant',1), pg_temp.id('canonical',2), 2021, 750),
 (pg_temp.id('variant',3), pg_temp.id('restaurant',1), pg_temp.id('canonical',3), 2021, 750),
 (pg_temp.id('variant',4), pg_temp.id('restaurant',1), pg_temp.id('canonical',6), 2021, 750),
 (pg_temp.id('variant',5), pg_temp.id('restaurant',2), pg_temp.id('canonical',7), 2022, 750);
insert into public.wines (id, restaurant_id, name, producer, vintage, size_ml, lwin_id, wine_variant_id) values
 (pg_temp.id('wine',1), pg_temp.id('restaurant',1), 'Merge Source', 'Merge Cellars', 2020, 750, '1730001', pg_temp.id('variant',1)),
 (pg_temp.id('wine',2), pg_temp.id('restaurant',1), 'Merge Target', 'Merge Cellars', 2020, 750, '1730001', null),
 (pg_temp.id('wine',3), pg_temp.id('restaurant',1), 'Conflict A', 'Conflict Cellars', 2021, 750, '1730002', pg_temp.id('variant',2)),
 (pg_temp.id('wine',4), pg_temp.id('restaurant',1), 'Conflict B', 'Conflict Cellars', 2021, 750, '1730002', pg_temp.id('variant',3)),
 (pg_temp.id('wine',5), pg_temp.id('restaurant',1), 'Safety Wine', 'Safety Cellars', 2021, 750, null, pg_temp.id('variant',4)),
 (pg_temp.id('wine',6), pg_temp.id('restaurant',2), 'Teardown Wine', 'Teardown Cellars', 2022, 750, null, pg_temp.id('variant',5));
select pg_temp.plant(pg_temp.id('wine',1), 'source');
select pg_temp.plant(pg_temp.id('wine',5), 'safety');

-- merge_wines repoints every FK-to-wines child table and loses no row (the C23 regression).
select is((select count(distinct lineage_id)::int from public.wines where id in (pg_temp.id('wine',1), pg_temp.id('wine',2)) and lineage_id is not null), 1,
 'merge_wines: the shared LWIN gives source and target one lineage');
insert into merge_before select key, n from pg_temp.children(pg_temp.id('wine',1));
select is((select count(*)::int from merge_before where n = 1), 10, 'merge_wines: each of the ten child tables holds exactly one row on the source before the merge');
set local role authenticated;
select pg_temp.as_owner();
select lives_ok($$insert into merge_results values ('wines', public.merge_wines(pg_temp.id('wine',1), pg_temp.id('wine',2)))$$,
 'merge_wines: the signed-in owner merges the duplicate');
reset role;
select is((select count(*)::int from public.wines where id = pg_temp.id('wine',1)), 0, 'merge_wines: the source wine is gone');
select is((select count(*)::int from pg_temp.children(pg_temp.id('wine',1)) where n > 0), 0, 'merge_wines: no child row still points at the source');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_inventory_items'), (select n from merge_before where key = 'moved_inventory_items'), 'merge_wines: inventory_items repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_pour_events'), (select n from merge_before where key = 'moved_pour_events'), 'merge_wines: pour_events repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_open_bottles'), (select n from merge_before where key = 'moved_open_bottles'), 'merge_wines: open_bottles repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_wine_list_items'), (select n from merge_before where key = 'moved_wine_list_items'), 'merge_wines: wine_list_items repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_availability_events'), (select n from merge_before where key = 'moved_availability_events'), 'merge_wines: availability_events repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_bottle_closeouts'), (select n from merge_before where key = 'moved_bottle_closeouts'), 'merge_wines: bottle_closeouts repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_stock_adjustments'), (select n from merge_before where key = 'moved_stock_adjustments'), 'merge_wines: stock_adjustments repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_pricing_recommendations'), (select n from merge_before where key = 'moved_pricing_recommendations'), 'merge_wines: pricing_recommendations repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_cellar_health'), (select n from merge_before where key = 'moved_cellar_health'), 'merge_wines: cellar_health repointed to the target');
select is((select n from pg_temp.children(pg_temp.id('wine',2)) where key = 'moved_import_batch_rows'), (select n from merge_before where key = 'moved_import_batch_rows'), 'merge_wines: import_batch_rows.applied_wine_id repointed to the target');
select set_eq($$select tbl, id from pg_temp.child_ids(pg_temp.id('wine',2))$$,
 $$select tbl, id from planted where wine = pg_temp.id('wine',1)$$,
 'merge_wines: every planted child row, by id, still exists and now points at the target');
select is((select wine_variant_id from public.wines where id = pg_temp.id('wine',2)), pg_temp.id('variant',1), 'merge_wines: the target adopts the source variant it lacked');
select is((select count(*)::int from merge_before b where (select (value->>b.key)::bigint from merge_results where key = 'wines') is distinct from b.n), 0,
 'merge_wines: the result reports exactly one moved row for each child table');
select is((select value->>'dropped_cellar_health' from merge_results where key = 'wines'), '0', 'merge_wines: no cellar_health row is dropped when the target had none');
select is((select count(*)::int from public.identity_merge_log where merge_type = 'wine' and source_id = pg_temp.id('wine',1) and target_id = pg_temp.id('wine',2) and restaurant_id = pg_temp.id('restaurant',1)), 1,
 'merge_wines: exactly one forensic identity_merge_log row names the merge');

-- merge_wines refuses two wines whose variants disagree.
set local role authenticated;
select pg_temp.as_owner();
select throws_like($$select public.merge_wines(pg_temp.id('wine',3), pg_temp.id('wine',4))$$, 'variant_identity_conflict:%',
 'merge_wines: a disagreeing wine_variant_id raises variant_identity_conflict');
select throws_ok($$select public.merge_canonical_wines(pg_temp.id('canonical',4), pg_temp.id('canonical',5))$$, '42501', null,
 'merge_canonical_wines: a signed-in tenant session is refused');
reset role;

-- merge_canonical_wines succeeds for the service role.
set local role service_role;
select lives_ok($$insert into merge_results values ('canonical', public.merge_canonical_wines(pg_temp.id('canonical',4), pg_temp.id('canonical',5)))$$,
 'merge_canonical_wines: the service role merges two canonical wines');
reset role;
select is((select value->>'target_id' from merge_results where key = 'canonical'), pg_temp.id('canonical',5)::text, 'merge_canonical_wines: the result names the target');
select is((select count(*)::int from public.canonical_wines where id = pg_temp.id('canonical',4)), 0, 'merge_canonical_wines: the source canonical wine is gone');

-- D1: a service-role delete of a referenced variant is refused, and the wine keeps its identity and history.
set local role service_role;
select throws_ok($$delete from public.wine_variants where id = pg_temp.id('variant',4)$$, '23503', null,
 'variant delete: the service role cannot delete a variant a wine still points at');
reset role;
select is((select count(*)::int from public.wine_variants where id = pg_temp.id('variant',4)), 1, 'variant delete: the variant row survives');
select is((select wine_variant_id from public.wines where id = pg_temp.id('wine',5)), pg_temp.id('variant',4), 'variant delete: the wine keeps its wine_variant_id');
select is((select canonical_wine_id from public.wines where id = pg_temp.id('wine',5)), pg_temp.id('canonical',6), 'variant delete: the wine keeps its canonical_wine_id');
select is((select count(*)::int from pg_temp.children(pg_temp.id('wine',5)) where n >= 1), 10,
 'variant delete: every inventory and audit child of the wine survives');
select set_eq($$select tbl, id from pg_temp.child_ids(pg_temp.id('wine',5))$$,
 $$select tbl, id from planted where wine = pg_temp.id('wine',5)$$,
 'variant delete: every planted child row, by id, still exists and still points at the wine');

-- D1: restaurant teardown by the service role still completes with a populated wine_variant_id.
set local role service_role;
select lives_ok($$delete from public.restaurants where id = pg_temp.id('restaurant',2)$$, 'teardown: the service role deletes a restaurant whose wine holds a variant');
reset role;
select is((select count(*)::int from public.wines where restaurant_id = pg_temp.id('restaurant',2)), 0, 'teardown: no wine of that restaurant remains');
select is((select count(*)::int from public.wine_variants where restaurant_id = pg_temp.id('restaurant',2)), 0, 'teardown: no variant of that restaurant remains');

select * from finish();
