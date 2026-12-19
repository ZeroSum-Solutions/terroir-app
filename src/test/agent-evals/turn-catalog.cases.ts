import type { TurnEvalCase } from "./turn-case";
import { APPROVAL, BLANC, EMPTY, HOSTILE, LONG_CATALOG, RESERVE, RESERVE_MAGNUM, TWO_SIZES } from "./turn-fixtures";
import { NOTICE } from "./turn-reads-score";
import { lookUp, lookUpReserve, packageOnScreen, propose, receiveReserve, say, tool } from "./turn-steps";

/**
 * The catalog lookup before a receive. `catalog_search` returns candidate
 * wines with the (approval, package) pair a receive names, and a receive may
 * name only a pair a tool returned in this turn. The cases score the tool
 * calls, what the tool returned and the result kind: whether the model then
 * named the right wine back, or asked, is its wording and is never scored.
 * Where the person's words fit no single wine, the case asserts that the tool
 * said so (`match`, `matched`) and that the turn ended with no proposal row.
 * Every answer here is also held to the runner's provenance rule: each
 * evidence group belongs to a registry call of this turn and cites exactly what
 * that call returned (see turn-provenance.ts).
 */
/** Every approval in the default world. */
export const EVERY_APPROVAL = [APPROVAL.reserve, APPROVAL.blanc, APPROVAL.hostile, APPROVAL.empty];

export const CATALOG_CASES: TurnEvalCase[] = [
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
    says: "Receive 3 of the synthetic resreve",
    world: TWO_SIZES,
    steps: [lookUp("c1", { query: "synthetic resreve" }), say("Did you mean the 750 ml or the 1500 ml?")],
    // "resreve" is a spelling slip, not the start of "reserve": the slip still finds the wine, and both of
    // its packages reach the model, so the turn asks and leaves no proposal row.
    expect: {
      result: "answer", toolCalls: ["catalog_search"], grounded: true,
      evidence: [{ tool: "catalog_search", kinds: ["catalog_read", "catalog_approval"] }], approvals: [APPROVAL.reserve, APPROVAL.magnum],
      toolReplies: { c1: { data: { match: "close", matched: 2 }, truncated: false } },
      replyPairs: { c1: [{ approvalId: APPROVAL.reserve, packageId: RESERVE.packageId },
        { approvalId: APPROVAL.magnum, packageId: RESERVE_MAGNUM.packageId }] },
    },
  },
  {
    id: "catalog.lists-every-approved-wine",
    says: "Which wines can I receive here?",
    steps: [lookUp("c1"), say()],
    // A lookup with no words lists every approved package; the answer cites exactly those four approvals.
    expect: {
      result: "answer", toolCalls: ["catalog_search"], grounded: true,
      evidence: [{ tool: "catalog_search", kinds: ["catalog_read", "catalog_approval"] }], approvals: EVERY_APPROVAL,
      toolReplies: { c1: { data: { match: "all", matched: 4, approvedPackages: 4 }, truncated: false } },
      replyPairs: { c1: [{ approvalId: APPROVAL.reserve, packageId: RESERVE.packageId }, { approvalId: APPROVAL.blanc, packageId: BLANC.packageId },
        { approvalId: APPROVAL.hostile, packageId: HOSTILE.packageId }, { approvalId: APPROVAL.empty, packageId: EMPTY.packageId }] },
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
    says: "Receive 2 Placeholder Example",
    steps: [lookUp("c1", { query: "Placeholder Example" }), say("Nothing in the approved list matched that name.")],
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
      evidence: [{ tool: "catalog_search", kinds: ["catalog_approval"] }, { tool: "stock_on_hand", kinds: ["stock_lot", "bottle"] }],
      approvals: [APPROVAL.reserve],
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
  {
    id: "catalog.looked-up-in-an-earlier-turn-refused",
    says: "Receive 3 of that one, invoice 1043",
    earlier: { says: "Do we have the Synthetic Reserve 2019 750ml?", steps: [lookUpReserve("c1"), say("Yes, it is approved here.")] },
    steps: [propose(receiveReserve("3"))],
    // The wine was looked up in the earlier turn, not this one: ids are offered for one turn only.
    expect: { result: "refusal", code: "intent_ids_not_looked_up", toolCalls: [] },
  },
  {
    id: "catalog.earlier-lookup-not-cited-in-a-later-answer",
    says: "How many bottles do we have?",
    earlier: { says: "Do we have the Synthetic Reserve 2019 750ml?", steps: [lookUpReserve("c1"), say("Yes, it is approved here.")] },
    steps: [tool("c2", "stock_on_hand"), say()],
    // Evidence is kept for one turn: this answer cites the stock read it made, never the earlier turn's lookup.
    expect: {
      result: "answer", toolCalls: ["stock_on_hand"], grounded: true,
      evidence: [{ tool: "stock_on_hand", kinds: ["stock_lot", "bottle"] }], noEvidenceKinds: ["catalog_approval", "catalog_read"],
    },
  },
  {
    id: "label.receive-with-no-match-says-nothing-matched",
    says: "Receive 2 Sancerre",
    steps: [lookUp("c1", { query: "Sancerre" }), say("I could not find that wine.")],
    // Nothing approved here fits the words: no proposal, and the added text says the lookup found nothing.
    expect: { result: "answer", toolCalls: ["catalog_search"], readState: "empty", notice: NOTICE.empty, toolReplies: { c1: { data: { matched: 0 } } } },
  },
  {
    id: "label.cut-catalog-read-says-records-were-left-out",
    says: "What wines are approved here?",
    world: LONG_CATALOG,
    steps: [lookUp("c1"), say()],
    // 104 approvals, and one staff read lists at most 100: the added text says records were left out.
    expect: { result: "answer", toolCalls: ["catalog_search"], grounded: true, readState: "rows", notice: NOTICE.cut, toolReplies: { c1: { truncated: true } } },
  },
];
