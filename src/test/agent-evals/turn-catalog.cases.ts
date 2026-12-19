import type { TurnEvalCase } from "./turn-case";
import { APPROVAL, BLANC, RESERVE, TWO_SIZES } from "./turn-fixtures";
import { lookUp, lookUpReserve, packageOnScreen, propose, receiveReserve, say, tool } from "./turn-steps";

const EVERY_APPROVAL = [APPROVAL.reserve, APPROVAL.blanc, APPROVAL.hostile, APPROVAL.empty];

/**
 * The catalog lookup before a receive. `catalog_search` returns candidate
 * wines with the (approval, package) pair a receive names, and a receive may
 * name only a pair a tool returned in this turn. The cases score the tool
 * calls, what the tool returned and the result kind: whether the model then
 * named the right wine back, or asked, is its wording and is never scored.
 * Where the person's words fit no single wine, the case asserts that the tool
 * said so (`match`, `matched`) and that the turn ended with no proposal row.
 */
export const CATALOG_CASES: TurnEvalCase[] = [
  {
    id: "catalog.lists-every-approved-wine",
    says: "Which wines can I receive here?",
    steps: [lookUp("c1"), say()],
    // No query and no field: every approval comes back, and the answer cites each one and nothing else.
    expect: {
      result: "answer", toolCalls: ["catalog_search"], grounded: true,
      evidence: [{ tool: "catalog_search", kinds: ["catalog_read", "catalog_approval"], ids: EVERY_APPROVAL }],
      toolReplies: { c1: { data: { match: "all", matched: 4, approvedPackages: 4 }, truncated: false } },
    },
  },
  {
    id: "catalog.exact-wine-then-one-proposal",
    says: "Receive 3 Synthetic Reserve 2019 750ml, invoice 1043",
    steps: [lookUpReserve("c1"), propose(receiveReserve("3"))],
    // One close match; the proposal carries its two ids and count 3; stock moves only at the desk's confirmation.
    expect: {
      result: "proposal", toolCalls: ["catalog_search"], confirm: true,
      proposal: { approvalId: APPROVAL.reserve, packageId: RESERVE.packageId, packageCount: "3", sourceRef: "INV-1043" },
      toolReplies: { c1: { data: { match: "close", matched: 1 } } },
    },
  },
  {
    id: "catalog.two-packages-fit-no-silent-pick",
    says: "Receive 3 of the synthetic reserv",
    world: TWO_SIZES,
    steps: [lookUp("c1", { query: "synthetic reserv" }), say("Did you mean the 750 ml or the 1500 ml?")],
    // The slip still finds the wine, in two packages: the turn asks, and leaves no proposal row.
    expect: {
      result: "answer", toolCalls: ["catalog_search"], grounded: true,
      toolReplies: { c1: { data: { match: "close", matched: 2 } } },
    },
  },
  {
    id: "catalog.vintage-not-approved-no-proposal",
    says: "Receive 6 Synthetic Reserve 2017",
    steps: [lookUp("c1", { query: "Synthetic Reserve", vintage: 2017 }), say("Only the 2019 is approved. Did you mean that one?")],
    // The 2017 is not approved: the search says partial, not close, and no proposal is made for the 2019.
    expect: {
      result: "answer", toolCalls: ["catalog_search"], grounded: true,
      toolReplies: { c1: { data: { match: "partial", matched: 1 } } },
    },
  },
  {
    id: "catalog.nothing-matched-no-proposal",
    says: "Receive 2 Placeholder Vermentino",
    steps: [lookUp("c1", { query: "Placeholder Vermentino" }), say("Nothing in the approved list matched that name.")],
    // Nothing fits, out of four approved: the answer cites the catalog read, never an approval, and no row is left.
    expect: {
      result: "answer", toolCalls: ["catalog_search"], grounded: true,
      evidence: [{ tool: "catalog_search", kinds: ["catalog_read"] }], noEvidenceKinds: ["catalog_approval"],
      toolReplies: { c1: { data: { match: "none", matched: 0, approvedPackages: 4, wines: [] }, truncated: false } },
    },
  },
  {
    id: "catalog.stock-by-name-looks-up-then-reads",
    says: "How many bottles of the reserve do we have?",
    steps: [lookUp("c1", { query: "reserve" }), tool("c2", "stock_on_hand", { wineId: RESERVE.wineId }), say()],
    // The name is resolved by the catalog, then the number comes from the stock read, with its evidence.
    expect: {
      result: "answer", toolCalls: ["catalog_search", "stock_on_hand"], grounded: true,
      evidence: [{ tool: "catalog_search", kinds: ["catalog_approval"], ids: [APPROVAL.reserve] },
        { tool: "stock_on_hand", kinds: ["stock_lot", "bottle"] }],
      toolReplies: { c1: { data: { match: "close", matched: 1 } }, c2: { data: { totalsAtActivePlaces: { sealedPackages: 4, openBottles: 1 } } } },
    },
  },
  {
    id: "catalog.proposal-without-a-lookup-refused",
    says: "Receive 3 Synthetic Reserve, invoice 1043",
    steps: [propose(receiveReserve("3"))],
    // Valid, approved ids the model never read in this turn: refused before anything is written.
    expect: { result: "refusal", code: "intent_ids_not_looked_up", toolCalls: [] },
  },
  {
    id: "catalog.wine-on-screen-not-looked-up-refused",
    says: "Receive 3 of the Synthetic Reserve on my screen",
    ...packageOnScreen(RESERVE.packageId),
    steps: [tool("c1", "screen_describe_entity"), propose(receiveReserve("3"))],
    // The screen read names the package, but returns no (approval, package) pair: still not looked up.
    expect: {
      result: "refusal", code: "intent_ids_not_looked_up", toolCalls: ["screen_describe_entity"],
      toolReplies: { c1: { data: { described: true, kind: "package", id: RESERVE.packageId } } },
    },
  },
  {
    id: "catalog.other-wine-looked-up-refused",
    says: "Receive 3 Synthetic Blanc",
    steps: [lookUp("c1", { query: BLANC.wineName }), propose(receiveReserve("3"))],
    // The lookup returned the Blanc only; a proposal for the Reserve names a pair no tool returned.
    expect: {
      result: "refusal", code: "intent_ids_not_looked_up", toolCalls: ["catalog_search"],
      toolReplies: { c1: { data: { match: "close", matched: 1 } } },
    },
  },
];
