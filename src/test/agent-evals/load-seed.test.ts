// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { WRITTEN_TABLES, assertFirstLoad, cleanUp, cleanupLine, loadEmail, openLoadAccounts, type Account } from "./load-accounts";
import { SIZES, loadId, plannedTotals, receiptCount, type Scope } from "./load-plan";
import { WRITES, asPersonSql, countsSql, readRows, readTenantIds, seedTenant, type LoadDb } from "./load-seed";

const RUN = "0123456789ab";
const id = (kind: string, n = 0) => loadId("fixture", "large", kind, n);
const scope: Scope = { actorId: id("actor"), tenantId: id("tenant"), venueId: id("venue") };
const schema = readFileSync(join(process.cwd(), "supabase/schema.snapshot.sql"), "utf8");
const tableSql = (table: string) => new RegExp(`create table public\\.${table} \\(([\\s\\S]*?)\\n\\);`, "i").exec(schema)?.[1] ?? "";

type Sent = { write: string; items: { key: string; command: Record<string, unknown> }[] };
const sentBy = (sql: string): Sent => ({
  write: /PERFORM public\.(\w+)\(/.exec(sql)![1], items: JSON.parse(/jsonb_array_elements\('(.*)'::jsonb\)/.exec(sql)![1].replaceAll("''", "'")),
});

/** Just enough of the database for the seed: what it was sent, as the rows it would then read. */
function fakeDb(patch: { missing?: "sales" | "lot"; counts?: object } = {}) {
  const sent: Sent[] = [];
  const of = (write: string, kind?: string) => sent.filter((batch) => batch.write === write).flatMap((batch) => batch.items).filter((item) => !kind || item.command.kind === kind);
  const size = SIZES.trial.large;
  const rowsFor = (sql: string): Record<string, unknown>[] => {
    const lots = of(WRITES.receipt).map((item, n) => ({ id: id("lot", n), package: item.command.package_id, packages: Number(item.command.package_count) }));
    if (sql.includes("public.physical_bottles b")) {
      // Only a lot that was asked to has bottles.
      const tracked = new Set(of(WRITES.materialize).map((item) => item.command.lotId));
      return lots.flatMap((lot, n) => Array.from({ length: tracked.has(lot.id) ? lot.packages : 0 }, (_, at) => ({ id: id("bottle", n * 1_000 + at), lot: lot.id, wine: id("wine"), package: lot.package, capacity: 750, remaining: 750, version: 0, status: "sealed" })));
    }
    if (sql.includes("public.stock_lots l")) {
      const packages = Number(/r\.received_packages = (\d+)/.exec(sql)![1]);
      return lots.filter((lot) => lot.packages === packages).slice(patch.missing === "lot" ? 1 : 0).map((lot) => ({ id: lot.id }));
    }
    if (sql.includes("public.physical_stock_events e")) return of(WRITES.service, "pour").map((item) => ({ id: item.key, bottle: item.command.bottleId }));
    return patch.missing === "sales" ? [] : of(WRITES.pos, "observe").map((item) => ({ id: item.key, till: item.command.sourceEventId }));
  };
  const db: LoadDb = {
    owner: (sql) => { sent.push(sentBy(sql)); },
    ownerQuery: (sql) => {
      if (sql.includes("receiptLines")) return [JSON.stringify({ ...plannedTotals(size), ...patch.counts })];
      const after = /> '([0-9a-f-]+)'::uuid/.exec(sql)?.[1] ?? "";
      return rowsFor(sql).sort((a, b) => String(a.id).localeCompare(String(b.id))).filter((row) => String(row.id) > after).slice(0, 2_000).map((row) => JSON.stringify(row));
    },
  };
  return { db, sent, of };
}
const input = { run: RUN, tenant: "large", size: SIZES.trial.large, userId: id("user"), scope, listed: [{ packageId: id("package"), approvalId: id("approval") }] } as const;

describe("a batch of writes", () => {
  const sql = asPersonSql(id("user"), "service", scope, [{ key: id("key"), command: { note: "a person's $1 \\ note" } }]);

  it("runs the product's own function as the signed-in person, inside the owner session's transaction", () => {
    expect(sql).toContain(`"sub":"${id("user")}","role":"authenticated"`);
    expect(sql.indexOf("SET LOCAL ROLE authenticated;")).toBeLessThan(sql.indexOf("DO $load$"));
    expect(sql).toContain(`PERFORM public.pilot_commit_physical_service('${scope.tenantId}'::uuid, '${scope.venueId}'::uuid, item.key::uuid, item.command);`);
    expect(sql).not.toMatch(/\b(COMMIT|ROLLBACK|RESET ROLE|INSERT|UPDATE|DELETE)\b/);
    expect(sql).not.toMatch(/^\s*\\/m);
  });

  it("carries the commands unchanged and in order", () => {
    expect(sentBy(sql).items).toEqual([{ key: id("key"), command: { note: "a person's $1 \\ note" } }]);
    expect(sql).toContain("WITH ORDINALITY");
  });

  it("refuses an empty batch, text that would end the block and an id that is none", () => {
    expect(() => asPersonSql(id("user"), "pos", scope, [])).toThrow("empty");
    expect(() => asPersonSql(id("user"), "pos", scope, [{ key: id("key"), command: { note: "$load$" } }])).toThrow("cannot be quoted");
    expect(() => asPersonSql("x' OR true", "pos", scope, [{ key: id("key"), command: {} }])).toThrow();
  });

  it.each(Object.values(WRITES))("calls %s, which the schema has with these arguments", (name) => {
    expect(schema).toMatch(new RegExp(`function public\\.${name}\\(\\s*p_\\w+ uuid,\\s*p_\\w+ uuid,\\s*p_\\w+ uuid,\\s*p_\\w+ jsonb`, "i"));
  });
});

describe("the seed", () => {
  it("sends the whole plan in order, never splits a bottle, and links each matched sale to the pour of its bottle", () => {
    const { db, sent, of } = fakeDb(), log = vi.fn();
    expect(seedTenant({ db, ...input, log })).toEqual(plannedTotals(input.size));
    expect([...new Set(sent.map((batch) => batch.write))]).toEqual([WRITES.receipt, WRITES.materialize, WRITES.service, WRITES.pos]);
    expect(of(WRITES.receipt)).toHaveLength(receiptCount(input.size));
    expect(of(WRITES.materialize)).toHaveLength(input.size.tracked.receipts);
    expect(of(WRITES.service)).toHaveLength(plannedTotals(input.size).events);
    for (const batch of sent.filter((one) => one.write === WRITES.service)) expect(batch.items[0].command.kind).toBe("open");
    expect(of(WRITES.service, "open")).toHaveLength(plannedTotals(input.size).finishedBottles + input.size.open);
    const pours = new Map(of(WRITES.service, "pour").map((item) => [item.key, item.command.bottleId]));
    const links = of(WRITES.pos, "link");
    expect(links).toHaveLength(input.size.matched);
    expect(new Set(links.map((item) => pours.get(String(item.command.physicalEventId)))).size).toBe(input.size.matched);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^large: 120 receipts in \d+ s$/));
  });

  it("stops when a tracked delivery is missing, a sale was not saved, or when the database holds something other than the plan", () => {
    expect(() => seedTenant({ db: fakeDb({ missing: "lot" }).db, ...input })).toThrow("the load planned 20 tracked deliveries and the database holds 19");
    expect(() => seedTenant({ db: fakeDb({ missing: "sales" }).db, ...input })).toThrow("load sale 1 or its pour was not saved");
    expect(() => seedTenant({ db: fakeDb({ counts: { events: 7 } }).db, ...input })).toThrow("the large load business is not what was planned: events 7, planned 610");
  });

  it("reads rows a page at a time and never the same page twice", () => {
    const pages = [[id("a"), id("b")], [id("c")], []], asked: string[] = [];
    const rows = readRows({ owner: () => undefined, ownerQuery: (sql) => { asked.push(sql); return pages[asked.length - 1].map((value) => JSON.stringify({ id: value })); } },
      "json_build_object('id', t.id)", "public.receipts t", "true", "t.id");
    expect(rows.map((row) => row.id)).toEqual(pages.flat());
    expect(asked[0]).not.toContain("t.id >");
    expect(asked[1]).toContain(`t.id > '${id("b")}'::uuid`);
    expect(asked.every((sql) => sql.endsWith("ORDER BY t.id LIMIT 2000"))).toBe(true);
  });

  it("only names tables and columns the schema has", () => {
    for (const [table, column] of WRITTEN_TABLES) expect(tableSql(table), table).toMatch(new RegExp(`(^|\\s|,)${column} uuid`));
    const asked: string[] = [];
    readTenantIds({ owner: () => undefined, ownerQuery: (sql) => { asked.push(sql); return []; } }, scope);
    for (const table of [...asked, countsSql(scope)].flatMap((sql) => [...sql.matchAll(/FROM public\.(\w+)/g)].map((match) => match[1]))) {
      expect(tableSql(table), table).toMatch(/\bid uuid[\s\S]*owner_tenant_id uuid/);
    }
    for (const column of ["lot_id", "wine_id", "captured_capacity_ml", "remaining_ml", "state_version", "status"]) expect(tableSql("physical_bottles")).toContain(column);
    expect(tableSql("stock_lots")).toContain("origin_disposition_id uuid");
    expect(tableSql("receipt_line_dispositions")).toContain("receipt_line_id uuid");
    expect(tableSql("receipt_lines")).toContain("received_packages ");
    expect(tableSql("physical_stock_events")).toMatch(/bottle_id uuid[\s\S]*event_kind text/);
    expect(tableSql("pilot_pos_observations")).toContain("source_event_id text");
  });
});

