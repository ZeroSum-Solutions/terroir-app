-- What the house-profile note read (loadWineNotes in src/domains/notes/load-wine-notes.ts, used by
-- resolve-house-profile.ts) returns when the service role runs it. Fixture rows are written as postgres;
-- the stranger's note is written by the service role, the way a worker with a scoping slip could write it.
-- Moved from the retired live vitest suite src/domains/wine-profile/resolve-house-profile.db.test.ts.
-- The aggregation over these rows is covered by resolve-house-profile.unit.test.ts.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select plan(13);

-- Ids: f7a30000 restaurants (1 home, 2 stranger), f7a31000 the staff user, f7a32000 wines (1 scored, 2 unscored), f7a37000 notes.
create function pg_temp.id(kind text, i integer) returns uuid language sql immutable as $$
 select (case kind when 'restaurant' then 'f7a30000' when 'user' then 'f7a31000' when 'wine' then 'f7a32000'
  when 'note' then 'f7a37000' end||'-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
-- The loader's select, by wine and restaurant: id, body, score and the descriptor embed flattened one row per descriptor.
create function pg_temp.notes_of(r uuid, w uuid) returns table(id uuid, score smallint) language sql stable as $$
 select n.id, n.score from public.wine_notes n where n.wine_id = w and n.restaurant_id = r $$;

insert into auth.users (id, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values (pg_temp.id('user',1), 'authenticated', 'authenticated', '{}', '{}', now(), now());
insert into public.restaurants (id, name) values (pg_temp.id('restaurant',1), 'House Aggregate A'), (pg_temp.id('restaurant',2), 'House Aggregate B');
insert into public.memberships (user_id, restaurant_id, role) values (pg_temp.id('user',1), pg_temp.id('restaurant',1), 'staff');
insert into public.wines (id, restaurant_id, name, producer, size_ml) values
 (pg_temp.id('wine',1), pg_temp.id('restaurant',1), 'Aggregate Cuvee', 'House Estate', 750),
 (pg_temp.id('wine',2), pg_temp.id('restaurant',1), 'Unscored Cuvee', 'House Estate', 750);
-- Three notes on wine 1: two confirm oaky, the third carries smoky as an untouched suggestion.
insert into public.wine_notes (id, restaurant_id, wine_id, author_user_id, body, score) values
 (pg_temp.id('note',1), pg_temp.id('restaurant',1), pg_temp.id('wine',1), pg_temp.id('user',1), 'Oak on the finish.', 92),
 (pg_temp.id('note',2), pg_temp.id('restaurant',1), pg_temp.id('wine',1), pg_temp.id('user',1), 'Vanilla and oak.', 90),
 (pg_temp.id('note',3), pg_temp.id('restaurant',1), pg_temp.id('wine',1), pg_temp.id('user',1), 'Smoke, maybe.', null);
insert into public.wine_note_descriptors (note_id, descriptor_slug, origin) values
 (pg_temp.id('note',1), 'oaky', 'confirmed'), (pg_temp.id('note',2), 'oaky', 'confirmed'), (pg_temp.id('note',3), 'smoky', 'inferred');
-- Two notes with no score at all, on wine 2.
insert into public.wine_notes (id, restaurant_id, wine_id, author_user_id, body) values
 (pg_temp.id('note',5), pg_temp.id('restaurant',1), pg_temp.id('wine',2), pg_temp.id('user',1), 'No number from me.'),
 (pg_temp.id('note',6), pg_temp.id('restaurant',1), pg_temp.id('wine',2), pg_temp.id('user',1), 'Nor me.');

set local role service_role;
-- The service role bypasses row-level security, so a note from restaurant B can name restaurant A's wine.
select lives_ok($$insert into public.wine_notes (id, restaurant_id, wine_id, author_user_id, body, score)
  values (pg_temp.id('note',4), pg_temp.id('restaurant',2), pg_temp.id('wine',1), pg_temp.id('user',1), 'A stranger''s palate.', 50)$$,
 'house fixture: the service role can write a stranger''s note on this wine');
select is((select count(*)::int from public.wine_notes where wine_id = pg_temp.id('wine',1)), 4, 'house fixture: four notes name the wine across both restaurants');
select is((select count(*)::int from pg_temp.notes_of(pg_temp.id('restaurant',1), pg_temp.id('wine',1))), 3,
 'house note read: the restaurant filter keeps the corpus to this house''s three notes');
select is((select count(*)::int from pg_temp.notes_of(pg_temp.id('restaurant',1), pg_temp.id('wine',1)) where id = pg_temp.id('note',4)), 0,
 'house note read: the stranger''s note is not returned');
select results_eq($$select score from pg_temp.notes_of(pg_temp.id('restaurant',1), pg_temp.id('wine',1)) order by score desc nulls last$$,
 $$values (92::smallint), (90::smallint), (null::smallint)$$, 'house note read: the scores are 92, 90 and one unscored note, never the stranger''s 50');
select is((select avg(score) from pg_temp.notes_of(pg_temp.id('restaurant',1), pg_temp.id('wine',1))), 91::numeric,
 'house note read: the scored notes average to 91 over two notes');
-- The descriptor embed: wine_note_descriptors(descriptor_slug, origin, descriptors(label, family)).
select results_eq(
 $$select d.descriptor_slug, d.origin, x.label, x.family from pg_temp.notes_of(pg_temp.id('restaurant',1), pg_temp.id('wine',1)) n
   join public.wine_note_descriptors d on d.note_id = n.id join public.descriptors x on x.slug = d.descriptor_slug order by d.descriptor_slug, n.id$$,
 $$values ('oaky'::text, 'confirmed'::text, 'Oaky'::text, 'oak'::text), ('oaky', 'confirmed', 'Oaky', 'oak'), ('smoky', 'inferred', 'Smoky', 'oak')$$,
 'house descriptor embed: each descriptor row carries its origin, label and family');
select is((select count(*)::int from pg_temp.notes_of(pg_temp.id('restaurant',1), pg_temp.id('wine',1)) n
   join public.wine_note_descriptors d on d.note_id = n.id where d.origin = 'confirmed' and d.descriptor_slug = 'smoky'), 0,
 'house descriptor embed: smoky is only ever inferred, so a confirmed-only count never includes it');
select is((select count(*)::int from pg_temp.notes_of(pg_temp.id('restaurant',1), pg_temp.id('wine',2))), 2, 'house unscored wine: both notes are read');
select is((select count(score)::int from pg_temp.notes_of(pg_temp.id('restaurant',1), pg_temp.id('wine',2))), 0, 'house unscored wine: neither note carries a score');
reset role;

-- The PostgREST embeds resolve only while each hop has exactly one foreign key.
select is((select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.wine_note_descriptors'::regclass and confrelid = 'public.wine_notes'::regclass), 1,
 'house embed: exactly one foreign key joins wine_note_descriptors to wine_notes');
select is((select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.wine_note_descriptors'::regclass and confrelid = 'public.descriptors'::regclass), 1,
 'house embed: exactly one foreign key joins wine_note_descriptors to descriptors');
select is((select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.wine_notes'::regclass and confrelid = 'public.wine_note_descriptors'::regclass), 0,
 'house embed: no reverse foreign key makes the descriptor hop ambiguous');

select * from finish();
