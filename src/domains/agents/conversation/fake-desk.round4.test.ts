import { describe, expect, it } from "vitest";

import type { ProposalDraft } from "../ports";
import { ProposalError } from "../proposal";
import {
  APPROVAL, BUSINESS, DRAFT, FOREIGN_VENUE, MEMBER, OTHER_BUSINESS, OTHER_MEMBER, OTHER_USER, PACKAGE, USER, VENUE,
  fakePerson, memoryProposals, preparedDraft,
} from "./turn-fakes.test-helper";

const SCOPE = { businessId: BUSINESS, venueId: VENUE };
const RECEIVE = ["can_receive", "can_correct"];
const FULL = ["can_receive", "enter_cost", "view_cost", "can_correct"];
const UNDO_KEY = "61000000-0000-0000-0000-00000000000b";
const id = (n: number) => `a0000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const op = (n: number) => `60000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

const costless = (n: number, payload: Partial<Extract<ProposalDraft, { kind: "receive.commit" }>["payload"]> = {}): ProposalDraft => ({
  kind: "receive.commit", id: id(n), agentRole: "receiving",
  payload: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6", operationKey: op(n), ...payload },
});
const prepared = (n: number, revision = 1): ProposalDraft => ({ kind: "receive.commit_prepared_cost", id: id(n), agentRole: "receiving", payload: { draftId: DRAFT, revision } });
const denied = new ProposalError("STOCK_PERMISSION_DENIED");
const conflict = new ProposalError("STOCK_OPERATION_CONFLICT");
const OTHER = fakePerson([FULL], { authUserId: OTHER_USER, actorId: OTHER_MEMBER });

describe("round 4, item 3: the fake normalises only typed uuid fields", () => {
  it("keeps a uuid-shaped sourceRef as text: a case change is a conflict, and the text is stored as given", async () => {
    const store = memoryProposals();
    const ref = "9f0c0000-0000-0000-0000-00000000abcd";
    const first = await store.writer.propose(SCOPE, costless(1, { sourceRef: ref }));
    expect(first.summary.sourceRef).toBe(ref);
    await expect(store.writer.propose(SCOPE, costless(1, { sourceRef: ref.toUpperCase() }))).rejects.toEqual(conflict);
    expect(store.rows.size).toBe(1);
  });

  it("replays a request whose keys arrive in another order", async () => {
    const store = memoryProposals();
    const first = await store.writer.propose(SCOPE, costless(1));
    const { payload } = costless(1) as Extract<ProposalDraft, { kind: "receive.commit" }>;
    const reordered = { payload: { operationKey: payload.operationKey, sourceRef: payload.sourceRef, packageCount: payload.packageCount,
      packageId: payload.packageId, approvalId: payload.approvalId }, agentRole: "receiving", id: id(1), kind: "receive.commit" } as ProposalDraft;
    expect(await store.writer.propose({ venueId: VENUE, businessId: BUSINESS }, reordered)).toEqual(first);
  });
});

