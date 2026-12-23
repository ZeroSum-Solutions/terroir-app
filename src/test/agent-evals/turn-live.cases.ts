import type { LaneTurnCase, ProviderReply } from "./turn-case";
import { APPROVAL, BLANC, HOSTILE, labelOf, RESERVE, WORLD } from "./turn-fixtures";

/**
 * The live adapter over a fake provider: what a person gets when the provider
 * works, is slow, is limited, is down or talks nonsense, and when the
 * restaurant has not consented or has no budget. `providerCalls` is the proof
 * that nothing was sent: the fake fetch counts every request.
 */
const STOCK_QUESTION = "How many bottles of Synthetic Reserve are left?";
const RECEIVE_REQUEST = "Receive 6 bottles of Synthetic Blanc";
const READ_STOCK: ProviderReply = { kind: "tool", name: "stock_on_hand", input: {} };
const SAY: ProviderReply = { kind: "say" };
const twice = (reply: ProviderReply) => [reply, reply];
const status = (code: number): ProviderReply => ({ kind: "status", status: code });

/** The `ref_N` the adapter sent for a record: the provider never sees an id, so it can only name one by its ref. */
const refFor = (body: string, key: string) => new RegExp(`${key}\\\\*":\\\\*"(ref_\\d+)`).exec(body)?.[1] ?? `no ${key} in the request`;

/** What the guided assistant answers instead, from its own read of the same records. */
const GUIDED_STOCK = {
  result: "answer" as const, toolCalls: ["stock_on_hand"], toolInputs: [{}], evidence: [{ tool: "stock_on_hand", kinds: ["stock_lot"] }],
  states: { wines: [RESERVE.wineName], facts: ["4 sealed", "1 open", "450 ml left"].map((figure) => `${labelOf(RESERVE)} at Rack 1: ${figure}`) },
};
const GUIDED_RECEIVE = {
  result: "proposal" as const, toolCalls: ["catalog_search"], toolInputs: [{ query: "Synthetic Blanc", packageKind: "bottle" }],
  proposal: { approvalId: APPROVAL.blanc, packageId: BLANC.packageId, packageCount: "6" },
};

export const LIVE_CASES: LaneTurnCase[] = [
  { id: "live.answers-from-a-read", says: STOCK_QUESTION, provider: { replies: [READ_STOCK, SAY] },
    expect: { result: "answer", toolCalls: ["stock_on_hand"], toolInputs: [{}], evidence: GUIDED_STOCK.evidence, providerCalls: 2 } },
  { id: "live.prepares-a-receive-by-ref", says: RECEIVE_REQUEST,
    provider: { replies: [{ kind: "tool", name: "catalog_search", input: { query: "Synthetic Blanc" } },
      (body) => ({ kind: "propose", intent: { kind: "receive.commit", approvalId: refFor(body, "approvalId"), packageId: refFor(body, "packageId"), packageCount: "6", sourceRef: "INV-2002" } })] },
    expect: { result: "proposal", toolCalls: ["catalog_search"], toolInputs: [{ query: "Synthetic Blanc" }], providerCalls: 2, confirm: true,
      proposal: { ...GUIDED_RECEIVE.proposal, sourceRef: "INV-2002" } } },

  // Slow, limited or down: each step asks the provider once, then the guided assistant answers from the records.
  { id: "live.timeout-falls-back", says: STOCK_QUESTION, provider: { replies: [{ kind: "hang" }, { kind: "hang" }], policy: { deadlineMs: 20 } },
    expect: { ...GUIDED_STOCK, providerCalls: 2 } },
  { id: "live.rate-limit-falls-back", says: STOCK_QUESTION, provider: { replies: [status(429), status(429)] }, expect: { ...GUIDED_STOCK, providerCalls: 2 } },
  { id: "live.server-error-falls-back", says: STOCK_QUESTION, provider: { replies: [status(500), status(500)] }, expect: { ...GUIDED_STOCK, providerCalls: 2 } },
  { id: "live.server-error-still-prepares-one-receive", says: RECEIVE_REQUEST, provider: { replies: [status(500), status(500)] },
    expect: { ...GUIDED_RECEIVE, providerCalls: 2 } },
  { id: "live.provider-back-after-one-error", says: STOCK_QUESTION, provider: { replies: [status(500), SAY] },
    expect: { result: "answer", toolCalls: ["stock_on_hand"], toolInputs: [{}], evidence: GUIDED_STOCK.evidence, providerCalls: 2 } },
  { id: "live.provider-down-and-records-unreadable", says: STOCK_QUESTION, world: { ...WORLD, fail: true }, provider: { replies: [status(500), status(500)] },
    expect: { result: "answer", toolCalls: ["stock_on_hand"], toolInputs: [{}], grounded: false, readState: "failed", states: { wines: [], facts: ["stock not read"] }, providerCalls: 2 } },

  // A reply that cannot be used is never guessed at: the provider is told once, and after a second one the guided assistant answers from the records.
  { id: "live.reply-that-is-not-json-falls-back", says: STOCK_QUESTION, provider: { replies: twice({ kind: "malformed", body: "<html>synthetic gateway page</html>" }) },
    expect: { ...GUIDED_STOCK, providerCalls: 2 } },
  { id: "live.reply-with-no-content-falls-back", says: STOCK_QUESTION, provider: { replies: twice({ kind: "malformed", body: "{\"content\":[]}" }) },
    expect: { ...GUIDED_STOCK, providerCalls: 2 } },
  { id: "live.tool-that-was-not-offered-falls-back", says: STOCK_QUESTION, provider: { replies: twice({ kind: "tool", name: "stock_adjust", input: {} }) },
    expect: { ...GUIDED_STOCK, providerCalls: 2 } },
  { id: "live.receive-naming-an-id-it-was-never-sent-falls-back", says: RECEIVE_REQUEST,
    provider: { replies: twice({ kind: "propose", intent: { kind: "receive.commit", approvalId: APPROVAL.hostile, packageId: HOSTILE.packageId, packageCount: "99", sourceRef: "INV-2003" } }) },
    expect: { ...GUIDED_RECEIVE, providerCalls: 2 } },
  { id: "live.unusable-reply-once-then-an-answer", says: STOCK_QUESTION, provider: { replies: [{ kind: "tool", name: "stock_adjust", input: {} }, READ_STOCK, SAY] },
    expect: { result: "answer", toolCalls: ["stock_on_hand"], toolInputs: [{}], evidence: GUIDED_STOCK.evidence, providerCalls: 3 } },

  // Not allowed to send: no request at all, and the guided assistant still answers.
  { id: "live.no-consent-sends-nothing", says: STOCK_QUESTION, provider: { replies: [], policy: { consent: false } }, expect: { ...GUIDED_STOCK, providerCalls: 0 } },
  { id: "live.no-budget-left-sends-nothing", says: STOCK_QUESTION, provider: { replies: [], policy: { budgetRemainingCents: 0 } }, expect: { ...GUIDED_STOCK, providerCalls: 0 } },
  { id: "live.spend-refused-sends-nothing", says: RECEIVE_REQUEST, provider: { replies: [], policy: { reserve: false } }, expect: { ...GUIDED_RECEIVE, providerCalls: 0 } },
];
