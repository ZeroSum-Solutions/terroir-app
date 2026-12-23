import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow, ReconciliationReadError } from "./index";
import {
  CLOSE_AT,
  id,
  lotRow,
  NOW,
  OPEN_AT,
  SCOPE,
  stubDb,
  threeBottleShortageTables,
  UNDONE_LIST_RPC,
} from "./live-window.fixtures.test-helper";

describe("readLiveReconciliationWindow", () => {
  it("computes the -2,250 ml (3-bottle) shortage live with linked sale+pour counted once and void/unlinked attributed", async () => {
    const { client, rpc } = stubDb(threeBottleShortageTables());
    const view = await readLiveReconciliationWindow(client, SCOPE, {}, NOW);

    // The only RPC is the read that lists undone counts, asked first and last, in the caller's own scope. No write RPC is called.
    expect(rpc.mock.calls).toEqual(Array(2).fill([UNDONE_LIST_RPC, { p_tenant_id: SCOPE.tenantId, p_venue_id: SCOPE.venueId, p_kinds: ["count.commit"] }]));
    expect(view.status).toBe("available");
    expect(view.isSyntheticDemo).toBe(false);
    expect(view.posIncluded).toBe(true);
    expect(view.unmappedPos).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/unmapped/i) });
    expect(view.unmappedCount).toBeNull();
    expect(view.openingAt).toBe(OPEN_AT);
    expect(view.cutoff).toBe(CLOSE_AT);
    expect(view.packages).toHaveLength(1);

    const [pkg] = view.packages;
    expect(pkg.status).toBe("available");
    if (pkg.status !== "available") return;
    expect(pkg.openingMl).toBe(7500);
    expect(pkg.expected).toBe(6750);
    expect(pkg.counted).toBe(4500);
    expect(pkg.variance).toBe(-2250);
    expect(pkg.attributed).toBe(-1500);
    expect(pkg.unexplained).toBe(-750);
    expect(pkg.linkedCount).toBe(1);
    expect(pkg.candidates.map((c) => [c.kind, c.attributedMl])).toEqual([
      ["unmatched_pour", -750],
      ["void_or_refund", -750],
    ]);
    const cited = new Set(pkg.citations.map((c) => c.id));
    expect(cited.has(id(201))).toBe(true);
    expect(cited.has(id(202))).toBe(true);
    expect(cited.has(id(301))).toBe(true);
    expect(cited.has(id(302))).toBe(true);
    expect(cited.has(id(401))).toBe(true);
    expect(cited.has(id(311))).toBe(true);
  });

  it("marks reconciliation unavailable when the prior opening count session is missing", async () => {
    const tables = threeBottleShortageTables();
    tables.pilot_count_sessions.data = (tables.pilot_count_sessions.data as unknown[]).slice(1);
    tables.pilot_count_reconciliations.data = (tables.pilot_count_reconciliations.data as unknown[]).slice(1);
    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW);

    expect(view.status).toBe("unavailable");
    expect(view.unavailableReason).toMatch(/opening count/i);
    expect(view.packages).toHaveLength(1);
    expect(view.packages[0]).toMatchObject({ status: "unavailable", expected: null, counted: 4500, reason: "incomplete_history" });
  });

  it("returns partial when one counted package has an opening count and another does not", async () => {
    const tables = threeBottleShortageTables();
    const pkg2 = id(150); const lot2 = id(152);
    (tables.stock_lots.data as unknown[]).push(lotRow(lot2, pkg2, id(151), "Extra Cuvee", id(550)));
    (tables.physical_stock_events.data as unknown[]).push({
      id: id(399), operation_id: id(21), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId,
      bottle_id: null, lot_id: lot2, event_kind: "sealed_count",
      before_state: { packageCount: 2 }, after_state: { packageCount: 2 }, occurred_at: CLOSE_AT, reverses_event_id: null,
    });
    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW);
    expect(view.status).toBe("partial");
    expect(view.packages.map((p) => p.status)).toEqual(["available", "unavailable"]);
  });

  it("returns available with 0 packages for an empty venue", async () => {
    const view = await readLiveReconciliationWindow(stubDb({}).client, SCOPE, {}, NOW);
    expect(view.status).toBe("available");
    expect(view.windowSource).toBe("empty");
    expect(view.packages).toEqual([]);
  });

  it("omits POS queries and returns unavailable when includePos is false", async () => {
    const { client, queried } = stubDb(threeBottleShortageTables());
    const view = await readLiveReconciliationWindow(client, SCOPE, { includePos: false }, NOW);
    expect(queried).not.toContain("pilot_pos_observations");
    expect(queried).not.toContain("pilot_pos_links");
    expect(view.status).toBe("unavailable");
    expect(view.posIncluded).toBe(false);
    expect(view.unmappedPos).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/not assigned/i) });
    expect(view.unmappedCount).toBeNull();
    expect(view.unavailableReason).toMatch(/POS reconciliation access/i);
    expect(view.packages[0]).toMatchObject({ status: "unavailable", counted: 4500 });
  });

  it("throws typed ReconciliationReadError on cross-tenant leak or DB fault", async () => {
    const crossTenant = threeBottleShortageTables();
    crossTenant.pilot_pos_observations.data = [{
      ...(crossTenant.pilot_pos_observations.data as Record<string, unknown>[])[0],
      owner_tenant_id: id(999),
    }];
    await expect(readLiveReconciliationWindow(stubDb(crossTenant).client, SCOPE, {}, NOW))
      .rejects.toMatchObject({ name: "ReconciliationReadError", code: "reconciliation_scope_mismatch" });

    const broken = threeBottleShortageTables();
    broken.physical_stock_events = { data: null, error: { message: "connection reset" } };
    const caught = await readLiveReconciliationWindow(stubDb(broken).client, SCOPE, {}, NOW).catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(ReconciliationReadError);
    expect(caught).toMatchObject({ code: "reconciliation_read_unavailable" });
  });
});
