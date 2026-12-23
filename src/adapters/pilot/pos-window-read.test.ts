import { beforeEach, describe, expect, it, vi } from "vitest";
import { actorUserId, id, scope } from "@/domains/pilot/pos/fixtures.test-helper";
import { olderPosUntil } from "@/domains/pilot/pos/period";
import { actionablePosSales, buildPosExceptions, matchingPosPours } from "@/domains/pilot/pos/exceptions";
import { fakeDatabase, grantRow, linkRow, lotRow, pourRow, saleRow, undoRow } from "./pos-read.fake.test-helper";
const physical = vi.hoisted(() => vi.fn());
vi.mock("./physical-stock", () => ({ readPhysicalStock: physical }));
import { readPosWorkspace } from "./pos-read";
import { PosWindowChanged } from "./pos-window-read";

const now = new Date("2026-12-22T12:00:00Z");
const recent = "2026-12-20T20:00:00Z", old = "2026-06-01T20:00:00Z";
type Tables = Record<string, Record<string, unknown>[]>;
type Options = Parameters<typeof fakeDatabase>[1];
const database = (tables: Tables, options?: Options) => fakeDatabase({ stock_lots: [lotRow()], scope_grants: [grantRow], ...tables }, options);
const many = (count: number, start: number, row: (n: number) => Record<string, unknown>) => Array.from({ length: count }, (_, n) => row(start + n));
const ids = (rows: { id: string }[]) => rows.map(row => row.id).sort();
beforeEach(() => physical.mockResolvedValue({ bottles: [], lots: [] }));

