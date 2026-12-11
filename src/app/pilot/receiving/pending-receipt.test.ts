import { beforeEach, describe, expect, it } from "vitest";
import { completePendingReceipt, preparePendingReceipt, readPendingReceipt } from "./pending-receipt";
import type { LookupCandidateView, PilotScopeView, ReceiptSubmission } from "./receiving-api";
const scope: PilotScopeView = { actorUserId: "10000000-0000-4000-8000-000000000001", businessId: "biz", venueId: "venue", businessName: "Business", venueName: "Venue", role: "staff" };
const candidate: LookupCandidateView = { approvalId: "30000000-0000-0000-0000-000000000001", packageId: "40000000-0000-0000-0000-000000000001", producerName: "Synthetic", wineName: "Wine", vintageKind: "unknown", vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "synthetic wine" };
const submission: ReceiptSubmission = { operationKey: "60000000-0000-0000-0000-000000000001", approvalId: candidate.approvalId, packageId: candidate.packageId, packageCount: 6, packageVolumeMl: 750, sourceRef: "INV-42", expectedActorUserId: scope.actorUserId };
beforeEach(() => { sessionStorage.clear(); localStorage.clear(); });

describe("actor-scoped pending receipt storage", () => {
  it("preserves exact details, rejects replacement bodies and clears only the expected record", () => {
    const pending = preparePendingReceipt(scope, candidate, submission);
    expect(pending).not.toBeNull();
    expect(readPendingReceipt(scope)).toEqual({ kind: "pending", operation: pending });
    expect(preparePendingReceipt(scope, candidate, { ...submission, packageCount: 7 })).toBeNull();
    expect(readPendingReceipt(scope)).toEqual({ kind: "pending", operation: pending });
    expect(preparePendingReceipt(scope, candidate, submission)).toEqual(pending);
    expect(completePendingReceipt(scope, { ...pending!, submission: { ...pending!.submission, sourceRef: "different" } })).toBe(false);
    expect(completePendingReceipt(scope, pending!)).toBe(true);
    expect(readPendingReceipt(scope)).toEqual({ kind: "none" });
  });
  it("partitions actor, business and venue and never lets another context clear a receipt", () => {
    const pending = preparePendingReceipt(scope, candidate, submission)!;
    for (const other of [{ ...scope, actorUserId: "10000000-0000-4000-8000-000000000002" }, { ...scope, businessId: "elsewhere" }, { ...scope, venueId: "elsewhere" }]) {
      expect(readPendingReceipt(other)).toEqual({ kind: "none" });
      expect(completePendingReceipt(other, pending)).toBe(false);
    }
    expect(readPendingReceipt(scope)).toEqual({ kind: "pending", operation: pending });
  });
  it("does not expire uncertain operations or trust malformed retained data", () => {
    const pending = preparePendingReceipt(scope, candidate, submission)!;
    const key = localStorage.key(0)!;
    for (const bad of ["{", JSON.stringify({ ...pending, version: 2 }), JSON.stringify({ ...pending, submission: { ...pending.submission, expectedActorUserId: "10000000-0000-4000-8000-000000000002" } }), JSON.stringify({ ...pending, candidate: { ...candidate, volumeMl: 1500 } })]) {
      localStorage.setItem(key, bad);
      expect(readPendingReceipt(scope)).toEqual({ kind: "blocked" });
      expect(preparePendingReceipt(scope, candidate, submission)).toBeNull();
      expect(localStorage.getItem(key)).toBe(bad);
    }
  });
  it("fails closed when storage lies about writes or removals", () => {
    const target = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    expect(preparePendingReceipt(scope, candidate, submission, target)).toBeNull();
    const pending = preparePendingReceipt(scope, candidate, submission)!;
    const stubborn = { getItem: () => JSON.stringify(pending), setItem: () => undefined, removeItem: () => undefined };
    expect(completePendingReceipt(scope, pending, stubborn)).toBe(false);
  });
});
