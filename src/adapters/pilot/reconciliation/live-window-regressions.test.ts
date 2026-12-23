import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow } from "./index";
import {
  CLOSE_AT,
  id,
  lotRow,
  NOW,
  OPEN_AT,
  SCOPE,
  stubDb,
  threeBottleShortageTables,
} from "./live-window.fixtures.test-helper";

describe("readLiveReconciliationWindow Astra regressions", () => {
  it("marks package unavailable (NOT a shortage) when opening counted 2 bottles and closing counted only 1 with zero movement", async () => {
    const openOp = id(20); const closeOp = id(21);
    const pkg = id(100); const lot = id(102);
    const bottle1 = id(103); const bottle2 = id(104);
    const tables = threeBottleShortageTables();
    tables.pilot_pos_observations.data = [];
    tables.pilot_pos_links.data = [];
    tables.physical_stock_events.data = [
      { id: id(310), operation_id: openOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: bottle1, lot_id: lot, event_kind: "count", before_state: { remainingMl: 500 }, after_state: { remainingMl: 500 }, occurred_at: OPEN_AT, reverses_event_id: null },
      { id: id(311), operation_id: openOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: bottle2, lot_id: lot, event_kind: "count", before_state: { remainingMl: 500 }, after_state: { remainingMl: 500 }, occurred_at: OPEN_AT, reverses_event_id: null },
      { id: id(312), operation_id: closeOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: bottle1, lot_id: lot, event_kind: "count", before_state: { remainingMl: 500 }, after_state: { remainingMl: 500 }, occurred_at: CLOSE_AT, reverses_event_id: null },
    ];

    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW);
    expect(view.status).toBe("unavailable");
    expect(view.unavailableReason).toMatch(/different bottles\/lots/i);
    expect(view.packages).toHaveLength(1);
    expect(view.packages[0]).toMatchObject({
      packageId: pkg,
      status: "unavailable",
      expected: null,
      counted: 500,
      variance: null,
      attributed: null,
      unexplained: null,
      reason: "incomplete_history",
      message: expect.stringMatching(/different bottles\/lots/i),
    });
  });

  it("marks package unavailable when opening and closing counted different sealed lots/locations, while allowing legitimate in-window opens", async () => {
    const openOp = id(20); const closeOp = id(21);
    const pkg = id(100); const lot1 = id(102); const lot2 = id(105);
    const locA = id(601); const locB = id(602);
    const mismatchTables = threeBottleShortageTables();
    (mismatchTables.stock_lots.data as unknown[]).push(lotRow(lot2, pkg, id(101), "Reserve Pinot", id(550)));
    mismatchTables.pilot_pos_observations.data = [];
    mismatchTables.pilot_pos_links.data = [];
    mismatchTables.physical_stock_events.data = [
      { id: id(310), operation_id: openOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lot1, custody_location_id: locA, event_kind: "sealed_count", before_state: { packageCount: 4 }, after_state: { packageCount: 4 }, occurred_at: OPEN_AT, reverses_event_id: null },
      { id: id(311), operation_id: openOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lot2, custody_location_id: locB, event_kind: "sealed_count", before_state: { packageCount: 4 }, after_state: { packageCount: 4 }, occurred_at: OPEN_AT, reverses_event_id: null },
      { id: id(312), operation_id: closeOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lot1, custody_location_id: locA, event_kind: "sealed_count", before_state: { packageCount: 4 }, after_state: { packageCount: 4 }, occurred_at: CLOSE_AT, reverses_event_id: null },
    ];
    const mismatched = await readLiveReconciliationWindow(stubDb(mismatchTables).client, SCOPE, {}, NOW);
    expect(mismatched.status).toBe("unavailable");
    expect(mismatched.packages[0]).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/different bottles\/lots/i) });

    // Opening a bottle during the shift from a lot covered at opening stays comparable and available.
    const openedBottle = id(109);
    const legitTables = threeBottleShortageTables();
    legitTables.pilot_pos_observations.data = [];
    legitTables.pilot_pos_links.data = [];
    legitTables.physical_stock_events.data = [
      { id: id(320), operation_id: openOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lot1, custody_location_id: locA, event_kind: "sealed_count", before_state: { packageCount: 5 }, after_state: { packageCount: 5 }, occurred_at: OPEN_AT, reverses_event_id: null },
      { id: id(321), operation_id: id(24), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: openedBottle, lot_id: lot1, custody_location_id: locA, event_kind: "open", before_state: { remainingMl: 750 }, after_state: { remainingMl: 750 }, occurred_at: "2026-12-20T18:00:00.000000Z", reverses_event_id: null },
      { id: id(322), operation_id: closeOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lot1, custody_location_id: locA, event_kind: "sealed_count", before_state: { packageCount: 4 }, after_state: { packageCount: 4 }, occurred_at: CLOSE_AT, reverses_event_id: null },
      { id: id(323), operation_id: closeOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: openedBottle, lot_id: lot1, custody_location_id: locA, event_kind: "count", before_state: { remainingMl: 750 }, after_state: { remainingMl: 750 }, occurred_at: CLOSE_AT, reverses_event_id: null },
    ];
    const legit = await readLiveReconciliationWindow(stubDb(legitTables).client, SCOPE, {}, NOW);
    expect(legit.status).toBe("available");
    expect(legit.packages[0]).toMatchObject({ status: "available", variance: 0 });
  });

  it("detects conflicting multi-package POS revisions even when a single packageId filter is requested", async () => {
    const pkgA = id(100); const pkgB = id(150); const lotB = id(152);
    const rev1 = id(251); const rev2 = id(252);
    const tables = threeBottleShortageTables();
    (tables.stock_lots.data as unknown[]).push(lotRow(lotB, pkgB, id(151), "Second Cuvee", id(550)));
    (tables.physical_stock_events.data as unknown[]).push(
      { id: id(390), operation_id: id(20), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lotB, event_kind: "sealed_count", before_state: { packageCount: 5 }, after_state: { packageCount: 5 }, occurred_at: OPEN_AT, reverses_event_id: null },
      { id: id(391), operation_id: id(21), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lotB, event_kind: "sealed_count", before_state: { packageCount: 5 }, after_state: { packageCount: 5 }, occurred_at: CLOSE_AT, reverses_event_id: null },
    );
    tables.pilot_pos_observations.data = [
      { id: rev1, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, package_id: pkgA, source_system: "synthetic_csv_v2", source_event_id: "sale-conflict", source_revision: "r1", quantity_ml: 750, financial_status: "sale", occurred_at: "2026-12-20T18:11:00.000000Z", recorded_at: "2026-12-20T18:11:05.000000Z", source_ref: "Check #201", provenance: "synthetic" },
      { id: rev2, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, package_id: pkgB, source_system: "synthetic_csv_v2", source_event_id: "sale-conflict", source_revision: "r2", quantity_ml: 750, financial_status: "sale", occurred_at: "2026-12-20T18:11:00.000000Z", recorded_at: "2026-12-20T18:12:05.000000Z", source_ref: "Check #201", provenance: "synthetic" },
    ];
    tables.pilot_pos_links.data = [];

    const venueWide = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW);
    const singlePkg = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, { packageId: pkgA }, NOW);

    expect(venueWide.status).toBe("unavailable");
    expect(singlePkg.status).toBe("unavailable");
    expect(singlePkg.packages).toHaveLength(1);
    expect(singlePkg.packages[0]).toMatchObject({
      packageId: pkgA,
      status: "unavailable",
      reason: "ambiguous_revision",
      expected: null,
      variance: null,
      evidenceIds: [rev1, rev2],
    });
    expect(singlePkg.exceptions).toEqual([
      { reason: "ambiguous_revision", evidenceIds: [rev1, rev2], packageIds: [pkgA, pkgB] },
    ]);

    // Even when pkgB was never counted in the shift, the conflicting revision still blocks pkgA.
    const uncountedOther = threeBottleShortageTables();
    uncountedOther.pilot_pos_observations.data = tables.pilot_pos_observations.data;
    uncountedOther.pilot_pos_links.data = [];
    const singleUncounted = await readLiveReconciliationWindow(stubDb(uncountedOther).client, SCOPE, { packageId: pkgA }, NOW);
    expect(singleUncounted.status).toBe("unavailable");
    expect(singleUncounted.packages[0]).toMatchObject({
      packageId: pkgA,
      status: "unavailable",
      reason: "ambiguous_revision",
      evidenceIds: [rev1, rev2],
    });
  });

  it("answers for one package without the figures of any other", async () => {
    const tables = threeBottleShortageTables();
    const pkg = id(100), other = id(150), otherLot = id(152);
    (tables.stock_lots.data as unknown[]).push(lotRow(otherLot, other, id(151), "Second Cuvee", id(550)));
    const counted = (n: number, operation: number, packages: number, when: string) => ({
      id: id(n), operation_id: id(operation), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: otherLot,
      event_kind: "sealed_count", before_state: { packageCount: 10 }, after_state: { packageCount: packages }, occurred_at: when, reverses_event_id: null,
    });
    (tables.physical_stock_events.data as unknown[]).push(counted(390, 20, 10, OPEN_AT), counted(391, 21, 8, CLOSE_AT));
    const all = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW);
    expect(all.result?.rows.map((row) => row.packageId).sort()).toEqual([pkg, other]);
    const one = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, { packageId: pkg }, NOW);
    expect(one.packages.map((row) => row.packageId)).toEqual([pkg]);
    expect(one.packages[0].variance).toBe(-2250);
    expect(one.result).toBeNull();
    expect(JSON.stringify(one)).not.toContain(other);
  });

  it("bounds physical_stock_events queries to [openingAt, cutoff] so old lifetime events do not break recent shifts", async () => {
    const tables = threeBottleShortageTables();
    const oldEvents = Array.from({ length: 10_500 }, (_, i) => ({
      id: id(10_000 + i),
      operation_id: id(900),
      owner_tenant_id: SCOPE.tenantId,
      venue_id: SCOPE.venueId,
      bottle_id: id(103),
      lot_id: id(102),
      event_kind: "pour",
      before_state: { remainingMl: 750 },
      after_state: { remainingMl: 600 },
      occurred_at: "2026-10-01T18:00:00.000000Z",
      reverses_event_id: null,
    }));
    const futureEvent = {
      id: id(99_999),
      operation_id: id(901),
      owner_tenant_id: SCOPE.tenantId,
      venue_id: SCOPE.venueId,
      bottle_id: id(103),
      lot_id: id(102),
      event_kind: "pour",
      before_state: { remainingMl: 750 },
      after_state: { remainingMl: 600 },
      occurred_at: "2026-12-21T01:00:00.000000Z",
      reverses_event_id: null,
    };
    tables.physical_stock_events.data = [
      ...oldEvents,
      ...(tables.physical_stock_events.data as Record<string, unknown>[]),
      futureEvent,
    ];

    const { client, queries } = stubDb(tables);
    const view = await readLiveReconciliationWindow(client, SCOPE, {}, NOW);

    expect(view.status).toBe("available");
    expect(view.packages[0]).toMatchObject({ status: "available", variance: -2250 });
    expect(view.unmappedPos).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/unmapped/i) });

    // The undos of matched pours are looked up by the pours' own ids, so their number is bounded too.
    const byId = (q: (typeof queries)[number]) => q.ins.some(([column]) => column === "reverses_event_id" || column === "id");
    const allEventQueries = queries.filter((q) => q.table === "physical_stock_events");
    for (const q of allEventQueries.filter(byId)) expect(q.ins.flatMap(([, ids]) => ids as string[])).not.toContain(id(10_000));
    const eventQueries = allEventQueries.filter((q) => !byId(q));
    expect(eventQueries.length).toBeGreaterThan(0);
    // Further reads take back changes made since the closing count, to know what was in stock then.
    // They start at the closing count and leave out ordinary pours: only a pour of a sealed bottle
    // (sold whole) and an undo that returns an ended bottle change what is held.
    const later = eventQueries.filter((q) => q.ltes.length === 0);
    for (const q of later) expect(q.gtes).toContainEqual(["occurred_at", CLOSE_AT]);
    const own = (eqs: [string, unknown][]) => eqs.filter(([column]) => !["owner_tenant_id", "venue_id"].includes(column));
    // A read asks for pages until one comes back empty, so the same question can appear twice.
    const asked = new Map(later.map((q) => [JSON.stringify([q.eqs, q.ins]), { eqs: own(q.eqs), ins: q.ins }]));
    expect([...asked.values()]).toEqual([
      { eqs: [], ins: [["event_kind", ["open", "close", "write_off", "move", "sealed_count"]]] },
      { eqs: [["event_kind", "pour"], ["before_state->>status", "sealed"]], ins: [] },
      { eqs: [["event_kind", "undo"], ["before_state->>status", "closed"]], ins: [] },
    ]);
    for (const q of eventQueries.filter((query) => query.ltes.length > 0)) {
      expect(q.gtes).toContainEqual(["occurred_at", OPEN_AT]);
      expect(q.ltes).toContainEqual(["occurred_at", CLOSE_AT]);
    }
  });
});
