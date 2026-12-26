import { describe, expect, it } from "vitest";

import {
  INBOX_PAGE, INBOX_REFUSALS, INBOX_VIEWS, inboxCommandSchema, inboxQuerySchema, inboxRequestSchema, inboxResultSchema, isInboxRefusal, matchesInboxResult, NOTICE_KINDS,
  type InboxCommand,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T12:00:00.000000Z";
const seen: InboxCommand = { kind: "notices_seen", until: AT };
const accepts = (command: unknown) => inboxCommandSchema.safeParse(command).success;

describe("the command", () => {
  const request = { version: 1 as const, accountId: id(1), operationKey: id(2), command: seen };

  it("takes a time in UTC, and no word about who is asking", () => {
    expect(accepts(seen)).toBe(true);
    for (const until of [undefined, "2026-12-26T12:00:00Z", "2026-12-26T12:00:00.000000+01:00", "now"]) expect(accepts({ ...seen, until })).toBe(false);
    expect(accepts({ ...seen, memberId: id(5) })).toBe(false);
    expect(inboxRequestSchema.safeParse(request).success).toBe(true);
    for (const wrong of [{ actorId: id(3) }, { accountId: undefined }, { operationKey: undefined }]) expect(inboxRequestSchema.safeParse({ ...request, ...wrong }).success).toBe(false);
  });

  it("has an answer that proves the request it belongs to, and no other", () => {
    for (const outcome of ["done", "unchanged"]) {
      const result = inboxResultSchema.parse({ version: 1, operationKey: id(2), replayed: false, kind: "notices_seen", outcome });
      expect(matchesInboxResult(request, result)).toBe(true);
      expect(matchesInboxResult({ ...request, operationKey: id(3) }, result)).toBe(false);
    }
  });
});

describe("what a reader is told", () => {
  const other = { state: "member", memberId: id(5), handle: "vera_01", displayName: "Vera" };

  it("is asked for by view, and answered for a named account", () => {
    for (const after of [undefined, "a cursor"]) expect(inboxQuerySchema.safeParse({ view: "notices", after }).success).toBe(true);
    expect(inboxQuerySchema.safeParse({ view: "notices", accountId: id(1) }).success).toBe(false);
    const answer = { version: 1, accountId: id(1), view: "notices", rows: [], next: null };
    expect(INBOX_VIEWS.notices.safeParse(answer).success).toBe(true);
    const row = { noticeId: id(9), kind: "followed", by: other, aboutId: null, opensId: null, at: AT, isNew: true };
    const rows = (count: number) => INBOX_VIEWS.notices.safeParse({ ...answer, rows: Array(count).fill(row) }).success;
    expect([rows(INBOX_PAGE), rows(INBOX_PAGE + 1)]).toEqual([true, false]);
    expect(INBOX_VIEWS.notices.safeParse({ ...answer, accountId: undefined }).success).toBe(false);
  });

  it("names a person in a notice only where the kind does, and gives ids where the kind has them", () => {
    const parse = (notice: object) => INBOX_VIEWS.notices.safeParse({
      version: 1, accountId: id(1), view: "notices", next: null, rows: [{ noticeId: id(9), by: null, aboutId: id(6), opensId: id(6), at: AT, isNew: true, ...notice }],
    }).success;
    expect(parse({ kind: "post_liked", by: other })).toBe(true);
    expect(parse({ kind: "post_liked" })).toBe(false);
    expect(parse({ kind: "post_liked", by: { state: "hidden", memberId: id(5) } })).toBe(false);
    expect(parse({ kind: "followed", by: other, aboutId: null, opensId: null })).toBe(true);
    // Each id by itself, where the kind has none and where it has both.
    for (const ids of [{}, { aboutId: null }, { opensId: null }]) expect(parse({ kind: "followed", by: other, ...ids })).toBe(false);
    for (const ids of [{ aboutId: null }, { opensId: null }]) expect(parse({ kind: "post_liked", by: other, ...ids })).toBe(false);
    expect(parse({ kind: "offer_received" })).toBe(true);
    expect(parse({ kind: "offer_received", by: other })).toBe(false);
    expect(parse({ kind: "offer_received", words: "I offer 40" })).toBe(false);
    // Written out, because a slip in the table would tell the reader who it was.
    const named = Object.entries(NOTICE_KINDS).filter(([, { by }]) => by === "named").map(([kind]) => kind);
    expect(named).toEqual(["followed", "follow_asked", "follow_accepted", "post_commented", "comment_replied", "post_liked", "comment_liked"]);
    for (const { by, again, about, opens } of Object.values(NOTICE_KINDS)) {
      expect((about === null) === (opens === null)).toBe(true);
      // Where a person can give it again and again, it is not new each time.
      if (again === "always") expect(by).toBe("nobody");
    }
  });

  it("has plain words for every refusal, and none that tells of a block", () => {
    for (const [code, { status, message: words }] of Object.entries(INBOX_REFUSALS)) {
      expect(isInboxRefusal(code)).toBe(true);
      expect(status).toBeGreaterThanOrEqual(400);
      expect(words).toMatch(/^[A-Z].*\.$/);
      expect(words.toLowerCase()).not.toContain("block");
    }
    expect(isInboxRefusal("toString")).toBe(false);
    expect(Object.keys(INBOX_REFUSALS)).toEqual(["SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "ACCOUNT_CHANGED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "INBOX_REQUEST_INVALID"]);
  });
});
