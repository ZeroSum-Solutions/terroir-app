import { describe, expect, it } from "vitest";

import { proposalView } from "../proposal-view.test-helper";
import {
  CHAT_QUESTION_LIMIT, FAILED_TURN, HISTORY_TEXT_LIMIT, HISTORY_TURN_LIMIT, REPLY_TEXT_LIMIT, STALE_PENDING_MS, chatQuestion, decideAdmission, historyFromTurns, requestHash,
  turnCompletion, type AdmissionInput, type StoredTurn,
} from "./conversation-state";
import { READ_NOTICES, uncountedNotice } from "./read-labels";

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const NOW = 1_000_000;
const at = (input: Partial<AdmissionInput>): AdmissionInput =>
  ({ lastTurn: 3, turn: 4, requestHash: HASH, stored: null, now: NOW, ...input });
const stored = (status: "pending" | "answered" | "failed", requestHash = HASH, admittedAt = NOW) => ({ requestHash, status, admittedAt });

/** The rows supabase/tests/agent_conversation_state.test.sql mirrors, in the same order. */
describe("decideAdmission", () => {
  it.each([
    ["turn 1 of a new conversation", at({ lastTurn: 0, turn: 1 }), { outcome: "admitted", readmitted: false }],
    ["the next turn", at({}), { outcome: "admitted", readmitted: false }],
    ["a turn after the next one", at({ turn: 5 }), { outcome: "skipped" }],
    ["a far later turn", at({ turn: 40 }), { outcome: "skipped" }],
    ["the last turn, same request, answered", at({ turn: 3, stored: stored("answered") }), { outcome: "replay" }],
    ["the last turn, same request, failed", at({ turn: 3, stored: stored("failed") }), { outcome: "replay" }],
    ["the last turn, same request, still pending", at({ turn: 3, stored: stored("pending") }), { outcome: "in_progress" }],
    ["a pending turn just under the window", at({ turn: 3, stored: stored("pending", HASH, NOW - STALE_PENDING_MS + 1) }), { outcome: "in_progress" }],
    ["a pending turn at the window", at({ turn: 3, stored: stored("pending", HASH, NOW - STALE_PENDING_MS) }), { outcome: "admitted", readmitted: true }],
    ["the last turn, another request", at({ turn: 3, stored: stored("answered", OTHER) }), { outcome: "changed" }],
    ["a pending turn, another request, after the window", at({ turn: 3, stored: stored("pending", OTHER, 0) }), { outcome: "changed" }],
    ["an earlier turn, same request", at({ turn: 1, stored: stored("answered") }), { outcome: "replay" }],
    ["an earlier turn, another request", at({ turn: 1, stored: stored("answered", OTHER) }), { outcome: "changed" }],
    ["an earlier turn that is not stored", at({ turn: 2, stored: null }), { outcome: "stale" }],
  ])("%s", (_label, input, expected) => {
    expect(decideAdmission(input)).toEqual(expected);
  });
});

describe("chatQuestion", () => {
  it("keeps a short question on one line", () => {
    expect(chatQuestion("  What is\n in  stock? ")).toBe("What is in stock?");
    expect(chatQuestion("x".repeat(CHAT_QUESTION_LIMIT))).toBe("x".repeat(CHAT_QUESTION_LIMIT));
  });

  it("cuts a long one by whole characters and marks the cut", () => {
    const cut = chatQuestion("\u{1F377}".repeat(200));
    expect(Array.from(cut)).toHaveLength(CHAT_QUESTION_LIMIT);
    expect(cut).toBe(`${"\u{1F377}".repeat(CHAT_QUESTION_LIMIT - 1)}…`);
  });
});

describe("requestHash", () => {
  const base = { turn: 2, message: "Receive six bottles.", screen: { route: "/pilot/stock" } };

  it("is 64 lowercase hex characters and stable", async () => {
    const hash = await requestHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await requestHash({ screen: { route: "/pilot/stock" }, message: "Receive six bottles.", turn: 2 })).toBe(hash);
  });

  it.each([
    ["the turn", { ...base, turn: 3 }],
    ["the message", { ...base, message: "Receive seven bottles." }],
    ["the route", { ...base, screen: { route: "/pilot/today" } }],
    ["the entity", { ...base, screen: { route: "/pilot/stock", entity: { kind: "bottle", id: "5a000000-0000-4000-8000-000000000001" } } }],
  ])("changes with %s", async (_label, changed) => {
    expect(await requestHash(changed)).not.toBe(await requestHash(base));
  });

  it("does not let a message absorb the route", async () => {
    const joined = await requestHash({ ...base, message: "a", screen: { route: "/b" } });
    expect(await requestHash({ ...base, message: "a/b", screen: { route: "/" } })).not.toBe(joined);
  });
});

const turn = (n: number, overrides: Partial<StoredTurn> = {}): StoredTurn => ({
  turn: n, status: "answered", personText: `question ${n}`, replyText: `answer ${n}`, resultKind: "answer", proposalId: null, ...overrides,
});

