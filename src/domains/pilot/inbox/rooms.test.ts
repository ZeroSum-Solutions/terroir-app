import { describe, expect, it } from "vitest";

import { CLUB_REPORT_DAYS, type ClubFacts } from "@/domains/pilot/clubs/port";
import { INBOX_COUNT_MAX, INBOX_PAGE, INBOX_VIEWS, inboxCommandSchema, inboxQuerySchema, messageSchema, type Chat } from "./port";
import { isKeptForReport, isRoom, roomMessageSchema, roomState, showsInRoom, wasThere, type Room, type RoomMessage } from "./rooms";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = (n: number) => `2026-12-26T12:00:00.00000${n}Z`;
const ana = { state: "member", memberId: id(2), handle: "ana", displayName: "Ana" } as const;
const message: RoomMessage = { messageId: id(8), mine: false, at: T(1), state: "shown", text: "Hello", wine: null, photos: [], by: ana };
const removed: RoomMessage = { messageId: id(9), mine: true, at: T(2), state: "removed", by: ana };
const room: Room = { chatId: id(7), other: { state: "club", clubId: id(3), name: "Tuesday Tasters" }, state: "open", at: T(1), unread: 2 };

describe("who is in a room", () => {
  const club: ClubFacts = { access: "private", closed: false, hidden: false };
  it("is open for those who are in the club, whatever its access, and for nobody who asked, was invited or was put out", () => {
    for (const access of ["public", "request", "private"] as const) {
      expect((["organiser", "member", "invited", "asked", "none", "removed"] as const).map((place) => roomState({ ...club, access }, place))).toEqual(["open", "open", null, null, null, null]);
    }
  });

  it("can only be read once the club is closed, and is gone for everybody while a moderator hides the club", () => {
    expect([roomState({ ...club, closed: true }, "member"), roomState({ ...club, closed: true }, "none")]).toEqual(["closed", null]);
    for (const closed of [false, true]) expect(roomState({ ...club, closed, hidden: true }, "organiser")).toBeNull();
  });
});

describe("what somebody finds in a room", () => {
  const plain = { mine: false, before: false, blocked: false, muted: false, withdrawn: false };
  it("is what others wrote since they came in, without those a block, a mute or a withdrawn consent takes away", () => {
    expect(showsInRoom(plain)).toBe(true);
    for (const reason of ["before", "blocked", "muted", "withdrawn"] as const) expect(showsInRoom({ ...plain, [reason]: true }), reason).toBe(false);
  });

  it("holds their own messages also without consent, and not those from before they left and came back", () => {
    expect(showsInRoom({ ...plain, mine: true, withdrawn: true })).toBe(true);
    expect(showsInRoom({ ...plain, mine: true, before: true })).toBe(false);
  });
});

describe("who can report a message of a room", () => {
  const now = { from: T(3), to: null, daysAgo: null };
  const earlier = (daysAgo: number) => ({ from: T(1), to: T(2), daysAgo });
  it("is whoever was in the club when it was written", () => {
    expect([T(2), T(3), T(4)].map((at) => wasThere(at, [now]))).toEqual([false, true, true]);
    expect([T(0), T(1), T(2), T(3)].map((at) => wasThere(at, [earlier(0)]))).toEqual([false, true, true, false]);
    expect(wasThere(T(1), [])).toBe(false);
  });

  it("goes on for a while after they are out, and by each stay for itself when they came back", () => {
    expect([CLUB_REPORT_DAYS - 1, CLUB_REPORT_DAYS].map((days) => wasThere(T(1), [earlier(days)]))).toEqual([true, false]);
    expect([T(1), T(3)].map((at) => wasThere(at, [earlier(CLUB_REPORT_DAYS), now]))).toEqual([false, true]);
  });
});

describe("what is kept for a report", () => {
  const plain = { mine: false, stay: "lasts", blocked: false, withdrawn: false, clubHidden: false, afterBlock: false } as const;
  it("is what was taken from somebody who is still in, and nothing that they still find", () => {
    expect(isKeptForReport(plain)).toBe(false);
    for (const reason of ["blocked", "withdrawn", "clubHidden"] as const) expect(isKeptForReport({ ...plain, [reason]: true }), reason).toBe(true);
  });

  it("is everything from a stay that somebody else ended, and nothing from one that they left", () => {
    expect(isKeptForReport({ ...plain, stay: "ended" })).toBe(true);
    expect(isKeptForReport({ ...plain, stay: "left", blocked: true, withdrawn: true, clubHidden: true })).toBe(false);
  });

  it("is never their own, nor what was written after a block, so that nobody can follow when that person writes", () => {
    for (const stay of ["lasts", "ended"] as const) {
      expect(isKeptForReport({ ...plain, stay, blocked: true, mine: true })).toBe(false);
      expect(isKeptForReport({ ...plain, stay, blocked: true, afterBlock: true })).toBe(false);
    }
  });
});

