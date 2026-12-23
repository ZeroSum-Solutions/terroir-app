import { describe, expect, it, vi } from "vitest";
import { batchReceipt, moveRequest, setupRequest } from "@/domains/custody/batch-move.test-helper";
import { id } from "@/domains/custody/venue-place.fixtures.test-helper";
import { commitBatch } from "./batch-move";
import type { ReceivingDb } from "./receiving-catalog";

const client = (data: unknown, code?: string) => { const rpc = vi.fn(async () => ({ data, error: code ? { code } : null })); return { rpc, db: { rpc } as unknown as ReceivingDb }; };

describe("batch commands on the database", () => {
  it.each([["pilot_materialize_bottles_batch", setupRequest], ["pilot_commit_batch_move", moveRequest]] as const)("calls %s with the exact command", async (name, request) => {
    const { rpc, db } = client(batchReceipt(request));
    expect(await commitBatch(db, request)).toEqual(batchReceipt(request));
    expect(rpc).toHaveBeenCalledExactlyOnceWith(name, { p_tenant_id: request.scope.tenantId, p_venue_id: request.scope.venueId, p_operation_key: request.operationKey, p_command: request.command });
  });
  it.each([["42501", "batch_denied"], ["PT409", "batch_review_required"], ["22023", "batch_rejected"], ["23505", "batch_rejected"], ["23514", "batch_rejected"],
    ["40001", "batch_uncertain"], ["57014", "batch_uncertain"]])("reads code %s as %s", async (code, message) => {
    await expect(commitBatch(client(null, code).db, moveRequest)).rejects.toThrow(message);
  });
  it("calls an answer that does not match unknown, because the move may be recorded", async () => {
    await expect(commitBatch(client({ ...batchReceipt(moveRequest), operationKey: id(99) }).db, moveRequest)).rejects.toThrow("batch_uncertain");
    await expect(commitBatch(client(null).db, moveRequest)).rejects.toThrow("batch_uncertain");
  });
});
