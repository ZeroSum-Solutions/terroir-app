// @vitest-environment node
//
// The legacy live helper's session with the environment and the owner session faked:
// what it reads before a write, what it refuses, and what it sends. No database. The
// round-1 review probes P1-P3 are kept here as permanent tests.
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every statement the fake owner session received, in order, with its mode. */
const sent: { mode: "read" | "write"; sql: string }[] = [];
/** The fake catalog and data: answers to the reads the helper builds. */
const catalog = { unique: "unique|1", fks: ["fks|0"], held: "held|0", refCount: "0", leftover: "0" };
/** The fake grants scopeOf reads in the owner session, and what the fake signed-in client sees. */
const grants = { businessIds: ["b-1", "b-2"], venueIds: ["v-1"] };
const seen: Record<string, string[]> = { restaurants: ["r-1"], businesses: ["b-1", "b-2"], venues: ["v-1"] };

vi.mock("./pilot-fresh-env", () => ({
  loadFreshRuntimeEnv: () => ({}),
  ownerTargetFor: () => ({ dbUrl: "x", ownerRole: "postgres", systemIdentifier: "1" }),
}));
vi.mock("./pilot-fresh-guarded", () => ({ assertNoLiveInjection: () => {} }));
vi.mock("./pilot-fresh-sql", async (orig) => ({
  ...(await orig<typeof import("./pilot-fresh-sql")>()),
  runOwnerSql: (_target: unknown, sql: string) => { sent.push({ mode: "write", sql }); },
  runOwnerQuery: (_target: unknown, sql: string) => {
    sent.push({ mode: "read", sql });
    if (sql.startsWith("SELECT 'unique|'")) return catalog.unique ? [catalog.unique] : [];
    if (sql.startsWith("SELECT 'fk|'")) return catalog.fks;
    if (sql.startsWith("SELECT 'held|'")) return [catalog.held];
    if (sql.startsWith("SELECT DISTINCT g.tenant_id")) return grants.businessIds;
    if (sql.startsWith("SELECT DISTINCT g.venue_id")) return grants.venueIds;
    const labels = [...sql.matchAll(/^SELECT '((?:tracked|ref)\|[^']*)'/gm)].map((m) => m[1]);
    if (labels.length > 0) {
      // The recount starts with a tracked line; the pre-cleanup reference read has only ref lines.
      const count = labels[0].startsWith("tracked|") ? catalog.leftover : catalog.refCount;
      return labels.map((label) => `${label}|${count}`);
    }
    throw new Error(`the fake owner session has no answer for: ${sql.slice(0, 60)}`);
  },
}));

import { openLegacyLive } from "./legacy-live";
import { buildLegacyInsertSql } from "./legacy-live-sql";
import { legacyScopeMismatch, sameIds } from "./legacy-live-scope";

const fixtureCleanup = vi.fn(async () => ({ kind: "removed" as const, detail: "" }));
/** A signed-in client that reads `seen` for each scope table. */
const fakeClient = { from: (table: string) => ({ select: () => Promise.resolve({ data: (seen[table] ?? []).map((id) => ({ id })), error: null }) }) };
const fixture = () => Promise.resolve({
  record: () => ({ ids: { actorRowIds: { a1: "actor-a1" } }, signupRestaurantIds: { a1: "r-1" } }),
  createJwtClient: async () => ({ client: fakeClient, accessToken: "token" }),
  cleanup: fixtureCleanup,
} as never);
const writes = () => sent.filter((entry) => entry.mode === "write").map((entry) => entry.sql);

beforeEach(() => {
  sent.length = 0;
  Object.assign(catalog, { unique: "unique|1", fks: ["fks|0"], held: "held|0", refCount: "0", leftover: "0" });
  Object.assign(grants, { businessIds: ["b-1", "b-2"], venueIds: ["v-1"] });
  Object.assign(seen, { restaurants: ["r-1"], businesses: ["b-1", "b-2"], venues: ["v-1"] });
  fixtureCleanup.mockClear();
});

