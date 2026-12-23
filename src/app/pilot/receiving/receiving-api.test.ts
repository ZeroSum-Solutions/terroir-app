import { afterEach, describe, expect, it, vi } from "vitest";
import { submitReceipt, loadReceivingContext, type ReceiptSubmission } from "./receiving-api";
const scope = { actorUserId: "10000000-0000-4000-8000-000000000001", businessId: "a0000000-0000-4000-8000-000000000001", venueId: "b0000000-0000-4000-8000-000000000001", businessName: "Business", venueName: "Venue", role: "staff" };
const submission: ReceiptSubmission = { operationKey: "60000000-0000-0000-0000-000000000001", approvalId: "30000000-0000-0000-0000-000000000001", packageId: "40000000-0000-0000-0000-000000000001", packageCount: 6, packageVolumeMl: 750, sourceRef: "INV-42", expectedActorUserId: scope.actorUserId };
const acknowledgement = { canonicalSubmission: JSON.stringify(submission), status: "committed", scope, receipt: { operationKey: submission.operationKey, receiptId: "b1000000-0000-0000-0000-000000000001", committedAt: "2026-10-04T00:00:00Z" }, balance: { lotId: "e1000000-0000-0000-0000-000000000001", packageCount: 6, packageVolumeMl: 750, receivedAt: "2026-10-04T00:00:00Z" } };
const respond = (body: unknown) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })));
afterEach(() => vi.unstubAllGlobals());
describe("receiving acknowledgements", () => {
  it("rejects successful-looking mismatched or malformed acknowledgements", async () => {
    for (const body of [
      { ...acknowledgement, status: "unknown" },
      { ...acknowledgement, canonicalSubmission: "{}" },
      { ...acknowledgement, scope: { ...scope, actorUserId: "10000000-0000-4000-8000-000000000002" } },
      { ...acknowledgement, scope: { ...scope, businessId: "other" } },
      { ...acknowledgement, scope: { ...scope, venueId: "other" } },
      { ...acknowledgement, receipt: { ...acknowledgement.receipt, operationKey: "60000000-0000-0000-0000-000000000002" } },
      { ...acknowledgement, receipt: { ...acknowledgement.receipt, receiptId: null } },
      { ...acknowledgement, receipt: { ...acknowledgement.receipt, committedAt: "yesterday" } },
      { ...acknowledgement, balance: { ...acknowledgement.balance, packageCount: -1 } },
      { ...acknowledgement, balance: { ...acknowledgement.balance, packageVolumeMl: 1500 } },
    ]) { respond(body); expect((await submitReceipt(scope, submission)).kind).toBe("error"); }
  });
  it("accepts nullable and changed current balances without confusing them with the original command", async () => {
    for (const balance of [null, { ...acknowledgement.balance, packageCount: 2 }]) {
      respond({ ...acknowledgement, balance });
      expect((await submitReceipt(scope, submission)).kind).toBe("recorded");
    }
  });
  it("refuses a ready context without authenticated actor metadata", async () => {
    const { actorUserId: _actor, ...missing } = scope;
    respond({ scope: missing });
    expect((await loadReceivingContext()).kind).toBe("unavailable");
  });
  it("refuses a ready context for a different requested business", async () => {
    respond({ scope: { ...scope, businessId: "other" } });
    expect((await loadReceivingContext({ businessId: scope.businessId, venueId: scope.venueId })).kind)
      .toBe("unavailable");
  });
  it("refuses a ready context for a different requested venue", async () => {
    respond({ scope: { ...scope, venueId: "other" } });
    expect((await loadReceivingContext({ businessId: scope.businessId, venueId: scope.venueId })).kind)
      .toBe("unavailable");
  });
  it("tells a refused currency apart from other refused details", async () => {
    for (const [body, refused] of [[{ code: "stock_currency_mismatch", message: "Not saved." }, "currency"], [{ message: "Not saved." }, "invalid"]] as const) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body, { status: 400 })));
      expect(await submitReceipt(scope, submission)).toEqual({ kind: "error", message: "Not saved.", refused });
    }
  });
  it("asks the catalog route for scope only so a large catalog is not downloaded", async () => {
    respond({ scope });
    await loadReceivingContext();
    expect(vi.mocked(fetch).mock.calls[0][0]).toContain("limit=1");
    respond({ scope });
    await loadReceivingContext({ businessId: scope.businessId, venueId: scope.venueId });
    expect(vi.mocked(fetch).mock.calls[0][0]).toMatch(/\?businessId=.*&venueId=.*&limit=1$/);
  });
});
