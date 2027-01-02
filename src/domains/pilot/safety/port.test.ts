import { describe, expect, it } from "vitest";

import {
  HOURLY_ALLOWANCES, ITEM_KINDS, matchesSafetyResult, REASONS, REPORTABLE_KINDS, SAFETY_REFUSALS, SAFETY_VIEWS, safetyCommandSchema,
  safetyRequestSchema, safetyResultSchema, safetyViewAnswerSchema, type SafetyCommand,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T12:00:00.000000Z";
const post = { kind: "post", id: uuid(7) } as const;
const report = { kind: "report", item: post, reason: "spam", note: null } as const;
const decide = {
  kind: "decide", item: post, decision: { action: "hide", rule: "spam" }, note: "Sells the same link in ten posts.", seen: { reports: 3, decisions: 0, suspensions: 0 },
} as const;
const accepts = (command: unknown) => safetyCommandSchema.safeParse(command).success;

describe("commands", () => {
  it("takes the four person commands, a report and every decision", () => {
    for (const kind of ["block", "unblock", "mute", "unmute"]) expect(accepts({ kind, memberId: uuid(1) })).toBe(true);
    expect(accepts(report)).toBe(true);
    for (const decision of [
      { action: "dismiss" }, { action: "hide", rule: "hate" }, { action: "restore" }, { action: "warn", rule: "hate" },
      { action: "suspend", rule: "hate", days: 7 }, { action: "suspend", rule: "hate", days: null }, { action: "lift" },
    ]) expect(accepts({ ...decide, decision })).toBe(true);
  });

  it("refuses a decision without a rule, a length or a reason in words", () => {
    expect(accepts({ ...decide, decision: { action: "hide" } })).toBe(false);
    expect(accepts({ ...decide, decision: { action: "suspend", rule: "hate" } })).toBe(false);
    expect(accepts({ ...decide, decision: { action: "suspend", rule: "hate", days: 9999 } })).toBe(false);
    expect(accepts({ ...decide, note: "  " })).toBe(false);
    expect(accepts({ ...decide, note: null })).toBe(false);
    expect(accepts({ ...decide, seen: { reports: 0, decisions: 0, suspensions: 0 } })).toBe(false);
  });

  it("refuses a report of an unknown or private kind, and copied content from the caller", () => {
    for (const kind of ["photo", "storage_unit", "person", "Post", ""]) expect(accepts({ ...report, item: { ...post, kind } })).toBe(false);
    expect(accepts({ ...report, text: "what they wrote" })).toBe(false);
  });

  it("asks for words when the reason is something else", () => {
    expect(accepts({ ...report, reason: "other" })).toBe(false);
    expect(accepts({ ...report, reason: "other", note: "They post my address." })).toBe(true);
  });

  it("keeps line breaks in a note and refuses other control characters and broken text", () => {
    expect(safetyCommandSchema.parse({ ...report, note: "  One.\nTwo. " })).toMatchObject({ note: "One.\nTwo." });
    for (const note of ["a\u0000b", "a\u001bb", "a\ud800b", "x".repeat(1001)]) expect(accepts({ ...report, note })).toBe(false);
  });

  it("refuses an extra field, so no caller can name who is acting", () => {
    const request = { version: 1, accountId: uuid(1), operationKey: uuid(2), command: report };
    expect(safetyRequestSchema.safeParse(request).success).toBe(true);
    expect(safetyRequestSchema.safeParse({ ...request, actorId: uuid(3) }).success).toBe(false);
    expect(accepts({ kind: "block", memberId: uuid(1), actorId: uuid(3) })).toBe(false);
  });
});

describe("results", () => {
  const request = (command: SafetyCommand) => ({ version: 1 as const, accountId: uuid(1), operationKey: uuid(2), command });
  const answered = { version: 1, operationKey: uuid(2), replayed: false };
  const blocked = safetyResultSchema.parse({ ...answered, kind: "block", memberId: uuid(5), outcome: "done" });
  const reported = safetyResultSchema.parse({ ...answered, kind: "report", item: post, reportId: uuid(8), outcome: "unchanged" });
  const decided = safetyResultSchema.parse({ ...answered, kind: "decide", item: post, action: "hide", decisionId: uuid(9) });

  it("proves only the request it answers", () => {
    expect(matchesSafetyResult(request({ kind: "block", memberId: uuid(5) }), blocked)).toBe(true);
    expect(matchesSafetyResult(request({ kind: "block", memberId: uuid(6) }), blocked)).toBe(false);
    expect(matchesSafetyResult(request({ kind: "unblock", memberId: uuid(5) }), blocked)).toBe(false);
    expect(matchesSafetyResult({ ...request({ kind: "block", memberId: uuid(5) }), operationKey: uuid(3) }, blocked)).toBe(false);
    expect(matchesSafetyResult(request(report), reported)).toBe(true);
    expect(matchesSafetyResult(request({ ...report, item: { ...post, id: uuid(1) } }), reported)).toBe(false);
    expect(matchesSafetyResult(request({ ...report, item: { ...post, kind: "comment" } }), reported)).toBe(false);
    expect(matchesSafetyResult(request(decide), decided)).toBe(true);
    expect(matchesSafetyResult(request({ ...decide, decision: { action: "dismiss" } }), decided)).toBe(false);
  });
});

describe("what a person is told", () => {
  it("never tells the person concerned about a dismissed report, or who reported and why", () => {
    const notice = { decisionId: uuid(1), action: "hide", kind: "post", madeAt: AT, rule: "spam", until: null, at: AT };
    const parse = (row: object) => SAFETY_VIEWS.notices.safeParse({ rows: [row], next: null }).success;
    expect(parse(notice)).toBe(true);
    expect(parse({ ...notice, action: "dismiss" })).toBe(false);
    expect(parse({ ...notice, note: "Reported by a friend." })).toBe(false);
  });

  it("never shows the item, or who made it, in a person's own reports", () => {
    const row = { reportId: uuid(1), kind: "post", reason: "spam", note: null, at: AT, outcome: "waiting", decidedAt: null };
    const parse = (extra: object) => SAFETY_VIEWS.reports.safeParse({ rows: [{ ...row, ...extra }], next: null }).success;
    expect(parse({})).toBe(true);
    for (const extra of [{ item: post }, { text: "gone" }, { about: uuid(5) }]) expect(parse(extra)).toBe(false);
  });

  it("shows a moderator the reported item, never who reported it, and opens a case with an odd stored note", () => {
    const row = { reportId: uuid(1), reason: "hate", note: "a\u001bb", at: AT, open: true };
    const read = {
      item: post, itemState: "deleted", about: null, openReports: 1, reasons: [{ reason: "hate", count: 1 }], firstAt: AT, lastAt: AT,
      seen: { reports: 1, decisions: 0, suspensions: 0 }, suspensions: [], actions: ["dismiss"],
      copies: [{ at: AT, text: "", photoIds: [uuid(4)] }], reports: { rows: [row], next: null }, decisions: [],
    };
    const parse = (value: object) => SAFETY_VIEWS.case.safeParse(value).success;
    expect(parse(read)).toBe(true);
    // Until somebody can post as a page, the database says nothing of it.
    expect(SAFETY_VIEWS.case.parse(read).writtenAs).toBeNull();
    const writtenAs = { pageId: uuid(6), name: "Example Estate" };
    expect([parse({ ...read, writtenAs }), parse({ ...read, writtenAs: { ...writtenAs, by: uuid(5) } })]).toEqual([true, false]);
    expect(parse({ ...read, reports: { rows: [{ ...row, by: uuid(5) }], next: null } })).toBe(false);
    expect(parse({ ...read, conversation: [] })).toBe(false);
  });

  it("names the account a read was made for", () => {
    const answer = { version: 1, accountId: uuid(1), view: "relation", body: { memberId: uuid(5), blocked: true, muted: false } };
    expect(safetyViewAnswerSchema("relation").safeParse(answer).success).toBe(true);
    expect(safetyViewAnswerSchema("standing").safeParse(answer).success).toBe(false);
    expect(safetyViewAnswerSchema("relation").safeParse({ ...answer, body: { ...answer.body, blockedYou: true } }).success).toBe(false);
  });

  it("has plain words for every kind, reason and refusal", () => {
    for (const text of [...Object.values(ITEM_KINDS), ...Object.values(REASONS)]) expect(text.trim()).not.toBe("");
    for (const { status, message } of Object.values(SAFETY_REFUSALS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(message).toMatch(/^[A-Z].*\.$/);
      expect(message.toLowerCase()).not.toContain("block");
    }
  });

  it("can report every kind but a private one, and limits the five actions of this lane", () => {
    expect(Object.keys(ITEM_KINDS).filter((kind) => !(REPORTABLE_KINDS as string[]).includes(kind))).toEqual(["storage_unit"]);
    expect(Object.keys(HOURLY_ALLOWANCES)).toEqual(["follow", "answer_follow", "profile", "report", "moderate"]);
  });
});