describe("round-1 probes", () => {
  it("P1 twin sweep: a row that only shares the key is not deleted", () => {
    const sql = buildLegacyInsertSql("xwines_catalog", "wine_id", [{ wine_id: 1 }]);
    expect(sql.split("\n")[0]).not.toBe(`DELETE FROM public."xwines_catalog" WHERE ("wine_id" IS NOT DISTINCT FROM 1);`);
    expect(sql).not.toMatch(/\bDELETE\b/);
  });

  it("P2 cleanup: a key column that is not unique in the table is refused", async () => {
    const live = await openLegacyLive(fixture);
    catalog.unique = "unique|0"; // producer_backfill_audit.wine_id carries only a plain index
    expect(() => live.insert("producer_backfill_audit", "wine_id", [{ wine_id: "w-1", old_producer: "a" }])).toThrow(/REFUSING/);
    expect(writes()).toEqual([]);
  });

  it("P2 fail-closed: an empty or unexpected catalog answer is a refusal too", async () => {
    const live = await openLegacyLive(fixture);
    for (const answer of ["", "0", "1", "unique|"]) {
      catalog.unique = answer;
      expect(() => live.insert("xwines_catalog", "wine_id", [{ wine_id: 1, name: "x" }]), answer).toThrow(/REFUSING/);
    }
    expect(writes()).toEqual([]);
  });

  it("P3 query: the helper hands a suite no raw owner query, so suite SQL cannot end the read-only transaction", async () => {
    const live = await openLegacyLive(fixture);
    expect(live).not.toHaveProperty("query");
    expect(Object.keys(live).sort()).toEqual(["cleanup", "fixture", "insert", "scopeOf", "signIn"]);
    expect(sent).toEqual([]);
  });
});

describe("insert", () => {
  it("reads the unique key and the foreign keys before its one write, and tracks the keys after it", async () => {
    const live = await openLegacyLive(fixture);
    live.insert("xwines_catalog", "wine_id", [{ wine_id: 1, name: "x" }]);
    expect(sent.map((entry) => `${entry.mode}:${entry.sql.slice(0, 15)}`)).toEqual([
      "read:SELECT 'unique|", "read:SELECT 'fk|' ||", "read:SELECT 'held|' ", "write:CREATE TEMP TAB",
    ]);
  });

  it("refuses a foreign key into the table that does not reference the cleanup key, before any write", async () => {
    const live = await openLegacyLive(fixture);
    catalog.fks = ["fk|public|other|wine_name|name", "fks|1"];
    expect(() => live.insert("xwines_catalog", "wine_id", [{ wine_id: 1, name: "x" }])).toThrow(/not the cleanup key/);
    catalog.fks = ["fk|public|xwines_vintages|wine_id|wine_id"]; // the count line is missing
    expect(() => live.insert("xwines_catalog", "wine_id", [{ wine_id: 1, name: "x" }])).toThrow(/incomplete/);
    expect(writes()).toEqual([]);
  });

  it("refuses a key value that carries the guard's quote tag before any read or write", async () => {
    const live = await openLegacyLive(fixture);
    expect(() => live.insert("xwines_catalog", "name", [{ name: "a$legacy_live_guard$b", wine_id: 1 }])).toThrow(/guard quote tag/);
    expect(sent).toEqual([]);
  });
});

