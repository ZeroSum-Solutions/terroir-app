// @vitest-environment node
//
// The `admin` of an older live suite, with the owner session faked: what it sends, what it gives back and what it refuses. No
// database. The suites in src/domains/identity use it on the real one.
import { describe, expect, it } from "vitest";

import { legacyAdmin } from "./legacy-restaurants";

/** An owner session that notes what it gets. It answers every read with `answer`, and refuses every write with `refusal` if there is one. */
function session(answer = "[]", refusal?: string) {
  const sent: string[] = [];
  const query = (sql: string) => (sent.push(sql), [answer]);
  const write = (sql: string) => {
    sent.push(sql);
    if (refusal) throw new Error(refusal);
  };
  return { sent, admin: legacyAdmin({ query, write }) };
}

describe("the admin of an older suite", () => {
  it("reads the columns it is asked for, of the rows that are named", async () => {
    const { sent, admin } = session('[{"id":"a","lwin7":null}]');
    expect(await admin.from("canonical_wines").select("id, lwin7").eq("producer", "O'Example").eq("cuvee", "Grand Vin")).toEqual({ data: [{ id: "a", lwin7: null }], error: null });
    expect(sent).toEqual([`SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]') FROM (SELECT "id", "lwin7" FROM public."canonical_wines" WHERE "producer" = 'O''Example' AND "cuvee" = 'Grand Vin') r`]);
  });

  it("gives one row as itself, and none or two as an error", async () => {
    const one = async (rows: string) => await session(rows).admin.from("wines").select("id").eq("id", "a").single();
    expect(await one('[{"id":"a"}]')).toEqual({ data: { id: "a" }, error: null });
    for (const rows of ["[]", '[{"id":"a"},{"id":"a"}]']) expect(await one(rows)).toMatchObject({ data: null, error: { code: "PGRST116" } });
  });

  it("writes and deletes, and gives a refusal of the database with its code", async () => {
    const { sent, admin } = session();
    expect(await admin.from("lwin_catalog").insert({ lwin_id: "1234567", producer: "Example" } as never)).toEqual({ data: null, error: null });
    expect(await admin.from("lwin_catalog").delete().in("lwin_id", ["1234567", "7654321"])).toEqual({ data: null, error: null });
    await admin.from("lwin_catalog").delete().in("lwin_id", []);
    expect(sent.map((sql) => /BEGIN (.*?); EXCEPTION/.exec(sql)?.[1])).toEqual([
      `INSERT INTO public."lwin_catalog" ("lwin_id", "producer") VALUES ('1234567', 'Example')`,
      `DELETE FROM public."lwin_catalog" WHERE "lwin_id" IN ('1234567', '7654321')`,
      'DELETE FROM public."lwin_catalog" WHERE false',
    ]);
    const refused = session("[]", "psql:/owner.sql:20: ERROR:  LEGACY_ADMIN_REFUSED 23505 duplicate key value violates unique constraint \"x\"\nCONTEXT:  PL/pgSQL function");
    expect((await refused.admin.from("lwin_catalog").insert({ lwin_id: "1234567" } as never)).error).toEqual({ code: "23505", message: 'duplicate key value violates unique constraint "x"' });
  });

  it("calls a function with its values by name", async () => {
    const { sent, admin } = session('"estate o"');
    expect(await admin.rpc("identity_normalize_text", { raw: "O'Estate" } as never)).toEqual({ data: "estate o", error: null });
    expect(sent).toEqual([`SELECT coalesce(to_jsonb(public."identity_normalize_text"("raw" => 'O''Estate')), 'null')`]);
  });

  it("refuses what it would answer wrongly: an option of a read, and a function that gives no row or several", async () => {
    await expect(Promise.resolve(session().admin.from("wines").select("id", { count: "exact", head: true }).eq("name", "a"))).rejects.toThrow(/takes no options/);
    for (const rows of [[], ["1", "2"]]) await expect(legacyAdmin({ query: () => rows, write: () => {} }).rpc("match_lwin", { q: "a" } as never)).rejects.toThrow(/answers with \d rows/);
  });

  it("sends nothing that is about every row, that carries SQL as a name, or that could end its quote", async () => {
    const { sent, admin } = session();
    await expect(Promise.resolve(admin.from("wines").delete())).rejects.toThrow(/names no rows/);
    await expect(Promise.resolve(admin.from("wines").select("id"))).rejects.toThrow(/names no rows/);
    expect(() => admin.from("auth.users")).toThrow(/REFUSING/);
    await expect(Promise.resolve(admin.from("wines").select("id, restaurants(name)").eq("id", "a"))).rejects.toThrow(/REFUSING/);
    expect(() => admin.from("wines").select("id").eq("id = id or id", "a")).toThrow(/REFUSING/);
    expect(() => admin.from("wines").select("id").eq("bin_id", null)).toThrow(/nothing equals null/);
    await expect(admin.from("wines").insert({ name: "$legacy_admin$" } as never)).rejects.toThrow(/quote tag/);
    expect(sent).toEqual([]);
  });

  it("throws what never got to the database, so that no check takes it for a refusal", async () => {
    await expect(session("[]", "connection refused").admin.from("wines").insert({ name: "x" } as never)).rejects.toThrow("connection refused");
  });
});