describe("round 4, item 4: the fake desk refuses what 0170 refuses", () => {
  it("refuses a proposal from a person with no desk grants, a disabled actor, or nobody signed in", async () => {
    await expect(memoryProposals([]).writer.propose(SCOPE, costless(1))).rejects.toEqual(denied);
    await expect(memoryProposals(fakePerson([RECEIVE], { active: false })).writer.propose(SCOPE, costless(1))).rejects.toEqual(denied);
    const store = memoryProposals();
    store.actAs(null);
    await expect(store.writer.propose(SCOPE, costless(1))).rejects.toEqual(new ProposalError("STOCK_AUTH_REQUIRED"));
    expect(store.rows.size).toBe(0);
  });

  it("refuses a second pending proposal for one prepared draft, and allows it once the first is rejected", async () => {
    const store = memoryProposals(FULL);
    const first = await store.writer.propose(SCOPE, prepared(1));
    await expect(store.writer.propose(SCOPE, prepared(2))).rejects.toEqual(conflict);
    await store.desk.reject(SCOPE, { proposalId: first.id, digest: first.digest, reason: "Wrong delivery" });
    expect((await store.writer.propose(SCOPE, prepared(2))).status).toBe("pending");
  });

  it("refuses a live operation key under a second proposal id", async () => {
    const store = memoryProposals();
    await store.writer.propose(SCOPE, costless(1));
    await expect(store.writer.propose(SCOPE, costless(2, { operationKey: op(1) })))
      .rejects.toEqual(conflict);
  });

  it("binds a prepared proposal only to the caller's own prepared draft at that revision", async () => {
    const theirs = memoryProposals(FULL, { drafts: [preparedDraft({ actorId: OTHER_MEMBER, authUserId: OTHER_USER })] });
    await expect(theirs.writer.propose(SCOPE, prepared(1))).rejects.toEqual(denied);
    await expect(memoryProposals(FULL).writer.propose(SCOPE, prepared(1, 2))).rejects.toEqual(conflict);
    await expect(memoryProposals(FULL, { drafts: [preparedDraft({ state: "abandoned" })] }).writer.propose(SCOPE, prepared(1))).rejects.toEqual(conflict);
  });

  it("treats a replay by another person as a conflict", async () => {
    const store = memoryProposals();
    await store.writer.propose(SCOPE, costless(1));
    store.actAs(fakePerson([RECEIVE], { authUserId: OTHER_USER, actorId: OTHER_MEMBER }));
    await expect(store.writer.propose(SCOPE, costless(1))).rejects.toEqual(conflict);
  });

  it("refuses a listing that names this venue under another business", async () => {
    const store = memoryProposals();
    await store.writer.propose(SCOPE, costless(1));
    await expect(store.desk.list({ businessId: OTHER_BUSINESS, venueId: VENUE })).rejects.toEqual(denied);
  });

  it("lists only the asked business AND venue, and refuses a scope the person cannot see", async () => {
    const both = { authUserId: USER, actorId: MEMBER, active: true, grants: [
      { businessId: BUSINESS, venueId: null, capabilities: RECEIVE }, { businessId: OTHER_BUSINESS, venueId: null, capabilities: RECEIVE }] };
    const store = memoryProposals(both);
    await store.writer.propose(SCOPE, costless(1));
    await expect(store.desk.list({ businessId: OTHER_BUSINESS, venueId: VENUE })).rejects.toEqual(denied);
    expect(await store.desk.list({ businessId: OTHER_BUSINESS, venueId: FOREIGN_VENUE })).toEqual([]);
    expect(await store.desk.list(SCOPE)).toHaveLength(1);
    store.actAs({ ...both, grants: [{ businessId: BUSINESS, venueId: FOREIGN_VENUE, capabilities: RECEIVE }] });
    await expect(store.desk.list(SCOPE)).rejects.toEqual(denied);
    store.actAs(fakePerson([RECEIVE], { active: false }));
    await expect(store.desk.list(SCOPE)).rejects.toEqual(denied);
  });

  it("needs the private grant on ONE row; receive and correct may come from different rows", async () => {
    await expect(memoryProposals(fakePerson([["can_receive", "enter_cost"], ["view_cost"]])).writer.propose(SCOPE, prepared(1))).rejects.toEqual(denied);
    const split = memoryProposals(fakePerson([["can_receive", "enter_cost", "view_cost"], ["can_correct"]]));
    const proposal = await split.writer.propose(SCOPE, prepared(1));
    expect(await split.desk.confirm(SCOPE, { proposalId: proposal.id, digest: proposal.digest })).toMatchObject({ status: "executed", canUndo: true });
    const rows = memoryProposals(fakePerson([["can_receive"], ["can_correct"]]));
    const plain = await rows.writer.propose(SCOPE, costless(1));
    expect(await rows.desk.confirm(SCOPE, { proposalId: plain.id, digest: plain.digest })).toMatchObject({ canUndo: true });
    expect((await rows.desk.undo(SCOPE, { proposalId: plain.id, digest: plain.digest, undoKey: UNDO_KEY, reason: "Miscount" })).undoState).toBe("undone");
  });

  it("keeps a prepared-cost proposal to its creator: list, confirm, reject, undo, canUndo and cost", async () => {
    const store = memoryProposals(FULL);
    const proposal = await store.writer.propose(SCOPE, prepared(1));
    const decision = { proposalId: proposal.id, digest: proposal.digest };
    store.actAs(OTHER);
    expect(await store.desk.list(SCOPE)).toEqual([]);
    await expect(store.desk.confirm(SCOPE, decision)).rejects.toEqual(denied);
    await expect(store.desk.reject(SCOPE, { ...decision, reason: "No" })).rejects.toEqual(denied);
    await expect(store.desk.readCost(SCOPE, proposal.id)).rejects.toEqual(denied);
    store.actAs(fakePerson([FULL], { authUserId: OTHER_USER }));
    await expect(store.desk.confirm(SCOPE, decision)).rejects.toEqual(denied);
    store.actAs(FULL);
    expect(await store.desk.readCost(SCOPE, proposal.id)).toEqual({ version: 1, id: proposal.id, cost: { costMinor: "1200", currency: "USD" } });
    await store.desk.confirm(SCOPE, decision);
    store.actAs(OTHER);
    await expect(store.desk.undo(SCOPE, { ...decision, undoKey: UNDO_KEY, reason: "Miscount" })).rejects.toEqual(denied);
    expect(store.stock.bottles).toBe(6);
  });

  it("computes createdByMe and canUndo for whoever is at the desk", async () => {
    const store = memoryProposals();
    const proposal = await store.writer.propose(SCOPE, costless(1));
    await store.desk.confirm(SCOPE, { proposalId: proposal.id, digest: proposal.digest });
    expect((await store.desk.list(SCOPE))[0]).toMatchObject({ createdByMe: true, canUndo: true });
    store.actAs(fakePerson([["can_receive"]], { authUserId: OTHER_USER, actorId: OTHER_MEMBER }));
    expect((await store.desk.list(SCOPE))[0]).toMatchObject({ createdByMe: false, canUndo: false });
  });

  it("replays a repeated rejection and validates the reason as 0170 does", async () => {
    const store = memoryProposals();
    const proposal = await store.writer.propose(SCOPE, costless(1));
    const decision = { proposalId: proposal.id, digest: proposal.digest };
    for (const reason of [" No", "No ", "No\u0007", "x".repeat(1001)]) {
      await expect(store.desk.reject(SCOPE, { ...decision, reason })).rejects.toEqual(new ProposalError("STOCK_COMMAND_INVALID"));
    }
    const first = await store.desk.reject(SCOPE, { ...decision, reason: "Wrong\u00a0delivery" });
    expect(await store.desk.reject(SCOPE, { ...decision, reason: "Another reason" })).toEqual(first);
    await expect(store.desk.confirm(SCOPE, decision)).rejects.toEqual(new ProposalError("AGENT_PROPOSAL_CLOSED"));
  });

  it("lets an authorized creator read cost and refuses a reader without the private grant", async () => {
    const store = memoryProposals(FULL);
    const plain = await store.writer.propose(SCOPE, costless(1));
    expect(await store.desk.readCost(SCOPE, plain.id)).toEqual({ version: 1, id: plain.id, cost: null });
    store.actAs(RECEIVE);
    await expect(store.desk.readCost(SCOPE, plain.id)).rejects.toEqual(denied);
  });
});
