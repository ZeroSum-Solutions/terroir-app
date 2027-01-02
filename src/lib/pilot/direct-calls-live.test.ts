// @vitest-environment node
//
// The database called directly, past the app, with the public key and no session: the key is in every browser, so anybody can do
// this (item 5 of the definition of done). Signed-out reads go through the app's server alone, after the age question.
//
// Only `pnpm verify:phase <this file>` runs it. Every call that could change something must be refused.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPilotFreshFixture, loadFreshRuntimeEnv, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { liveRunRequested, ownerTargetFor } from "@/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

const live = liveRunRequested();
const id = () => crypto.randomUUID();
/** A restaurant with a list that its guests can read and one that it is still working on, each with one wine by the glass. */
const shown = { wine: id(), list: id(), section: id(), item: id() }, hidden = { wine: id(), list: id(), section: id(), item: id() };

/** What its guests read signed out, and of two tables only these columns (0081). */
const MENU: Record<string, string> = {
  restaurants: "eightysix_strategy,id,logo_url,name", wine_list_items: "*", wine_list_sections: "*", wine_lists: "*",
  wines: "hero_image_url,id,is_eightysixed,name,producer,region,serving_temp_label,serving_temp_max,serving_temp_min,varietal,vintage",
};
/** Functions of the restaurant side from before 0152 that the key may call. What they then say about a restaurant's own rows is below. */
const olderCalls = (restaurant: string): Record<string, object> => ({
  add_manual_overrides: { p_wine_id: shown.wine, p_fields: ["region"] }, dismiss_pricing_alert: { p_wine_id: shown.wine, p_days: 1 },
  enrich_wines_batch: { p_restaurant_id: restaurant, p_enrichments: [{ id: shown.wine, region: "Elsewhere" }] }, list_open_bottle_items: { p_restaurant_id: restaurant },
  merge_wines: { p_source_wine_id: hidden.wine, p_target_wine_id: shown.wine }, reconcile_open_bottle: { p_wine_id: shown.wine, p_new_remaining_ml: 1 },
  reconcile_open_bottles_batch: { p_entries: [{ wine_id: shown.wine, new_remaining_ml: 1 }] }, record_pour: { p_wine_id: shown.wine, p_ml: 1 },
  reorder_wine_list_items: { p_ordered_ids: [shown.item] }, snooze_drink_window_alert: { p_wine_id: shown.wine, p_days: 1 },
  undo_last_pour: { p_wine_id: shown.wine }, wine_published_list_slugs: { p_wine_id: shown.wine, p_restaurant_id: restaurant },
});
/** These only work on the text they are given. */
const TEXT_FUNCTIONS = ["generate_slug", "identity_normalize_text", "immutable_unaccent"];
const OLDER_FUNCTIONS = [...Object.keys(olderCalls("")), ...TEXT_FUNCTIONS].sort();

// What the database holds says what is called, so a new table, function or bucket is in it from its first day.
const RELATIONS = `select c.relkind::text || '|' || c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'f', 'v', 'm')`;
const READABLE = `select c.relname || '|' || case when has_table_privilege('anon', c.oid, 'select') then '*' else string_agg(a.attname, ',' order by a.attname) end
  from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and has_column_privilege('anon', c.oid, a.attnum, 'select')
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'f', 'v', 'm') group by c.oid, c.relname order by c.relname`;
const FUNCTIONS = `select p.proname || '|' || coalesce(array_to_string((p.proargnames)[1:p.pronargs], ',', ''), '') from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.prokind in ('f', 'p') and p.prorettype <> 'trigger'::regtype and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')`;

let fixture: PilotFreshFixture;
let anybody: SupabaseClient;
let restaurant: string;
const owner = () => ownerTargetFor(loadFreshRuntimeEnv());
const ask = (sql: string) => runOwnerQuery(owner(), sql).map((row) => row.split("|"));

