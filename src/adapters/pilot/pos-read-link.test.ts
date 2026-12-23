import { describe, expect, it } from "vitest";
import { id, link, observe, scope } from "@/domains/pilot/pos/fixtures.test-helper";
import { assertOneSaleVersion } from "./pos-read-link";
import { fakeDatabase, linkRow, saleRow } from "./pos-read.fake.test-helper";

const at = "2026-10-10T12:00:00Z";
const sale = saleRow(71, at, { source_event_id: "42" });
const check = (tables: Parameters<typeof fakeDatabase>[0], options?: Parameters<typeof fakeDatabase>[1]) => assertOneSaleVersion(fakeDatabase(tables, options).client, link);

describe("a sale that got another version before its match arrived", () => {
  it("is refused, whichever version was chosen, and across both versions of the test file format", async () => {
    await expect(check({ pilot_pos_observations: [sale, saleRow(80, at, { source_event_id: "42", source_revision: "2", financial_status: "void" })] })).rejects.toThrow("pos_rejected");
    await expect(check({ pilot_pos_observations: [{ ...sale, source_system: "synthetic_csv_v1" }, saleRow(80, at, { source_event_id: "42", source_revision: "2", source_system: "synthetic_csv_v2" })] })).rejects.toThrow("pos_rejected");
  });

  it("is let through when the other record is another number, source or venue", async () => {
    for (const other of [{ source_event_id: "43" }, { source_event_id: "42", source_system: "synthetic_toast" }, { source_event_id: "42", venue_id: id(99) }])
      await expect(check({ pilot_pos_observations: [sale, saleRow(80, at, { source_revision: "2", ...other })] })).resolves.toBeUndefined();
  });

  it("still gets the receipt of a match that was already saved", async () => {
    const pilot_pos_observations = [sale, saleRow(80, at, { source_event_id: "42", source_revision: "2" })];
    await expect(check({ pilot_pos_observations, pilot_pos_links: [linkRow(74, 71, 72)] })).resolves.toBeUndefined();
    await expect(check({ pilot_pos_observations, pilot_pos_links: [linkRow(74, 71, 75)] })).rejects.toThrow("pos_rejected");
  });

  it("says it doesn't know when a read fails, and reads nothing for a sale entered by hand", async () => {
    for (const table of ["pilot_pos_links", "pilot_pos_observations"]) await expect(check({ pilot_pos_observations: [sale] }, { failure: { table, afterPage: 0 } })).rejects.toThrow("pos_uncertain");
    const db = fakeDatabase({}); await assertOneSaleVersion(db.client, observe); expect(db.asked).toEqual([]);
    const linked = fakeDatabase({ pilot_pos_observations: [sale] }); await assertOneSaleVersion(linked.client, link);
    for (const { filters } of linked.asked) expect(filters).toEqual(expect.arrayContaining([`owner_tenant_id eq ${scope.tenantId}`, `venue_id eq ${scope.venueId}`]));
  });
});
