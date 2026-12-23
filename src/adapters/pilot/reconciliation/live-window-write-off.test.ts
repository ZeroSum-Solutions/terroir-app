import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow } from "./index";
import { NOW, SCOPE, id, stubDb, threeBottleShortageTables } from "./live-window.fixtures.test-helper";

const row = (n: number, change: Record<string, unknown>) => ({
  id: id(n), operation_id: id(n + 100), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId,
  bottle_id: id(110), lot_id: id(102), reverses_event_id: null, ...change,
});
const sealed = { status: "sealed", remainingMl: 750 }, gone = { status: "closed", remainingMl: 0 };

describe("a live window with an undone write-off", () => {
  it("reads the write-off its undo points at and leaves every number unchanged", async () => {
    const plain = await readLiveReconciliationWindow(stubDb(threeBottleShortageTables()).client, SCOPE, {}, NOW);
    const tables = threeBottleShortageTables();
    (tables.physical_stock_events.data as unknown[]).push(
      row(330, { event_kind: "write_off", before_state: sealed, after_state: gone, occurred_at: "2026-12-20T20:00:00.000000Z" }),
      row(331, { event_kind: "undo", before_state: gone, after_state: sealed, occurred_at: "2026-12-20T20:05:00.000000Z", reverses_event_id: id(330) }),
    );
    const { client, queries } = stubDb(tables);
    const view = await readLiveReconciliationWindow(client, SCOPE, {}, NOW);

    expect(queries.some((q) => q.table === "physical_stock_events" && q.ins.some(([, ids]) => ids.includes(id(330))))).toBe(true);
    expect(view.status).toBe("available");
    expect(view.packages).toEqual(plain.packages);
    expect(view.exceptions).toEqual(plain.exceptions);
  });
});
