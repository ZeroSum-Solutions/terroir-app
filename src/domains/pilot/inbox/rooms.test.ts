import { describe, expect, it } from "vitest";

import { CLUB_REPORT_DAYS, type ClubFacts } from "@/domains/pilot/clubs/port";
import { INBOX_COUNT_MAX, INBOX_PAGE, INBOX_VIEWS, inboxCommandSchema, messageSchema } from "./port";
import { isKeptForReport, ROOM_ANSWERS, roomMessageSchema, roomQuerySchema, roomSchema, roomState, roomTargetSchema, showsInRoom, wasThere, type Room, type RoomMessage } from "./rooms";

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
  it("names the profile that a message is from, and is no target of today's command", () => {
    const to = { kind: "room", chatId: id(7), from: id(2) };
    expect(roomTargetSchema.safeParse(to).success).toBe(true);
    for (const wrong of [{ ...to, from: undefined }, { ...to, kind: "chat" }, { ...to, clubId: id(3) }]) expect(roomTargetSchema.safeParse(wrong).success).toBe(false);
    expect(inboxCommandSchema.safeParse({ kind: "send", to, text: "Hello", wine: null, photos: [] }).success).toBe(false);
  });

  it("asks for a room by its club", () => {
    expect(roomQuerySchema.safeParse({ view: "room", clubId: id(3) }).success).toBe(true);
    for (const wrong of [{ view: "room" }, { view: "room", id: id(3) }, { view: "room", clubId: "x" }]) expect(roomQuerySchema.safeParse(wrong).success).toBe(false);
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

  it("can't take a room for a chat with a person, or the other way round", () => {
    const row = { ...room, last: message }, pairs = INBOX_VIEWS.chats.shape.rows.element;
    const pair = { ...room, other: ana, last: { messageId: id(8), mine: false, at: T(1), state: "removed" } };
    expect([ROOM_ANSWERS.chats.safeParse(row).success, pairs.safeParse(row).success]).toEqual([true, false]);
    expect([ROOM_ANSWERS.chats.safeParse(pair).success, pairs.safeParse(pair).success]).toEqual([false, true]);
    // An empty room has no row, and nothing in a room waits for a yes.
    for (const wrong of [{ last: null }, { state: "waiting" }, { state: "request" }, { unread: INBOX_COUNT_MAX + 1 }]) expect(ROOM_ANSWERS.chats.safeParse({ ...row, ...wrong }).success).toBe(false);
  });

  it("opens a room that is still empty, and never says who has read what", () => {
    const empty = { chat: room, messages: [], seenByOther: null };
    expect(ROOM_ANSWERS.chat.safeParse(empty).success).toBe(true);
    expect(ROOM_ANSWERS.chat.safeParse({ ...empty, seenByOther: id(8) }).success).toBe(false);
    expect(ROOM_ANSWERS.chat.safeParse({ ...empty, messages: Array(INBOX_PAGE + 1).fill(message) }).success).toBe(false);
    expect(ROOM_ANSWERS.room.safeParse({ me: id(2), room }).success).toBe(true);
    expect(roomSchema.safeParse({ ...room, members: 12 }).success).toBe(false);
  });
});
