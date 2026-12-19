import { describe, expect, it } from "vitest";

import type { ProposalDraft } from "../ports";
import { ProposalError } from "../proposal";
import { APPROVAL, BUSINESS, DRAFT, MEMBER, PACKAGE, VENUE, fakePerson, memoryProposals, preparedDraft } from "./turn-fakes.test-helper";

const SCOPE = { businessId: BUSINESS, venueId: VENUE };
const FULL = ["can_receive", "enter_cost", "view_cost", "can_correct"];
/** An auth user id with letters in it, so its case can change. */
const LETTERED_USER = "50000000-0000-0000-0000-0000000000bc";
const OPERATION = "60000000-0000-0000-0000-0000000000ef";
const receive: ProposalDraft = { kind: "receive.commit", id: "a0000000-0000-0000-0000-000000000001", agentRole: "receiving",
  payload: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6", operationKey: OPERATION } };
const preparedCost: ProposalDraft = { kind: "receive.commit_prepared_cost", id: "a0000000-0000-0000-0000-000000000002", agentRole: "receiving",
  payload: { draftId: DRAFT, revision: 1 } };
const lower = fakePerson([FULL], { authUserId: LETTERED_USER, actorId: MEMBER });
const upper = fakePerson([FULL], { authUserId: LETTERED_USER.toUpperCase(), actorId: MEMBER.toUpperCase() });

describe("round 5, item 6: the fake desk compares people as uuids and keeps undo keys apart from operation keys", () => {
  it("replays a request whose actor and auth user differ only in uuid case, and still counts it as the creator's", async () => {
    const store = memoryProposals(lower, { drafts: [preparedDraft({ authUserId: LETTERED_USER })] });
    const first = await store.writer.propose(SCOPE, receive);
    const cost = await store.writer.propose(SCOPE, preparedCost);
    store.actAs(upper);
    expect(await store.writer.propose(SCOPE, receive)).toMatchObject({ id: first.id, createdByMe: true });
    expect(await store.writer.propose(SCOPE, preparedCost)).toMatchObject({ id: cost.id, createdByMe: true });
    expect((await store.desk.list(SCOPE)).map((view) => [view.id, view.createdByMe])).toEqual(
      expect.arrayContaining([[first.id, true], [cost.id, true]]));
    expect(await store.desk.readCost(SCOPE, cost.id)).toMatchObject({ id: cost.id });
    expect(store.rows.size).toBe(2);
  });

  it("binds a prepared draft owned under another uuid case to the same person", async () => {
    const store = memoryProposals(upper, { drafts: [preparedDraft({ authUserId: LETTERED_USER, actorId: MEMBER })] });
    expect((await store.writer.propose(SCOPE, preparedCost)).status).toBe("pending");
  });

  it("refuses an undo that reuses the proposal's own receive operation key, as 0153 does (565-569)", async () => {
    const store = memoryProposals(lower);
    const proposal = await store.writer.propose(SCOPE, receive);
    await store.desk.confirm(SCOPE, { proposalId: proposal.id, digest: proposal.digest });
    const undo = { proposalId: proposal.id, digest: proposal.digest, reason: "Miscount" };
    for (const undoKey of [OPERATION, OPERATION.toUpperCase()]) {
      await expect(store.desk.undo(SCOPE, { ...undo, undoKey })).rejects.toEqual(new ProposalError("STOCK_OPERATION_CONFLICT"));
    }
    expect(store.stock.bottles).toBe(6);
    expect((await store.desk.list(SCOPE))[0]).toMatchObject({ undoState: proposal.undoState, canUndo: true });
    expect((await store.desk.undo(SCOPE, { ...undo, undoKey: "61000000-0000-0000-0000-000000000001" })).undoState).toBe("undone");
    expect(store.stock.bottles).toBe(0);
  });

  it("refuses a later receive that reuses a spent undo key as its operation key", async () => {
    const store = memoryProposals(lower);
    const proposal = await store.writer.propose(SCOPE, receive);
    await store.desk.confirm(SCOPE, { proposalId: proposal.id, digest: proposal.digest });
    const undoKey = "61000000-0000-0000-0000-000000000002";
    await store.desk.undo(SCOPE, { proposalId: proposal.id, digest: proposal.digest, undoKey, reason: "Miscount" });
    const reuse: ProposalDraft = { ...receive, id: "a0000000-0000-0000-0000-000000000003", payload: { ...receive.payload, operationKey: undoKey } } as ProposalDraft;
    await expect(store.writer.propose(SCOPE, reuse)).rejects.toEqual(new ProposalError("STOCK_OPERATION_CONFLICT"));
  });
});