describe("historyFromTurns", () => {
  it("replays answered turns before the current one, oldest first, as user and assistant text", () => {
    expect(historyFromTurns([turn(2), turn(1), turn(3)], 3)).toEqual([
      { role: "user", text: "question 1" }, { role: "assistant", text: "answer 1" },
      { role: "user", text: "question 2" }, { role: "assistant", text: "answer 2" },
    ]);
  });

  it("leaves out pending and failed turns", () => {
    const turns = [turn(1, { status: "failed", replyText: "The assistant is temporarily unavailable.", resultKind: "failed" }),
      turn(2, { status: "pending", replyText: null, resultKind: null }), turn(3)];
    expect(historyFromTurns(turns, 4).map((entry) => entry.text)).toEqual(["question 3", "answer 3"]);
  });

  it("marks the reply that unanswered turns came after with what was said, and nothing else", () => {
    const failed = turn(2, { status: "failed", replyText: null, resultKind: "failed" });
    expect(historyFromTurns([turn(1), failed, turn(4)], 6)).toEqual([
      { role: "user", text: "question 1" }, { role: "assistant", text: "answer 1", unanswered: ["question 2", ""] },
      { role: "user", text: "question 4" }, { role: "assistant", text: "answer 4", unanswered: [""] },
    ]);
  });

  it("keeps the newest turns inside the 20-entry cap", () => {
    const turns = Array.from({ length: 30 }, (_, index) => turn(index + 1));
    const history = historyFromTurns(turns, 31);
    expect(history).toHaveLength(HISTORY_TURN_LIMIT * 2);
    expect(history.length).toBeLessThanOrEqual(20);
    expect(history[0]).toEqual({ role: "user", text: "question 21" });
    expect(history.at(-1)).toEqual({ role: "assistant", text: "answer 30" });
  });

  it("gives the model a labelled answer's words only, and leaves a reply that only looks labelled alone", () => {
    const labelled = `answer 1\n\n${READ_NOTICES.emptyCovered} ${READ_NOTICES.cut} ${uncountedNotice(3)}`;
    const lookalike = "answer 2\n\nThe lookup ran and found no matching wine.";
    const history = historyFromTurns([turn(1, { replyText: labelled }), turn(2, { replyText: lookalike })], 3);
    expect(history.filter((entry) => entry.role === "assistant").map((entry) => entry.text)).toEqual(["answer 1", lookalike]);
  });

  it("takes the label off before clipping, so a long answer keeps its words up to the limit", () => {
    const words = "w".repeat(HISTORY_TEXT_LIMIT + 10);
    const [, assistant] = historyFromTurns([turn(1, { replyText: `${words}\n\n${READ_NOTICES.no_read}` })], 2);
    expect(assistant.text).toBe("w".repeat(HISTORY_TEXT_LIMIT));
    const short = "w".repeat(HISTORY_TEXT_LIMIT - 5);
    const [, kept] = historyFromTurns([turn(1, { replyText: `${short}\n\n${READ_NOTICES.no_read}` })], 2);
    expect(kept.text).toBe(short);
  });

  it("clips each text to the former per-entry limit by code point", () => {
    const long = "\u{1F377}".repeat(HISTORY_TEXT_LIMIT + 5);
    const [user, assistant] = historyFromTurns([turn(1, { personText: long, replyText: long })], 2);
    expect(Array.from(user.text)).toHaveLength(HISTORY_TEXT_LIMIT);
    expect(Array.from(assistant.text)).toHaveLength(HISTORY_TEXT_LIMIT);
  });
});

describe("turnCompletion", () => {
  const answer = { kind: "answer" as const, text: "Six on hand.", grounded: true, evidence: [], evidenceTrimmed: false, refusals: [] };

  it("stores an answer and a refusal as answered, with their kind", () => {
    expect(turnCompletion(answer, "Six on hand.")).toEqual({ status: "answered", replyText: "Six on hand.", resultKind: "answer", proposalId: null });
    expect(turnCompletion({ kind: "refused", reason: "capability_missing" }, "Not assigned."))
      .toEqual({ status: "answered", replyText: "Not assigned.", resultKind: "refused", proposalId: null });
  });

  it("stores a proposal with the proposal id, and nothing else from the proposal", () => {
    const proposal = proposalView({ id: "a1000000-0000-4000-8000-000000000001" });
    expect(turnCompletion({ kind: "proposal", proposal, text: "Proposed." }, "Proposed."))
      .toEqual({ status: "answered", replyText: "Proposed.", resultKind: "proposal", proposalId: proposal.id });
  });

  it("stores a turn failure as failed, kind failed", () => {
    expect(turnCompletion({ kind: "failed", reason: "model_unavailable" }, "Try again."))
      .toEqual({ status: "failed", replyText: "Try again.", resultKind: "failed", proposalId: null });
  });

  it("keeps reply text for every answered turn and clips it by code point", () => {
    expect(turnCompletion(answer, "  ").replyText).toBe("No reply text.");
    expect(turnCompletion({ kind: "failed", reason: "model_unavailable" }, "").replyText).toBeNull();
    expect(Array.from(turnCompletion(answer, "\u{1F377}".repeat(REPLY_TEXT_LIMIT + 3)).replyText!)).toHaveLength(REPLY_TEXT_LIMIT);
  });

  it("closes a turn that ended outside the model loop as failed with nothing recorded", () => {
    expect(FAILED_TURN).toEqual({ status: "failed", replyText: null, resultKind: null, proposalId: null });
  });
});
