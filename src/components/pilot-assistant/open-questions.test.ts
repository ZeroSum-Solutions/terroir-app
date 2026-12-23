import { describe, expect, it } from "vitest";

import { mayBeTaken, unanswered, type OpenQuestion } from "./open-questions";
import type { TurnAttempt } from "./turn-attempt";

describe("mayBeTaken", () => {
  it("knows a question refused for load was not taken, so asking it again is safe", () => {
    expect(mayBeTaken({ kind: "unavailable", status: 429, message: "Wait 5 seconds, then ask again." })).toBe(false);
    expect(mayBeTaken({ kind: "conflict", status: 400, message: "Check the message details." })).toBe(false);
    expect(mayBeTaken({ kind: "unavailable", status: 503, message: "Not available." })).toBe(true);
    expect(mayBeTaken({ kind: "unavailable", message: "Offline." })).toBe(true);
  });
});

describe("unanswered", () => {
  const attempt: TurnAttempt = { kind: "turn", turn: 2, message: "Which bottles are open?", conversationId: "here", screen: { route: "/pilot/today" }, about: null, removed: null };
  const question = (over: Partial<OpenQuestion> = {}): OpenQuestion => ({ attempt, sentAt: 0, unsure: true, held: false, ...over });

  it("holds a question that Retry or Check again still keeps", () => {
    expect(unanswered([], "here", [], attempt)).toBe(true);
    expect(unanswered([], "here", [], { kind: "check", attempt, sentAt: 0 })).toBe(true);
  });
  it("holds one the server may have, and one it never finished in the chat on screen", () => {
    expect(unanswered([question()], "here", [], { kind: "reload", target: { id: "here" } })).toBe(true);
    expect(unanswered([question({ held: true })], "here", [{ turn: 2, pending: true }], null)).toBe(true);
  });
  it("lets go when only a chat failed to load, when the question was never taken, when it has been answered, or when another chat holds it", () => {
    expect(unanswered([], "here", [], { kind: "reload", target: { id: "here" } })).toBe(false);
    expect(unanswered([question({ unsure: false })], "here", [], null)).toBe(false);
    expect(unanswered([question({ held: true })], "here", [{ turn: 2 }], null)).toBe(false);
    expect(unanswered([question({ held: true })], "elsewhere", [{ turn: 2, pending: true }], null)).toBe(false);
  });
  it("lets go of one that was left in its chat or not found, which stays kept there", () => {
    expect(unanswered([question({ left: true })], "elsewhere", [], null)).toBe(false);
    expect(unanswered([question({ missing: true })], "elsewhere", [], null)).toBe(false);
  });
});
