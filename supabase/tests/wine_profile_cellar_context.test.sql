-- What the cellar resolver's queries (src/domains/wine-profile/resolve-cellar-context.ts) read when the
-- service role runs them. Fixture rows are written as postgres; every read runs as service_role.
-- Moved from the retired live vitest suite src/domains/wine-profile/resolve-cellar-context.db.test.ts.
-- The derivations over these rows are covered by resolve-cellar-context.unit.test.ts.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select plan(14);

-- Ids: f7a20000 the restaurant, f7a22000 wines (1 listed, 2 bare), f7a25000 lists (1 published, 2 draft), f7a26000 sections.
create function pg_temp.id(kind text, i integer) returns uuid language sql immutable as $$
 select (case kind when 'restaurant' then 'f7a20000' when 'wine' then 'f7a22000' when 'list' then 'f7a25000'
  when 'section' then 'f7a26000' end||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;

insert into public.restaurants (id, name) values (pg_temp.id('restaurant',1), 'Cellar Context Home');
insert into public.cellar_config (restaurant_id, health_dead_stock_days) values (pg_temp.id('restaurant',1), 45);
insert into public.wines (id, restaurant_id, producer, name, size_ml) values
 (pg_temp.id('wine',1), pg_temp.id('restaurant',1), 'Context Estate', 'Listed Cuvee', 750),
 (pg_temp.id('wine',2), pg_temp.id('restaurant',1), 'Context Estate', 'Bare Cuvee', 750);
insert into public.inventory_items (restaurant_id, wine_id, quantity, unit_cost, format, added_at) values
 (pg_temp.id('restaurant',1), pg_temp.id('wine',1), 1, 40, null, '2026-03-01T10:00:00Z'),
 (pg_temp.id('restaurant',1), pg_temp.id('wine',1), 4, 80, 'magnum', '2026-06-01T10:00:00Z');
-- A spill after the last real pour must not read as the last depletion.
insert into public.pour_events (restaurant_id, wine_id, kind, ml_delta, occurred_at) values
 (pg_temp.id('restaurant',1), pg_temp.id('wine',1), 'pour', -150, '2026-07-10T20:00:00Z'),
 (pg_temp.id('restaurant',1), pg_temp.id('wine',1), 'spill', -50, '2026-08-25T20:00:00Z');
insert into public.wine_lists (id, restaurant_id, name, is_published) values
 (pg_temp.id('list',1), pg_temp.id('restaurant',1), 'Published', true),
 (pg_temp.id('list',2), pg_temp.id('restaurant',1), 'Draft', false);
insert into public.wine_list_sections (id, wine_list_id, name) values
 (pg_temp.id('section',1), pg_temp.id('list',1), 'Published reds'),
 (pg_temp.id('section',2), pg_temp.id('list',2), 'Draft reds');
-- The draft list carries a cheaper price nobody can see; it must not become the price.
insert into public.wine_list_items (restaurant_id, wine_id, section_id, bottle_price, hidden, is_available) values
 (pg_temp.id('restaurant',1), pg_temp.id('wine',1), pg_temp.id('section',1), 95, false, true),
 (pg_temp.id('restaurant',1), pg_temp.id('wine',1), pg_temp.id('section',2), 20, false, true);

set local role service_role;
-- Inventory read: select quantity, unit_cost, added_at, bin_location, section, format by wine and restaurant.
select results_eq(
 $$select quantity, unit_cost, format, added_at from public.inventory_items
   where wine_id = pg_temp.id('wine',1) and restaurant_id = pg_temp.id('restaurant',1) order by added_at$$,
 $$values (1, 40.00::numeric(10,2), null::text, '2026-03-01T10:00:00Z'::timestamptz), (4, 80.00::numeric(10,2), 'magnum'::text, '2026-06-01T10:00:00Z'::timestamptz)$$,
 'cellar inventory read: both lots come back with their quantity, cost, format and put-away time');
select is((select sum(quantity * unit_cost) / sum(quantity) from public.inventory_items where wine_id = pg_temp.id('wine',1) and restaurant_id = pg_temp.id('restaurant',1)),
 72::numeric, 'cellar inventory read: the lots weight to a unit cost of 72');
select is((select sum(quantity)::int from public.inventory_items where wine_id = pg_temp.id('wine',1) and restaurant_id = pg_temp.id('restaurant',1) and format is null), 1,
 'cellar inventory read: one bottle is in the selling format (format null)');
-- Pour read: kind = pour, newest first, limit 1.
select is((select (occurred_at at time zone 'UTC')::date from public.pour_events
  where wine_id = pg_temp.id('wine',1) and restaurant_id = pg_temp.id('restaurant',1) and kind = 'pour' order by occurred_at desc limit 1),
 '2026-07-10'::date, 'cellar pour read: the last real pour is the depletion, not the later spill');
-- List read: bottle_price, hidden, is_available and the section -> list embed.
select results_eq(
 $$select i.bottle_price, l.is_published, l.archived, i.hidden, i.is_available
   from public.wine_list_items i join public.wine_list_sections s on s.id = i.section_id join public.wine_lists l on l.id = s.wine_list_id
   where i.wine_id = pg_temp.id('wine',1) and i.restaurant_id = pg_temp.id('restaurant',1) order by i.bottle_price$$,
 $$values (20.00::numeric(10,2), false, false, false, true), (95.00::numeric(10,2), true, false, false, true)$$,
 'cellar list read: the section and list join reaches each list''s published and archived flags');
select is((select min(i.bottle_price) from public.wine_list_items i join public.wine_list_sections s on s.id = i.section_id join public.wine_lists l on l.id = s.wine_list_id
  where i.wine_id = pg_temp.id('wine',1) and i.restaurant_id = pg_temp.id('restaurant',1) and l.is_published and not l.archived and not i.hidden and i.is_available),
 95.00::numeric(10,2), 'cellar list read: the published price is 95, the draft list''s 20 is ignored');
-- Config read: health_dead_stock_days for this restaurant.
select results_eq($$select health_dead_stock_days from public.cellar_config where restaurant_id = pg_temp.id('restaurant',1)$$, $$values (45)$$,
 'cellar config read: the dead-stock threshold is this restaurant''s 45, not the default 120');
-- The bare wine: no stock, no list row, no pour.
select is((select count(*)::int from public.inventory_items where wine_id = pg_temp.id('wine',2) and restaurant_id = pg_temp.id('restaurant',1)), 0,
 'cellar bare wine: no inventory row, so the bottle count is 0');
select is((select count(*)::int from public.wine_list_items where wine_id = pg_temp.id('wine',2) and restaurant_id = pg_temp.id('restaurant',1)), 0,
 'cellar bare wine: no list row, so it is not listed and has no price');
select is((select count(*)::int from public.pour_events where wine_id = pg_temp.id('wine',2) and restaurant_id = pg_temp.id('restaurant',1) and kind = 'pour'), 0,
 'cellar bare wine: no pour, so there is no last depletion');
reset role;

-- The PostgREST embed wine_list_sections(wine_lists(...)) resolves only while each hop has exactly one foreign key.
select is((select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.wine_list_items'::regclass and confrelid = 'public.wine_list_sections'::regclass), 1,
 'cellar embed: exactly one foreign key joins wine_list_items to wine_list_sections');
select is((select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.wine_list_sections'::regclass and confrelid = 'public.wine_lists'::regclass), 1,
 'cellar embed: exactly one foreign key joins wine_list_sections to wine_lists');
select is((select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.wine_lists'::regclass and confrelid = 'public.wine_list_items'::regclass), 0,
 'cellar embed: no reverse foreign key makes the list hop ambiguous');
select is((select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.wine_list_sections'::regclass and confrelid = 'public.wine_list_items'::regclass), 0,
 'cellar embed: no reverse foreign key makes the section hop ambiguous');

select * from finish();
