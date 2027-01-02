import { describe, expect, it } from "vitest";

import { MEDIA_MAX_PER_ITEM } from "@/domains/pilot/media/port";
import {
  chatState, INBOX_REFUSALS, INBOX_VIEWS, inboxCommandSchema, inboxQuerySchema, inboxRequestSchema, inboxResultSchema, isInboxRefusal,
  matchesInboxResult, MESSAGE_MAX, MESSAGE_PHOTOS_MAX, messageSchema, messageTextSchema, nextMessage, NOTICE_KINDS, provesNothingDone,
  type ChatFacts, type InboxCommand, type Side,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T12:00:00.000000Z";
const photo = (n: number) => ({ mediaId: id(n), description: null });
const send: Extract<InboxCommand, { kind: "send" }> = { kind: "send", to: { kind: "member", memberId: id(5), from: id(4) }, text: "Hello", wine: null, photos: [] };
const COMMANDS: InboxCommand[] = [
  send, { kind: "accept", chatId: id(7) }, { kind: "leave", chatId: id(7), onlyRequest: false }, { kind: "delete", messageId: id(8) },
  { kind: "seen", chatId: id(7), messageId: id(8) }, { kind: "notices_seen", until: AT },
];
const accepts = (command: unknown) => inboxCommandSchema.safeParse(command).success;

describe("commands", () => {
  it("has an example of every command, and refuses one with a field missing or unknown", () => {
    expect(COMMANDS.map(({ kind }) => kind)).toEqual(["send", "accept", "leave", "delete", "seen", "notices_seen"]);
    for (const command of COMMANDS) {
      expect(accepts(command), command.kind).toBe(true);
      for (const missing of Object.keys(command)) expect(accepts({ ...command, [missing]: undefined }), `${command.kind} ${missing}`).toBe(false);
      for (const extra of ["actorId", "from", "senderId"]) expect(accepts({ ...command, [extra]: id(9) }), extra).toBe(false);
    }
    const request = { version: 1, accountId: id(1), operationKey: id(2), command: send };
    expect(inboxRequestSchema.safeParse(request).success).toBe(true);
    expect(inboxRequestSchema.safeParse({ ...request, actorId: id(3) }).success).toBe(false);
  });

  it("sends words, a wine or a photo, and never nothing", () => {
    const wine = { wineId: id(3), editionId: null };
    expect(accepts({ ...send, text: null })).toBe(false);
    for (const something of [{ wine }, { photos: [photo(1)] }, { wine, photos: [photo(1)] }]) expect(accepts({ ...send, text: null, ...something })).toBe(true);
    // The wine is an id. A name typed by the sender would be a wine that nobody can check.
    expect(accepts({ ...send, wine: { ...wine, name: "Clos Exemple" } })).toBe(false);
  });

  it("takes a few different photos, by id", () => {
    const some = (count: number) => Array.from({ length: count }, (_, index) => photo(index));
    expect(MESSAGE_PHOTOS_MAX).toBeLessThanOrEqual(MEDIA_MAX_PER_ITEM);
    expect(accepts({ ...send, photos: some(MESSAGE_PHOTOS_MAX) })).toBe(true);
    expect(accepts({ ...send, photos: some(MESSAGE_PHOTOS_MAX + 1) })).toBe(false);
    expect(accepts({ ...send, photos: [photo(1), photo(1)] })).toBe(false);
  });

  it("goes to a person, a chat, the room of a club or a producer's page, or from one, and to nothing else", () => {
    for (const to of [{ kind: "chat", chatId: id(7) }, ...["room", "as_page"].map((kind) => ({ kind, chatId: id(7), from: id(4) })), { kind: "page", pageId: id(3), from: id(4) }]) expect(accepts({ ...send, to })).toBe(true);
    for (const to of [{ kind: "member", memberId: id(5) }, { kind: "producer_page", pageId: id(7) }, { kind: "page", pageId: id(3) }, { kind: "member", chatId: id(7) }, { kind: "chat", chatId: id(7), memberId: id(5) }]) {
      expect(accepts({ ...send, to })).toBe(false);
    }
  });

  it("trims words, keeps line breaks, and refuses control characters, broken text and too many", () => {
    expect(messageTextSchema.parse("  One.\nTwo. ")).toBe("One.\nTwo.");
    for (const text of ["", " \n ", "a\u0000b", "a\u001bb", "a\u0085b", "a\ud800b", "x".repeat(MESSAGE_MAX + 1)]) expect(messageTextSchema.safeParse(text).success).toBe(false);
    expect(messageTextSchema.safeParse("x".repeat(MESSAGE_MAX)).success).toBe(true);
  });
});

describe("results", () => {
  const answered = { version: 1, operationKey: id(2), replayed: false };
  const request = (command: InboxCommand, operationKey = id(2)) => ({ version: 1 as const, accountId: id(1), operationKey, command });
  const RESULTS = [
    { ...answered, kind: "send", chatId: id(7), messageId: id(8), at: AT, state: "open" }, { ...answered, kind: "accept", chatId: id(7), outcome: "done" },
    { ...answered, kind: "leave", chatId: id(7), outcome: "done" }, { ...answered, kind: "delete", messageId: id(8), outcome: "done" },
    { ...answered, kind: "seen", chatId: id(7), outcome: "done" }, { ...answered, kind: "notices_seen", outcome: "unchanged" },
  ].map((result) => inboxResultSchema.parse(result));

  it("proves the request it answers, and no other", () => {
    COMMANDS.forEach((command, asked) => RESULTS.forEach((result, given) => {
      expect(matchesInboxResult(request(command), result), `${command.kind} ${result.kind}`).toBe(asked === given);
      expect(matchesInboxResult(request(command, id(3)), result)).toBe(false);
    }));
    for (const [chatId, proves] of [[id(7), true], [id(6), false]] as const) {
      expect(matchesInboxResult(request({ ...send, to: { kind: "chat", chatId } }), RESULTS[0])).toBe(proves);
      for (const kind of ["room", "as_page"] as const) expect(matchesInboxResult(request({ ...send, to: { kind, chatId, from: id(4) } }), RESULTS[0])).toBe(proves);
    }
    // Who writes to a page doesn't know the chat yet.
    expect(matchesInboxResult(request({ ...send, to: { kind: "page", pageId: id(3), from: id(4) } }), RESULTS[0])).toBe(true);
    expect(matchesInboxResult(request({ kind: "accept", chatId: id(6) }), RESULTS[1])).toBe(false);
    expect(matchesInboxResult(request({ kind: "delete", messageId: id(6) }), RESULTS[3])).toBe(false);
  });
});

describe("what a reader is told", () => {
  const other = { state: "member", memberId: id(5), handle: "vera_01", displayName: "Vera" };
  const message = { state: "shown", messageId: id(8), mine: false, at: AT, text: "Hello", wine: null, photos: [] };
  const chat = { chatId: id(7), other, state: "open", at: AT, unread: 1 };

  it("opens a chat with an odd stored text, and never says why a message was removed", () => {
    expect(messageSchema.safeParse({ ...message, text: "a\u001bb" }).success).toBe(true);
    const removed = { state: "removed", messageId: id(8), mine: false, at: AT };
    expect(messageSchema.safeParse(removed).success).toBe(true);
    for (const extra of [{ text: "Hello" }, { by: "moderator" }, { photos: [] }]) expect(messageSchema.safeParse({ ...removed, ...extra }).success).toBe(false);
  });

  it("has no word for a request that was turned down", () => {
    const row = { ...chat, last: message };
    const parse = (state: string) => INBOX_VIEWS.chats.safeParse({ version: 1, accountId: id(1), view: "chats", rows: [{ ...row, state }], next: null }).success;
    expect(["open", "waiting", "request", "closed"].every(parse)).toBe(true);
    expect(["refused", "declined", "blocked", "left"].some(parse)).toBe(false);
  });

  it("asks for exactly the views it answers, each for a named account", () => {
    const queries = { counts: {}, chats: {}, requests: {}, chat: { id: id(7) }, with: { id: id(5) }, room: { clubId: id(3) }, with_page: { pageId: id(3) }, page_chats: { pageId: id(3) }, received: {}, notices: {}, records: {} };
    expect(Object.keys(queries).sort()).toEqual(Object.keys(INBOX_VIEWS).sort());
    for (const [view, rest] of Object.entries(queries)) {
      expect(inboxQuerySchema.safeParse({ view, ...rest }).success, view).toBe(true);
      expect(inboxQuerySchema.safeParse({ view, ...rest, accountId: id(1) }).success, view).toBe(false);
    }
    const counts = { version: 1, accountId: id(1), view: "counts", me: id(2), chats: 1, requests: 0, notices: 100 };
    expect(INBOX_VIEWS.counts.safeParse(counts).success).toBe(true);
    expect(INBOX_VIEWS.counts.safeParse({ ...counts, accountId: undefined }).success).toBe(false);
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
  });

  it("knows which refusals leave an earlier try unknown", () => {
    const unknown = Object.keys(INBOX_REFUSALS).filter((code) => isInboxRefusal(code) && !provesNothingDone(code));
    expect(unknown).toEqual(["SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "ACCOUNT_CHANGED", "PEOPLE_NOT_JOINED", "INBOX_PROFILE_CHANGED"]);
    // So none of these may say that nothing was sent.
    for (const code of unknown) expect(isInboxRefusal(code) && INBOX_REFUSALS[code].message).not.toMatch(/nothing/i);
  });
});

describe("the rules of a chat", () => {
  const yes: Side = { joined: true, left: false }, gone: Side = { joined: true, left: true };
  const asked: Side = { joined: false, left: false }, no: Side = { joined: false, left: true };
  const state = (mine: Side, other: Side, more: Partial<ChatFacts> = {}) => chatState({ mine, other, blocked: false, unreachable: false, ...more });

  /** Every pair of sides that can happen. The one who wrote first has always said yes. */
  it.each<[string, Side, Side, ReturnType<typeof chatState>, ReturnType<typeof nextMessage>, ReturnType<typeof nextMessage>]>([
    ["both said yes", yes, yes, "open", "same_chat", "same_chat"],
    ["I wait for an answer", yes, asked, "waiting", "wait", "wait"],
    ["they said no", yes, no, "waiting", "wait", "wait"],
    ["they left", yes, gone, "closed", "new_request", "new_request"],
    ["they ask me", asked, yes, "request", "same_chat", "same_chat"],
    ["they took their request away", asked, gone, null, "new_request", "new_request"],
    ["I said no", no, yes, null, "same_chat", "same_chat"],
    ["I said no and they left", no, gone, null, "new_request", "new_request"],
    ["I left", gone, yes, null, "new_request", "new_chat"],
    ["I took my request away", gone, asked, null, "new_request", "new_request"],
    ["I took my request away and they said no", gone, no, null, "new_request", "new_request"],
    ["both left", gone, gone, null, "new_request", "new_request"],
  ])("%s", (_when, mine, other, expected, next, nextToFollower) => {
    expect(state(mine, other)).toBe(expected);
    expect(nextMessage({ mine, other, takenBack: false }, false)).toBe(next);
    expect(nextMessage({ mine, other, takenBack: false }, true)).toBe(nextToFollower);
    // Somebody who took their first message back may write another first one. Nothing else changes with it.
    for (const follows of [true, false]) expect(nextMessage({ mine, other, takenBack: true }, follows)).toBe(next === "wait" ? "same_request" : follows ? nextToFollower : next);
    // A block hides every chat from both.
    expect(state(mine, other, { blocked: true })).toBeNull();
  });

  it("looks the same to the one who wrote, whether the other has not answered or said no", () => {
    for (const more of [{}, { unreachable: true }, { blocked: true }]) expect(state(yes, no, more)).toBe(state(yes, asked, more));
    for (const mine of [yes, gone]) for (const follows of [true, false]) for (const takenBack of [true, false]) {
      expect(nextMessage({ mine, other: no, takenBack }, follows)).toBe(nextMessage({ mine, other: asked, takenBack }, follows));
    }
  });

  it("starts as a request, unless that person follows the writer", () => {
    expect(nextMessage(null, false)).toBe("new_request");
    expect(nextMessage(null, true)).toBe("new_chat");
  });

  it("closes a chat with somebody who can't be reached, and drops their request", () => {
    for (const other of [yes, asked, no, gone]) expect(state(yes, other, { unreachable: true })).toBe("closed");
    expect(state(asked, yes, { unreachable: true })).toBeNull();
  });
});