describe("sales and pours read in a window of dates", () => {
  it("returns recent records after months of service without reading the old ones", async () => {
    const db = database({
      pilot_pos_observations: [...many(12_000, 100_000, n => saleRow(n, old)), ...many(50, 200_000, n => saleRow(n, recent))],
      physical_stock_events: [...many(12_000, 300_000, n => pourRow(n, old)), ...many(50, 400_000, n => pourRow(n, recent)), pourRow(500_000, recent, { event_kind: "count" })],
    });
    const read = await readPosWorkspace(db.client, actorUserId, scope, null, now);
    expect(ids(read.observations)).toEqual(many(50, 200_000, n => ({ id: id(n) })).map(row => row.id));
    expect(ids(read.events)).toEqual(many(50, 400_000, n => ({ id: id(n) })).map(row => row.id));
    expect(read.period).toEqual({ from: "2026-11-07T12:00:00.000Z", to: now.toISOString(), latest: true, shortened: false });
    // Every read of sales, pours, matches or lots names its dates or the exact records it needs, and its venue.
    const scoped = db.asked.filter(({ table }) => ["pilot_pos_observations", "physical_stock_events", "pilot_pos_links", "pilot_pour_comps", "stock_lots"].includes(table));
    expect(scoped.length).toBeGreaterThan(0);
    for (const { table, filters } of scoped) {
      expect(filters.some(filter => filter === "occurred_at gte" || / in$/.test(filter) && filter !== "event_kind in")).toBe(true);
      expect(filters).toContain(`owner_tenant_id eq ${scope.tenantId}`);
      if (table !== "stock_lots") expect(filters).toContain(`venue_id eq ${scope.venueId}`);
    }
  });

  it("says a glass was given away when an older pour is pulled in by its undo", async () => {
    const comp = (n: number, pour: number) => ({ id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, pour_event_id: id(pour) });
    const db = database({
      physical_stock_events: [pourRow(200, recent), pourRow(201, recent), pourRow(300, old), undoRow(301, recent, 300)],
      pilot_pour_comps: [comp(700, 200), comp(701, 300)],
    });
    const read = await readPosWorkspace(db.client, actorUserId, scope, null, now);
    expect(ids(read.events)).toEqual([id(200), id(201), id(300)]);
    expect(ids(read.events.filter(pour => pour.comped))).toEqual([id(200), id(300)]);
  });

  it("reads an older window only when asked, up to but not including its end", async () => {
    const db = database({ pilot_pos_observations: [saleRow(100, recent), saleRow(101, "2026-06-10T00:00:00Z"), saleRow(102, old), saleRow(103, "2026-01-01T00:00:00Z")] });
    const read = await readPosWorkspace(db.client, actorUserId, scope, "2026-06-10T00:00:00.000Z", now);
    expect(ids(read.observations)).toEqual([id(102)]);
    expect(read.period).toEqual({ from: "2026-04-26T00:00:00.000Z", to: "2026-06-10T00:00:00.000Z", latest: false, shortened: false });
  });

  it("keeps a match whose pour or sale is outside the window", async () => {
    const tables = { pilot_pos_observations: [saleRow(100, recent), saleRow(101, old)], physical_stock_events: [pourRow(200, old), pourRow(201, recent)], pilot_pos_links: [linkRow(300, 100, 200), linkRow(301, 101, 201)] };
    const read = await readPosWorkspace(database(tables).client, actorUserId, scope, null, now);
    expect(ids(read.links)).toEqual([id(300), id(301)]);
    const summary = buildPosExceptions(read);
    if (summary.status !== "available") throw new Error("expected a list");
    expect(summary.rows.map(row => row.classification)).toEqual(["linked_sale", "linked_sale"]);
    await expect(readPosWorkspace(database({ ...tables, physical_stock_events: [pourRow(201, recent)] }).client, actorUserId, scope, null, now)).rejects.toThrow("pos_link_invalid");
    await expect(readPosWorkspace(database({ ...tables, physical_stock_events: [undoRow(200, old, 201), pourRow(201, recent)] }).client, actorUserId, scope, null, now)).rejects.toThrow("pos_link_invalid");
  });

  it("marks an older pour undone, with its match, and an older window's pour undone later", async () => {
    const tables = { pilot_pos_observations: [saleRow(101, old)], physical_stock_events: [pourRow(200, old), undoRow(201, recent, 200), pourRow(202, old, { event_kind: "waste" }), undoRow(203, recent, 202)], pilot_pos_links: [linkRow(300, 101, 200)] };
    const latest = await readPosWorkspace(database(tables).client, actorUserId, scope, null, now);
    expect(latest.events).toEqual([expect.objectContaining({ id: id(200), undone: true })]);
    expect(latest.links).toHaveLength(1);
    const older = await readPosWorkspace(database(tables).client, actorUserId, scope, "2026-06-10T00:00:00Z", now);
    expect(older.events).toEqual([expect.objectContaining({ id: id(200), undone: true })]);
  });

  it("never offers a sale for matching when another version of it is outside the window", async () => {
    const awkward = 'Till "7", (bar) \\ one';
    for (const number of ["Till-7", awkward]) {
      const read = await readPosWorkspace(database({ pilot_pos_observations: [saleRow(100, recent, { source_event_id: number }), saleRow(101, old, { source_event_id: number, source_revision: "2" }), saleRow(102, old, { source_event_id: number, source_system: "synthetic_toast", provenance: "synthetic" })] }).client, actorUserId, scope, null, now);
      expect(ids(read.observations)).toEqual([id(100), id(101)]);
      expect(actionablePosSales(read)).toEqual([]);
    }
  });

  it("refuses another business's or venue's row on every path it could arrive by", async () => {
    for (const foreign of [{ owner_tenant_id: id(99) }, { venue_id: id(99) }]) {
      const paths: [string, Tables][] = [
        ["pilot_pos_observations", { pilot_pos_observations: [saleRow(100, recent, foreign)] }],
        ["physical_stock_events", { physical_stock_events: [pourRow(200, recent, foreign)] }],
        ["pilot_pos_observations", { pilot_pos_observations: [saleRow(100, recent), saleRow(101, old, { source_event_id: "Till-100", source_revision: "2", ...foreign })] }],
        ["pilot_pos_observations", { pilot_pos_observations: [saleRow(101, old, foreign)], physical_stock_events: [pourRow(200, recent)], pilot_pos_links: [linkRow(300, 101, 200)] }],
        ["physical_stock_events", { pilot_pos_observations: [saleRow(100, recent)], physical_stock_events: [pourRow(200, old, foreign)], pilot_pos_links: [linkRow(300, 100, 200)] }],
        ["physical_stock_events", { physical_stock_events: [{ ...pourRow(200, old), ...foreign }, undoRow(201, recent, 200)] }],
        ["pilot_pos_links", { pilot_pos_observations: [saleRow(100, recent)], physical_stock_events: [pourRow(200, recent)], pilot_pos_links: [linkRow(300, 100, 200, foreign)] }],
      ];
      for (const [table, tables] of paths) await expect(readPosWorkspace(database(tables, { unfiltered: [table] }).client, actorUserId, scope, null, now)).rejects.toThrow("pos_scope_mismatch");
    }
  });

  it("does not take a short page for the end, and refuses a read that fails part way", async () => {
    const tables = { pilot_pos_observations: many(25, 100, n => saleRow(n, recent)), physical_stock_events: many(25, 200, n => pourRow(n, recent)), pilot_pos_links: many(25, 300, n => linkRow(n, n - 200, n - 100)) };
    const read = await readPosWorkspace(database(tables, { pageRows: 7 }).client, actorUserId, scope, null, now);
    expect([read.observations.length, read.events.length, read.links.length]).toEqual([25, 25, 25]);
    for (const table of Object.keys(tables)) await expect(readPosWorkspace(database(tables, { pageRows: 7, failure: { table, afterPage: 1 } }).client, actorUserId, scope, null, now)).rejects.toThrow("pos_read_unavailable");
  });

  it("reads a sale and a pour saved behind the cursor as well as those ahead of it", async () => {
    const tables = { pilot_pos_observations: many(9, 100, n => saleRow(n, recent)), physical_stock_events: many(9, 200, n => pourRow(n, recent)) };
    const late = (table: string, call: number) => {
      if (table === "pilot_pos_observations" && call === 2) tables.pilot_pos_observations.push(saleRow(50, recent), saleRow(900, recent));
      if (table === "physical_stock_events" && call === 2) tables.physical_stock_events.push(pourRow(51, recent), pourRow(901, recent));
    };
    const read = await readPosWorkspace(database(tables, { pageRows: 4, beforeAnswer: late }).client, actorUserId, scope, null, now);
    expect([read.observations.length, read.events.length]).toEqual([11, 11]);
    expect([ids(read.observations)[0], ids(read.events)[0]]).toEqual([id(50), id(51)]);
  });

  it("reads again when a pour and its sale are saved after the days were read, and gives up when it never stops", async () => {
    const tables = { pilot_pos_observations: [saleRow(100, recent)], physical_stock_events: [pourRow(200, recent)], pilot_pos_links: [] };
    let done = false;
    const once = (table: string) => {
      if (table !== "pilot_pos_links" || done) return;
      done = true;
      tables.pilot_pos_observations.push(saleRow(101, recent)); tables.physical_stock_events.push(pourRow(201, recent));
    };
    const read = await readPosWorkspace(database(tables, { beforeAnswer: once }).client, actorUserId, scope, null, now);
    expect([ids(read.observations), ids(read.events)]).toEqual([[id(100), id(101)], [id(200), id(201)]]);
    let next = 300;
    const always = (table: string) => { if (table === "pilot_pos_links") tables.physical_stock_events.push(pourRow(next++, recent)); };
    await expect(readPosWorkspace(database(tables, { beforeAnswer: always }).client, actorUserId, scope, null, now)).rejects.toThrow(PosWindowChanged);
  });

  it("still opens the newest dates when pours and sales never stop being saved, on one page or many", async () => {
    for (const pageRows of [1000, 20]) {
      const tables: Tables = { pilot_pos_observations: many(45, 100, n => saleRow(n, recent)), physical_stock_events: many(45, 200, n => pourRow(n, recent)), pilot_pos_links: [] };
      let next = 0;
      // Service goes on: before every answer one more glass is poured and rung up, at the time it happens.
      const service = () => {
        next += 1;
        const at = new Date(now.getTime() + next).toISOString();
        tables.physical_stock_events.push(pourRow(1_000 + next, at)); tables.pilot_pos_observations.push(saleRow(5_000 + next, at));
      };
      const read = await readPosWorkspace(database(tables, { pageRows, beforeAnswer: service }).client, actorUserId, scope, null, now);
      const all = ids(read.observations), poured = ids(read.events);
      expect(all.filter(one => one < id(1_000))).toEqual(many(45, 100, n => ({ id: id(n) })).map(row => row.id));
      expect(poured.filter(one => one < id(1_000))).toEqual(many(45, 200, n => ({ id: id(n) })).map(row => row.id));
      // Nothing dated after the read began: it could show half of what was saved together.
      expect([all.length, poured.length]).toEqual([45, 45]);
    }
  });

  it("still opens the newest dates when this computer's clock is ahead, by reading up to a little earlier", async () => {
    for (const pageRows of [1000, 20]) {
      const tables: Tables = { pilot_pos_observations: [saleRow(100, recent)], physical_stock_events: many(45, 5_000, n => pourRow(n, recent)), pilot_pos_links: [] };
      let next = 0;
      // Behind the cursor, as half of all new ids are.
      const service = () => { next += 1; tables.physical_stock_events.push(pourRow(5_000 - next, new Date(now.getTime() - 3_000 + next).toISOString())); };
      const read = await readPosWorkspace(database(tables, { pageRows, beforeAnswer: service }).client, actorUserId, scope, null, now);
      expect(ids(read.events)).toEqual(many(45, 5_000, n => ({ id: id(n) })).map(row => row.id));
      expect(read.period).toMatchObject({ to: "2026-12-22T11:59:50.000Z", latest: true });
    }
  });

  it("reads again when a pour is given away after its records were looked up", async () => {
    const tables: Tables = { pilot_pos_observations: [saleRow(100, recent)], physical_stock_events: [pourRow(200, recent)], pilot_pos_links: [], pilot_pour_comps: [] };
    const comp = (table: string, call: number) => {
      if (table === "pilot_pos_links" && call === 2) tables.pilot_pour_comps.push({ id: id(700), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, pour_event_id: id(200) });
    };
    const given = await readPosWorkspace(database(tables, { beforeAnswer: comp }).client, actorUserId, scope, null, now);
    expect(given.events[0].comped).toBe(true);
  });

  it("refuses the read when sales are saved faster than they can be read", async () => {
    const sales = many(9, 1_000, n => saleRow(n, recent));
    let next = 999;
    const busy = (table: string) => { if (table === "pilot_pos_observations") sales.push(saleRow(next--, recent)); };
    await expect(readPosWorkspace(database({ pilot_pos_observations: sales }, { pageRows: 4, beforeAnswer: busy }).client, actorUserId, scope, null, now)).rejects.toThrow(PosWindowChanged);
  });

  it("reads fewer days, and says so, when 45 days hold too many records", async () => {
    const read = await readPosWorkspace(database({ pilot_pos_observations: [...many(5_001, 100_000, n => saleRow(n, "2026-11-20T20:00:00Z")), saleRow(100, recent)] }).client, actorUserId, scope, null, now);
    expect(ids(read.observations)).toEqual([id(100)]);
    expect(read.period).toEqual({ from: "2026-12-08T12:00:00.000Z", to: now.toISOString(), latest: true, shortened: true });
  });

  it("shows a sale and its pour on either side of a cut-off together in the next older dates", async () => {
    const pour = "2026-11-07T11:59:00Z", sale = "2026-11-07T12:01:00Z";
    const tables = { pilot_pos_observations: [saleRow(100, sale)], physical_stock_events: [pourRow(200, pour)] };
    const latest = await readPosWorkspace(database(tables).client, actorUserId, scope, null, now);
    expect([ids(latest.observations), ids(latest.events)]).toEqual([[id(100)], []]);
    const until = olderPosUntil(latest.period!); expect(until).toBe("2026-11-08T00:00:00.000Z");
    const older = await readPosWorkspace(database(tables).client, actorUserId, scope, until, now);
    expect(older.period!.to).toBe(until); expect(matchingPosPours(older, id(100)).map(event => event.id)).toEqual([id(200)]);
  });

  it("keeps stepping back when only one day fits", async () => {
    const crowd = [...many(5_001, 100_000, n => saleRow(n, "2026-12-20T20:00:00Z"))];
    const read = await readPosWorkspace(database({ pilot_pos_observations: crowd }).client, actorUserId, scope, null, now);
    expect(read.period).toMatchObject({ from: "2026-12-21T12:00:00.000Z", shortened: true });
    expect(Date.parse(olderPosUntil(read.period!))).toBeLessThan(Date.parse(read.period!.to));
  });

  it("still reaches older dates when the hours repeated from the newer ones are too many", async () => {
    const cutOff = "2026-12-21T12:00:00.000Z", until = olderPosUntil({ from: cutOff });
    const tables = { pilot_pos_observations: [...many(2_500, 100_000, n => saleRow(n, "2026-12-21T13:00:00Z")), ...many(2_501, 200_000, n => saleRow(n, "2026-12-21T11:00:00Z"))] };
    const older = await readPosWorkspace(database(tables).client, actorUserId, scope, until, now);
    expect(older.observations).toHaveLength(2_501);
    expect(older.period).toEqual({ from: "2026-12-20T12:00:00.000Z", to: cutOff, latest: false, shortened: true, noOverlap: true });
    expect(Date.parse(olderPosUntil(older.period!))).toBeLessThan(Date.parse(until));
    tables.pilot_pos_observations.push(...many(2_500, 300_000, n => saleRow(n, "2026-12-21T11:00:00Z")));
    await expect(readPosWorkspace(database(tables).client, actorUserId, scope, until, now)).rejects.toThrow("pos_read_too_large");
  });

  it("reads fewer days when the records that belong with the dates' own are too many", async () => {
    const versions = many(3_500, 100_000, n => saleRow(n, "2026-11-20T20:00:00Z"));
    const earlier = [1, 2].flatMap(v => many(3_500, 100_000 + v * 10_000, n => saleRow(n, old, { source_event_id: `Till-${n - v * 10_000}`, source_revision: `old-${v}` })));
    const read = await readPosWorkspace(database({ pilot_pos_observations: [...versions, ...earlier, saleRow(100, recent)] }).client, actorUserId, scope, null, now);
    expect(ids(read.observations)).toEqual([id(100)]); expect(read.period!.shortened).toBe(true);
  });

  it("says a day with too many sales can't be read, not that the read failed", async () => {
    await expect(readPosWorkspace(database({ pilot_pos_observations: many(5_001, 100_000, n => saleRow(n, "2026-12-22T09:00:00Z")) }).client, actorUserId, scope, null, now)).rejects.toThrow("pos_read_too_large");
  });

  it("refuses the read when sales access is taken away before it ends", async () => {
    await expect(readPosWorkspace(database({ scope_grants: [] }).client, actorUserId, scope, null, now)).rejects.toThrow("pos_read_denied");
  });
});