describe.skipIf(!live).sequential("direct calls with the public key and no session (live)", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
    anybody = fixture.createAnonymousClient();
    restaurant = fixture.record().signupRestaurantIds.a1;
    for (const [{ wine, list, section, item }, name, published] of [[shown, "Shown", true], [hidden, "Hidden", false]] as const) runOwnerSql(owner(), `
insert into public.wines(id, restaurant_id, name, producer) values (${sqlLiteral(wine)}, ${sqlLiteral(restaurant)}, '${name}', 'Domaine Exemple');
insert into public.wine_lists(id, restaurant_id, name, slug, is_published) values (${sqlLiteral(list)}, ${sqlLiteral(restaurant)}, '${name}', ${sqlLiteral(`direct-${list}`)}, ${published});
insert into public.wine_list_sections(id, wine_list_id, name) values (${sqlLiteral(section)}, ${sqlLiteral(list)}, 'Red');
insert into public.wine_list_items(id, section_id, wine_id, restaurant_id, glass_pour_ml) values (${sqlLiteral(item)}, ${sqlLiteral(section)}, ${sqlLiteral(wine)}, ${sqlLiteral(restaurant)}, 150);`);
  }, 60_000);
  afterAll(async () => {
    if (!fixture) return;
    runOwnerSql(owner(), `delete from public.wine_lists where id in (${sqlLiteral(shown.list)}, ${sqlLiteral(hidden.list)}); delete from public.wines where id in (${sqlLiteral(shown.wine)}, ${sqlLiteral(hidden.wine)});`);
    expect((await fixture.cleanup()).kind).toBe("removed");
  }, 60_000);

  test("only a restaurant's menu and the older functions are open to it", () => {
    expect(Object.fromEntries(ask(READABLE))).toEqual(MENU);
    expect(ask(`${RELATIONS} and (has_table_privilege('anon', c.oid, 'insert, update, delete, truncate') or has_any_column_privilege('anon', c.oid, 'insert, update'))`)).toEqual([]);
    expect(ask(`${FUNCTIONS} and has_function_privilege('anon', p.oid, 'execute') order by p.proname`).map(([name]) => name)).toEqual(OLDER_FUNCTIONS);
  });

  test("of a menu it reads the published list and nothing of the other, and the older functions give and change nothing", async () => {
    const rows = async (table: string, column: string, ids: string[]) => (await anybody.from(table).select("id").in(column, ids)).data?.map((row) => row.id as string);
    expect(await rows("restaurants", "id", [restaurant])).toEqual([restaurant]);
    expect(await rows("wine_lists", "restaurant_id", [restaurant])).toEqual([shown.list]);
    expect(await rows("wine_list_sections", "wine_list_id", [shown.list, hidden.list])).toEqual([shown.section]);
    expect(await rows("wine_list_items", "restaurant_id", [restaurant])).toEqual([shown.item]);
    expect(await rows("wines", "id", [shown.wine, hidden.wine])).toEqual([shown.wine]);

    const answers: Record<string, unknown> = {}, calls = olderCalls(restaurant);
    for (const [name, values] of Object.entries(calls)) {
      const { data, error } = await anybody.rpc(name, values);
      answers[name] = error ? error.code : data;
    }
    expect(answers).toEqual({
      ...Object.fromEntries(Object.keys(calls).map((name) => [name, "42501"])), list_open_bottle_items: [], wine_published_list_slugs: [],
      merge_wines: "P0001", // "forbidden: manager role required to merge wines", raised without a code.
    });
  }, 60_000);

  test("every other table and view refuses a read, and every table refuses a new row", async () => {
    const relations = ask(RELATIONS);
    const answers: string[] = [];
    expect(relations.length).toBeGreaterThan(100);
    for (const [kind, name] of relations) {
      if (!(name in MENU)) answers.push(`read ${name}: ${(await anybody.from(name).select("*").limit(1)).error?.code}`);
      // A view that takes new rows from nobody says that first. The rights of all of them are in the first test.
      if (kind !== "v" && kind !== "m") answers.push(`write ${name}: ${(await anybody.from(name).insert({})).error?.code}`);
    }
    expect(answers.filter((answer) => !answer.endsWith(": 42501"))).toEqual([]);
  }, 180_000);

  test("every other function refuses a call", async () => {
    const functions = ask(FUNCTIONS).filter(([name]) => !OLDER_FUNCTIONS.includes(name));
    const answers: string[] = [];
    expect(functions.length).toBeGreaterThan(100);
    for (const [name, names] of functions) {
      const { error } = await anybody.rpc(name, Object.fromEntries(names.split(",").filter(Boolean).map((argument) => [argument, null])));
      answers.push(`${name}(${names}): ${error?.code}`);
    }
    expect(answers.filter((answer) => !answer.endsWith(": 42501"))).toEqual([]);
  }, 180_000);

  test("no bucket takes a file or lists one", async () => {
    // Of a type that the bucket takes, because a wrong one is refused before the rights are looked at.
    const buckets = ask("select id || '|' || coalesce(allowed_mime_types[1], 'image/png') from storage.buckets order by id");
    expect(buckets.length).toBeGreaterThan(0);
    for (const [name, contentType] of buckets) {
      const bucket = anybody.storage.from(name);
      expect((await bucket.upload(`${restaurant}/${id()}`, "x", { contentType })).error?.message, name).toBe("new row violates row-level security policy");
      expect((await bucket.list(restaurant)).data, name).toEqual([]);
    }
  }, 60_000);

  test("nobody makes an account with it", async () => {
    // The app's server makes each one. The password is too short on purpose, so that none is left if this ever fails. It does on
    // a stack that was built before its Auth settings changed: build that one again.
    const { data, error } = await anybody.auth.signUp({ email: `direct-${id()}@example.test`, password: "x" });
    expect([data.user, error?.code]).toEqual([null, "signup_disabled"]);
  });
});