describe("the cleanup", () => {
  const people: Account[] = [{ id: id("one"), email: loadEmail(RUN, "large") }, { id: id("two"), email: loadEmail(RUN, "small") }];
  /** `open` can still sign in; `blocked` are left from earlier runs. */
  function accounts(open: Account[], extra: string[] = [], blocked: Account[] = []) {
    const asked: string[] = [];
    const db: LoadDb = {
      owner: () => { throw new Error("the cleanup deletes nothing"); },
      ownerQuery: (sql) => {
        asked.push(sql);
        if (!sql.startsWith("SELECT u.id")) return ["tenants 2", "receipts 6240", "stock_postings 0"];
        return [...open, ...(sql.includes("banned_until") ? [] : blocked)].map((one) => `${one.id} ${one.email}`).concat(extra);
      },
    };
    return { db, asked, open };
  }

  it("blocks every open load sign-in, another run's too, and says which rows stay", async () => {
    const blocked: Account[] = [], { db, open, asked } = accounts([...people], [], blocked);
    const block = vi.fn(async () => { blocked.push(...open.splice(0)); });
    const result = await cleanUp(db, block);
    expect(block).toHaveBeenCalledTimes(1);
    expect(blocked).toEqual(people);
    expect(result).toEqual({ blocked: 2, retained: [{ table: "tenants", rows: 2 }, { table: "receipts", rows: 6240 }] });
    expect(cleanupLine(result)).toBe("cleanup: retained. 2 sign-in(s) blocked; at least 6242 rows of this and earlier loads stay in the local database, because stock history cannot be deleted by any role: tenants 2, receipts 6240");
    expect(asked.at(-1)).toContain(`a.auth_user_id IN ('${id("one")}'::uuid, '${id("two")}'::uuid)`);
  });

  it("never touches an account that is not exactly a load account", () => {
    const { db } = accounts([], [`${id("x")} load-manager@example.test`, `${id("y")} load-${RUN}-large@example.test.example`]);
    expect(openLoadAccounts(db)).toEqual([]);
  });

  it("fails when a sign-in is still open, and has nothing to do when there is none", async () => {
    await expect(cleanUp(accounts([...people]).db, async () => undefined)).rejects.toThrow("2 load sign-in(s) are still open");
    const block = vi.fn();
    const result = await cleanUp(accounts([]).db, block);
    expect(block).not.toHaveBeenCalled();
    expect(cleanupLine(result)).toBe("cleanup: 0 sign-in(s) blocked, no business rows of any load in the database");
  });

  it("still says which rows stay when it runs again with every sign-in blocked", async () => {
    const result = await cleanUp(accounts([], [], people).db, vi.fn());
    expect(result).toMatchObject({ blocked: 0, retained: [{ table: "tenants", rows: 2 }, { table: "receipts", rows: 6240 }] });
    expect(cleanupLine(result)).toMatch(/^cleanup: retained\. 0 sign-in\(s\) blocked; at least 6242 rows/);
  });

  it("lets limits be recorded only where no load ran before", () => {
    expect(() => assertFirstLoad(accounts([]).db)).not.toThrow();
    expect(() => assertFirstLoad(accounts([], [], people).db)).toThrow("limits are recorded only in a fresh local database: 2 load account(s) of earlier runs are here");
  });
});