describe("what goes over the line", () => {
  const answers = (view: keyof typeof INBOX_VIEWS, body: object) => INBOX_VIEWS[view].safeParse({ version: 1, accountId: id(1), view, ...body }).success;

  it("names the profile that a message is from", () => {
    const to = { kind: "room", chatId: id(7), from: id(2) };
    const sends = (target: object) => inboxCommandSchema.safeParse({ kind: "send", to: target, text: "Hello", wine: null, photos: [] }).success;
    expect(sends(to)).toBe(true);
    for (const wrong of [{ ...to, from: undefined }, { ...to, kind: "chat" }, { ...to, clubId: id(3) }]) expect(sends(wrong)).toBe(false);
  });

  it("asks for a room by its club", () => {
    expect(inboxQuerySchema.safeParse({ view: "room", clubId: id(3) }).success).toBe(true);
    for (const wrong of [{ view: "room" }, { view: "room", id: id(3) }, { view: "room", clubId: "x" }]) expect(inboxQuerySchema.safeParse(wrong).success).toBe(false);
  });

  it("says who wrote each message, in a room and nowhere else", () => {
    for (const one of [message, removed]) {
      expect(roomMessageSchema.safeParse(one).success).toBe(true);
      expect(messageSchema.safeParse(one).success).toBe(false);
      expect(roomMessageSchema.safeParse({ ...one, by: undefined }).success).toBe(false);
      for (const by of [{ state: "hidden", memberId: id(2) }, { state: "former" }]) expect(roomMessageSchema.safeParse({ ...one, by }).success).toBe(true);
    }
    expect(roomMessageSchema.safeParse({ ...removed, text: "Hello" }).success).toBe(false);
  });

  const pair: Chat = { chatId: id(6), other: ana, state: "open", at: T(1), unread: 2 };
  const plain = { messageId: id(8), mine: false, at: T(1), state: "removed" };

  it("lists rooms between the chats with one person, and never half of each", () => {
    const lists = (...rows: object[]) => answers("chats", { rows, next: null });
    expect(lists({ ...room, last: message }, { ...pair, last: plain }, { ...pair, last: null })).toBe(true);
    expect([isRoom(room), isRoom(pair)]).toEqual([true, false]);
    // An empty room has no row, and nothing in a room waits for a yes.
    for (const wrong of [{ last: plain }, { last: null }, { state: "waiting" }, { state: "request" }, { unread: INBOX_COUNT_MAX + 1 }]) expect(lists({ ...room, last: message, ...wrong })).toBe(false);
    expect(lists({ ...pair, last: message })).toBe(false);
    // Somebody is asked by a person, and never by a club.
    expect([{ ...room, last: message }, { ...pair, last: plain }].map((row) => answers("requests", { rows: [row], next: null }))).toEqual([false, true]);
  });

  it("opens a room that is still empty, and never says who has read what", () => {
    const empty = { me: id(2), chat: room, messages: [], next: null, seenByOther: null };
    expect([empty, { ...empty, messages: [message, removed] }].map((body) => answers("chat", body))).toEqual([true, true]);
    for (const wrong of [{ seenByOther: id(8) }, { messages: [plain] }, { messages: Array(INBOX_PAGE + 1).fill(message) }, { chat: { ...room, members: 12 } }]) expect(answers("chat", { ...empty, ...wrong })).toBe(false);
    // What holds for two people holds as it did.
    const ofTwo = { ...empty, chat: pair, messages: [plain], seenByOther: id(8) };
    expect([ofTwo, { ...ofTwo, messages: [message] }].map((body) => answers("chat", body))).toEqual([true, false]);
  });

  it("gives the room of a club, and no chat with a person in its place", () => {
    expect([room, pair, null].map((given) => answers("room", { me: id(2), room: given }))).toEqual([true, false, false]);
  });
});