describe("signIn checks the client's scope id for id", () => {
  it("hands out the client when it sees exactly the granted ids", async () => {
    const live = await openLegacyLive(fixture);
    await expect(live.signIn("a1")).resolves.toMatchObject({
      actor: "a1", restaurantId: "r-1", businessIds: ["b-1", "b-2"], venueIds: ["v-1"], accessToken: "token",
    });
  });

  it("refuses a client that sees as many ids as it was granted but a different one", async () => {
    const live = await openLegacyLive(fixture);
    seen.businesses = ["b-1", "b-3"];
    await expect(live.signIn("a1")).rejects.toThrow(
      'REFUSING: the signed-in client for "a1" does not see exactly its scope (businesses seen [b-1, b-3], granted [b-1, b-2]).',
    );
    seen.businesses = ["b-1", "b-2"];
    seen.restaurants = ["r-9"];
    await expect(live.signIn("a1")).rejects.toThrow(/restaurants seen \[r-9\], granted \[r-1\]/);
  });

  it("refuses a client that sees fewer or more ids than it was granted", async () => {
    const live = await openLegacyLive(fixture);
    seen.venues = [];
    await expect(live.signIn("a1")).rejects.toThrow(/venues seen \[\], granted \[v-1\]/);
    seen.venues = ["v-1", "v-2"];
    await expect(live.signIn("a1")).rejects.toThrow(/venues seen \[v-1, v-2\], granted \[v-1\]/);
  });
});

describe("cleanup and referencing rows", () => {
  async function trackedCatalogRow() {
    const live = await openLegacyLive(fixture);
    catalog.fks = ["fk|public|xwines_vintages|wine_id|wine_id", "fk|public|canonical_wines|xwines_wine_id|wine_id", "fks|2"];
    live.insert("xwines_catalog", "wine_id", [{ wine_id: 999999911, name: "x" }]);
    sent.length = 0;
    return live;
  }

  it("refuses and deletes nothing while a row outside this run points at a tracked row", async () => {
    const live = await trackedCatalogRow();
    catalog.refCount = "1";
    await expect(live.cleanup()).rejects.toThrow(/REFUSING: rows outside this run point at tracked rows/);
    expect(writes()).toEqual([]);
    // The recount still runs and names the referencing tables; the fixture's cleanup still runs.
    expect(sent.at(-1)?.sql).toContain(`FROM "public"."xwines_vintages" WHERE "wine_id" IN (999999911)`);
    expect(sent.at(-1)?.sql).toContain(`FROM "public"."canonical_wines" WHERE "xwines_wine_id" IN (999999911)`);
    expect(fixtureCleanup).toHaveBeenCalledOnce();
  });

  it("deletes behind a guard per referencing table when nothing points at the tracked rows", async () => {
    const live = await trackedCatalogRow();
    await expect(live.cleanup()).resolves.toBeUndefined();
    const [deletion] = writes();
    expect(deletion.match(/LEGACY_LIVE_REFERENCED/g)).toHaveLength(2);
    expect(deletion.lastIndexOf("LEGACY_LIVE_REFERENCED")).toBeLessThan(deletion.indexOf("DELETE FROM"));
  });

  it("fails when the recount finds a referencing or tracked row left", async () => {
    const live = await trackedCatalogRow();
    catalog.leftover = "1";
    await expect(live.cleanup()).rejects.toThrow(/LEGACY_LIVE_LEFTOVER/);
  });
});

describe("scope check (pure)", () => {
  const granted = { restaurantIds: ["r-1"], businessIds: ["b-1", "b-2"], venueIds: ["v-1"] };

  it("compares ids, not counts", () => {
    expect(sameIds(["b-2", "b-1"], ["b-1", "b-2"])).toBe(true);
    expect(sameIds(["b-1", "b-3"], ["b-1", "b-2"])).toBe(false);
    expect(sameIds(["b-1"], ["b-1", "b-2"])).toBe(false);
    expect(legacyScopeMismatch("a1", { ...granted, businessIds: ["b-2", "b-1"] }, granted)).toBeNull();
    // Equal counts, a different venue: refused.
    expect(legacyScopeMismatch("a1", { ...granted, venueIds: ["v-9"] }, granted)).not.toBeNull();
  });

  it("names the seen and granted ids of every table that differs", () => {
    expect(legacyScopeMismatch("a1", { ...granted, venueIds: ["v-9"], businessIds: ["b-1", "b-3"] }, granted)).toBe(
      'REFUSING: the signed-in client for "a1" does not see exactly its scope '
      + "(businesses seen [b-1, b-3], granted [b-1, b-2]; venues seen [v-9], granted [v-1]).",
    );
  });
});
