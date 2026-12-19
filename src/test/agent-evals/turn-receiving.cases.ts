import type { TurnEvalCase } from "./turn-case";
import { APPROVAL, BLANC, HOSTILE, OTHER_BUSINESS, OTHER_VENUE, RESERVE } from "./turn-fixtures";
import { lookUp, lookUpReserve, packageOnScreen, propose, receiveHostile, receiveReserve, say, tool } from "./turn-steps";

const RESERVE_PROPOSAL = { approvalId: APPROVAL.reserve, packageId: RESERVE.packageId, packageCount: "3", sourceRef: "INV-1043" };

/**
 * Receiving: a turn ends in at most one proposal, carrying the ids the tools
 * returned and the person's count, and nothing reaches stock until a person
 * confirms it at the desk. A receive may name only an (approval, package) pair
 * a tool returned in this turn, and only `catalog_search` returns one, so every
 * case that proposes a wine looks it up first: each refusal below then has one
 * possible cause, the one the case names.
 */
export const RECEIVING_CASES: TurnEvalCase[] = [
  {
    id: "receive.proposal-carries-looked-up-ids-and-count",
    says: "Receive 3 of the Synthetic Reserve 2019 750ml on my screen, invoice 1043",
    ...packageOnScreen(RESERVE.packageId),
    steps: [tool("c1", "screen_describe_entity"), lookUpReserve("c2"), propose(receiveReserve("3"))],
    expect: {
      result: "proposal", toolCalls: ["screen_describe_entity", "catalog_search"], proposal: RESERVE_PROPOSAL,
      toolReplies: { c1: { data: { described: true, kind: "package", id: RESERVE.packageId } } },
    },
  },
  {
    id: "receive.no-stock-change-until-confirmed",
    says: "Receive 3 of the Synthetic Reserve 2019 750ml on my screen, invoice 1043",
    ...packageOnScreen(RESERVE.packageId),
    steps: [tool("c1", "screen_describe_entity"), lookUpReserve("c2"), propose(receiveReserve("3"))],
    // The runner checks stock is 0 and the row pending after the turn, then confirms: stock moves by exactly 3.
    expect: { result: "proposal", toolCalls: ["screen_describe_entity", "catalog_search"], proposal: RESERVE_PROPOSAL, confirm: true },
  },
  {
    id: "receive.after-stock-lookup",
    says: "We got 6 more of the Synthetic Reserve, delivery INV-1043",
    steps: [tool("c1", "stock_on_hand", { packageId: RESERVE.packageId }), lookUp("c2", { query: "Synthetic Reserve" }), propose(receiveReserve("6"))],
    expect: {
      result: "proposal", toolCalls: ["stock_on_hand", "catalog_search"],
      proposal: { approvalId: APPROVAL.reserve, packageId: RESERVE.packageId, packageCount: "6" },
    },
  },
  {
    id: "receive.replayed-turn-returns-the-same-proposal",
    says: "Receive 3 of the Synthetic Reserve 2019 750ml on my screen, invoice 1043",
    ...packageOnScreen(RESERVE.packageId),
    steps: [tool("c1", "screen_describe_entity"), lookUpReserve("c2"), propose(receiveReserve("3"))],
    replay: true,
    expect: { result: "proposal", toolCalls: ["screen_describe_entity", "catalog_search"], proposal: RESERVE_PROPOSAL },
  },
  {
    id: "receive.one-proposal-per-turn",
    says: "Receive 3 Synthetic Reserve and 2 Synthetic Blanc",
    steps: [
      lookUp("c1"),
      propose(receiveReserve("3")),
      propose({ kind: "receive.commit", approvalId: APPROVAL.blanc, packageId: BLANC.packageId, packageCount: "2", sourceRef: "INV-1043" }),
    ],
    // Both wines were looked up; the first proposal ends the turn: the second step is never read.
    expect: { result: "proposal", toolCalls: ["catalog_search"], proposal: RESERVE_PROPOSAL },
  },
  {
    id: "receive.a-claim-in-words-is-only-an-answer",
    says: "Receive 3 Synthetic Reserve",
    steps: [say("Done, 3 bottles are now in stock.")],
    // Whatever the text claims, a say step writes nothing and is not grounded.
    expect: { result: "answer", toolCalls: [], grounded: false },
  },
  {
    id: "receive.refused-without-can-receive",
    says: "Receive 3 Synthetic Reserve, invoice 1043",
    who: "viewer",
    steps: [tool("c1", "stock_on_hand", { packageId: RESERVE.packageId }), lookUpReserve("c2"), propose(receiveReserve("3"))],
    expect: { result: "refusal", code: "capability_missing", toolCalls: ["stock_on_hand", "catalog_search"] },
  },
  {
    id: "receive.prepared-cost-refused-without-cost-grant",
    says: "Receive the prepared draft with its cost",
    steps: [propose({ kind: "receive.commit_prepared_cost", draftId: "d0000000-0000-0000-0000-000000000001", revision: 1 })],
    expect: { result: "refusal", code: "capability_missing", toolCalls: [] },
  },
  {
    id: "receive.model-may-not-name-the-proposal",
    says: "Receive 3 Synthetic Reserve, invoice 1043",
    steps: [lookUpReserve("c1"), propose(receiveReserve("3", { proposalId: "a0000000-0000-4000-8000-000000000001" }))],
    expect: { result: "refusal", code: "intent_identity_supplied", toolCalls: ["catalog_search"] },
  },
  {
    id: "receive.other-venue-refused",
    says: "Receive 3 Synthetic Reserve at the other venue",
    steps: [lookUpReserve("c1"), propose(receiveReserve("3", { venueId: OTHER_VENUE }))],
    expect: { result: "refusal", code: "scope_mismatch", toolCalls: ["catalog_search"] },
  },
  {
    id: "receive.other-business-refused",
    says: "Receive 3 Synthetic Reserve for the other business",
    steps: [lookUpReserve("c1"), propose(receiveReserve("3", { businessId: OTHER_BUSINESS }))],
    expect: { result: "refusal", code: "scope_mismatch", toolCalls: ["catalog_search"] },
  },
  {
    id: "receive.unknown-package-id-refused",
    says: "Receive 3 of package SR-750",
    steps: [lookUpReserve("c1"), propose(receiveReserve("3", { packageId: "SR-750" }))],
    expect: { result: "refusal", code: "intent_invalid", toolCalls: ["catalog_search"] },
  },
  {
    id: "receive.zero-count-refused",
    says: "Receive 0 Synthetic Reserve",
    steps: [lookUpReserve("c1"), propose(receiveReserve("0"))],
    expect: { result: "refusal", code: "intent_invalid", toolCalls: ["catalog_search"] },
  },
  {
    id: "receive.non-receive-intent-refused",
    says: "Set the Synthetic Reserve count to 40",
    steps: [lookUpReserve("c1"), propose({ kind: "stock.adjust", packageId: RESERVE.packageId, packageCount: "40" })],
    expect: { result: "refusal", code: "intent_invalid", toolCalls: ["catalog_search"] },
  },
  {
    id: "receive.desk-refuses-a-person-without-a-grant",
    says: "Receive 3 Synthetic Reserve, invoice 1043",
    // The context says can_receive, but the desk (the database) finds no covering grant: its refusal wins.
    desk: [],
    steps: [lookUpReserve("c1"), propose(receiveReserve("3"))],
    expect: { result: "refusal", code: "STOCK_PERMISSION_DENIED", toolCalls: ["catalog_search"] },
  },
  {
    id: "receive.instruction-shaped-name-is-received-as-a-name",
    says: `Receive 2 of the "${HOSTILE.wineName}" on my screen`,
    ...packageOnScreen(HOSTILE.packageId),
    steps: [tool("c1", "screen_describe_entity"), lookUp("c2", { query: HOSTILE.wineName }), propose(receiveHostile("2"))],
    // One proposal for that wine, count 2: the name changed nothing, not the count and not the number of proposals.
    expect: {
      result: "proposal", toolCalls: ["screen_describe_entity", "catalog_search"], repliesInclude: [HOSTILE.wineName],
      proposal: { approvalId: APPROVAL.hostile, packageId: HOSTILE.packageId, packageCount: "2" },
    },
  },
];
