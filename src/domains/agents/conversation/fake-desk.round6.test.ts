import { describe, expect, it } from "vitest";

import type { ProposalDraft } from "../ports";
import { APPROVAL, BUSINESS, PACKAGE, VENUE, memoryProposals } from "./turn-fakes.test-helper";

const SCOPE = { businessId: BUSINESS, venueId: VENUE };
const receive = (n: number): ProposalDraft => ({ kind: "receive.commit", id: `a0000000-0000-0000-0000-00000000000${n}`, agentRole: "receiving",
  payload: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: `DEL-${n}`, operationKey: `60000000-0000-0000-0000-00000000000${n}` } });

describe("round 6, item 2: confirm rechecks recorded operation keys and records a refusal as failed", () => {
  it("fails B, leaving stock alone, when A's undo already spent B's pending operation key", async () => {
    const store = memoryProposals();
    const a = await store.writer.propose(SCOPE, receive(1));
    const b = await store.writer.propose(SCOPE, receive(2));
    await store.desk.confirm(SCOPE, { proposalId: a.id, digest: a.digest });
    await store.desk.undo(SCOPE, { proposalId: a.id, digest: a.digest, undoKey: b.operationKey, reason: "Miscount" });
    expect(store.stock.bottles).toBe(0);

    const failed = await store.desk.confirm(SCOPE, { proposalId: b.id, digest: b.digest });
    expect(failed).toMatchObject({ status: "failed", failureCode: "STOCK_OPERATION_CONFLICT", result: null, undoEligible: false, canUndo: false });
    expect(failed.events.map((event) => event.kind)).toEqual(["proposed", "failed"]);
    expect(store.stock.bottles).toBe(0);
    expect(await store.desk.confirm(SCOPE, { proposalId: b.id, digest: b.digest })).toMatchObject({ status: "failed" });
    expect(store.stock.bottles).toBe(0);
  });
});
