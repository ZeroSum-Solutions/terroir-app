import { describe, expect, it } from "vitest";
import { costDraftSchema, costFreeDraft, privateCostRecordSchema, upgradeCostDraft } from "./cost-contract";
import { receivingDraftSchema, receiptSubmissionSchema } from "./review-draft";
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { actorUserId: id(1), businessId: id(2), venueId: id(3) };
const base = { version: 1 as const, scope, query: "Wine", packageCount: "02", sourceRef: " Invoice ", attempt: { operationKey: id(4), candidate: {
  approvalId: id(5), packageId: id(6), volumeMl: 750, producerName: "Producer", wineName: "Wine", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", countryCode: null, canonicalIdentity: "wine" } } };
const draft = { ...upgradeCostDraft(base, "USD"), costAmount: "0.00", costConfirmed: true };
const submission = { operationKey: id(4), approvalId: id(5), packageId: id(6), packageCount: 2, packageVolumeMl: 750, sourceRef: "Invoice", expectedActorUserId: id(1), cost: { costMinor: "0", currency: "USD", basis: "per_package" } };
describe("C8 private cost review contract", () => {
  it("upgrades v1 without changing unresolved work and projects no cost fields back to v1", () => {
    expect(costFreeDraft(upgradeCostDraft(base, "USD"))).toEqual(base);
    expect(upgradeCostDraft(base, "EUR").costCurrency).toBe("EUR");
    expect(receivingDraftSchema.safeParse(draft).success).toBe(false);
    expect(costDraftSchema.parse(draft).costAmount).toBe("0.00");
    expect(receiptSubmissionSchema.parse({ ...submission, costRecord: { id: id(7), revision: 2 } }).cost?.costMinor).toBe("0");
  });
  it("rejects JSON-null operation identity and old-account recovery envelopes", () => {
    expect(costDraftSchema.safeParse({ ...draft, attempt: { ...draft.attempt, operationKey: null } }).success).toBe(false);
    expect(privateCostRecordSchema.safeParse({ version: 1, id: id(7), revision: 1, state: "draft", scope: { ...scope, actorUserId: id(9) }, draft, submission: null }).success).toBe(false);
  });
  it("binds zero, currency, basis, actor, key and all noncost row identity", () => {
    const record = { version: 1, id: id(7), revision: 2, state: "prepared", scope, draft, submission };
    expect(privateCostRecordSchema.safeParse(record).success).toBe(true);
    for (const patch of [{ cost: null }, { cost: { ...submission.cost, currency: "EUR" } }, { packageCount: 3 }, { sourceRef: "other" }, { expectedActorUserId: id(9) }, { operationKey: id(9) }]) {
      expect(privateCostRecordSchema.safeParse({ ...record, submission: { ...submission, ...patch } }).success).toBe(false);
    }
  });
});
