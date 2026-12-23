import { describe, expect, it } from "vitest";
import { parseReceiptCost, formatReceiptCost } from "@/domains/pilot/receiving/cost";
import { costFreeDraft, upgradeCostDraft } from "@/domains/pilot/receiving/cost-contract";
import { readReceivingDraft, saveReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import { preparePendingReceipt } from "@/app/pilot/receiving/pending-receipt";
const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
describe("C8 source outcome binding (SQL/Auth/browser remain required)", () => {
  it("retains unresolved legacy work while private costs cannot enter the browser pending serializer", () => {
    localStorage.clear(); sessionStorage.clear();
    const scope = { actorUserId: uuid(1), businessId: uuid(2), venueId: uuid(3) };
    const candidate = { approvalId: uuid(4), packageId: uuid(5), producerName: "Producer", wineName: "Wine", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "wine" };
    const old = { version: 1 as const, scope, query: "wine", packageCount: "1", sourceRef: "reference", attempt: { operationKey: uuid(6), candidate } };
    expect(saveReceivingDraft(old)).toBe(true); expect(readReceivingDraft(scope)).toEqual(old);
    const privateDraft = { ...upgradeCostDraft(old, "USD"), costAmount: "1.234", costCurrency: "KWD" as const, costConfirmed: true };
    expect(costFreeDraft(privateDraft)).toEqual(old);
    const cost = parseReceiptCost(privateDraft.costAmount, privateDraft.costCurrency)!;
    expect(formatReceiptCost(cost)).toBe("KWD 1.234 per package");
    expect(preparePendingReceipt({ ...scope, businessName: "Business", venueName: "Venue", role: "owner" }, candidate, { operationKey: uuid(6), approvalId: uuid(4), packageId: uuid(5), packageCount: 1, packageVolumeMl: 750, sourceRef: "reference", expectedActorUserId: uuid(1), cost, costRecord: { id: uuid(7), revision: 2 } })).toBeNull();
    expect(Array.from({ length: localStorage.length }, (_, n) => localStorage.getItem(localStorage.key(n)!)).join()).not.toMatch(/KWD|costMinor|1\.234/);
  });
});
