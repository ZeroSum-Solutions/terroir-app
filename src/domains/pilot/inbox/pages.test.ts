import { describe, expect, it } from "vitest";

import { PRODUCER_ROLES } from "@/domains/pilot/producers/port";
import {
  asPageTargetSchema, closedRefusal, isKeptFromPage, PAGE_ANSWERS, PAGE_REFUSALS, pageChatsQuerySchema, pageTargetSchema, personsPageChat, teamMessageSchema, teamsPageChat, withPageQuerySchema,
  type PageChat, type PageChatFacts, type TeamChat, type TeamMessage, type TeamReader,
} from "./pages";
import {
  INBOX_COUNT_MAX, INBOX_PAGE, INBOX_REFUSALS, INBOX_VIEWS, isInboxRefusal, isPageChat, isRoom, isTeamChat, messageSchema, provesNothingDone,
  type Chat, type InboxRefusalCode, type Message, type Room,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = (n: number) => `2026-12-26T12:00:00.00000${n}Z`;
const ana = { state: "member", memberId: id(2), handle: "ana", displayName: "Ana" } as const;
const ben = { state: "member", memberId: id(4), handle: "ben", displayName: "Ben" } as const;
const bodega = { state: "page", pageId: id(3), name: "Bodega Uno" } as const;
const own = { pageId: id(3), name: "Bodega Uno", hidden: false };

const running: PageChatFacts = { sameTeam: true, hidden: false, left: false, unreachable: false, joinedTeam: false, answered: true, readable: true };
const reader: TeamReader = { role: "writer", isPerson: false, blocked: false };

describe("a chat with a page, to the person who wrote", () => {
  it("waits for the first answer, and is open from then on", () => {
    expect([false, true].map((answered) => personsPageChat({ ...running, answered }))).toEqual(["waiting", "open"]);
  });

  it("can only be read once another team or nobody runs the page, while it is hidden, and while they are on the team themselves", () => {
    for (const answered of [false, true]) {
      for (const reason of [{ sameTeam: false }, { hidden: true }, { joinedTeam: true }]) expect(personsPageChat({ ...running, answered, ...reason }), JSON.stringify(reason)).toBe("closed");
    }
  });

  it("is gone once they left, whatever became of the page", () => {
    for (const more of [{}, { hidden: true }, { sameTeam: false }, { joinedTeam: true }]) expect(personsPageChat({ ...running, left: true, ...more })).toBeNull();
  });
});

describe("a chat with a page, to its team", () => {
  it("is there for everybody on the team that runs the page", () => {
    for (const role of PRODUCER_ROLES) expect([false, true].map((answered) => teamsPageChat({ ...running, answered }, { ...reader, role }))).toEqual(["waiting", "open"]);
  });

  const reasons = ["hidden", "left", "unreachable", "joinedTeam"] as const;
  it("can only be read while the page is hidden, and when the person left, can't be reached or is on the team", () => {
    for (const answered of [false, true]) {
      for (const why of reasons) expect(teamsPageChat({ ...running, answered, [why]: true }, reader), why).toBe("closed");
    }
  });

  it("isn't there while nobody has answered and nothing of what the person wrote can be read, and stays once it was answered", () => {
    for (const more of [{}, ...reasons.map((why) => ({ [why]: true }))]) {
      const facts = { ...running, ...more, readable: false };
      expect(teamsPageChat({ ...facts, answered: false }, reader), JSON.stringify(more)).toBeNull();
      expect(teamsPageChat(facts, reader), JSON.stringify(more)).toBe(Object.keys(more).length > 0 ? "closed" : "open");
    }
    // The person still has it, and can write again.
    expect(personsPageChat({ ...running, answered: false, readable: false })).toBe("waiting");
  });

  it("is there for nobody else, whatever became of it: a later team, somebody without a place, the person, and who has a block with them", () => {
    for (const more of [{}, ...reasons.map((why) => ({ [why]: true }))]) {
      const facts = { ...running, ...more };
      expect(teamsPageChat({ ...facts, sameTeam: false }, { ...reader, role: "manager" })).toBeNull();
      for (const other of [{ role: null }, { isPerson: true }, { blocked: true }]) expect(teamsPageChat(facts, { ...reader, ...other }), JSON.stringify({ more, other })).toBeNull();
    }
  });
});

describe("why nobody can write in a closed chat", () => {
  it("tells the team that its page is hidden, and the person only that nobody would read it", () => {
    const why = (facts: Partial<PageChatFacts>) => (["team", "person"] as const).map((side) => closedRefusal({ ...running, ...facts }, side));
    expect(why({ hidden: true })).toEqual(["PRODUCER_HIDDEN", "PRODUCER_NO_TEAM"]);
    expect(why({ joinedTeam: true })).toEqual(["INBOX_CLOSED", "INBOX_CLOSED"]);
    expect(closedRefusal({ sameTeam: false, hidden: false }, "person")).toBe("PRODUCER_NO_TEAM");
  });

  it("answers with codes that have words", () => {
    expect(Object.keys(PAGE_REFUSALS).sort()).toEqual(["PRODUCER_HIDDEN", "PRODUCER_NOT_FOUND", "PRODUCER_NOT_ON_TEAM", "PRODUCER_NO_TEAM"]);
    for (const [code, { status, message }] of Object.entries(PAGE_REFUSALS)) {
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(message, code).toMatch(/^[A-Z].*\.$/);
    }
    for (const side of ["person", "team"] as const) {
      for (const sameTeam of [true, false]) {
        for (const hidden of [true, false]) expect([closedRefusal({ sameTeam, hidden }, side)].every((code) => code in PAGE_REFUSALS || isInboxRefusal(code))).toBe(true);
      }
    }
  });
});

describe("what is kept for a report", () => {
  const team = { ...reader, reader: "team", sameTeam: true, suspended: false, withdrawn: false, hadIt: true } as const;
  it("is an answer in a chat that the person left, or that went with its page or its team, and none that they still find", () => {
    expect([{ left: false, taken: false }, { left: true, taken: false }, { left: false, taken: true }].map((facts) => isKeptFromPage({ reader: "person", ...facts }))).toEqual([false, true, true]);
  });

  it("is what a block or a withdrawn consent takes from somebody on the team", () => {
    expect([team, { ...team, blocked: true }, { ...team, withdrawn: true }].map(isKeptFromPage)).toEqual([false, true, true]);
  });

  it("is nothing for who never had it: a later team, somebody without a place, the person, and who came after the block, and nothing while suspended", () => {
    for (const why of [{ blocked: true }, { withdrawn: true }]) {
      for (const other of [{ sameTeam: false }, { role: null }, { isPerson: true }, { hadIt: false }, { suspended: true }]) expect(isKeptFromPage({ ...team, ...why, ...other }), JSON.stringify({ why, other })).toBe(false);
    }
  });
});

describe("what goes over the line", () => {
  const fits = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success;
  const shown: Message = { messageId: id(8), mine: false, at: T(1), state: "shown", text: "Hello", wine: null, photos: [] };
  const removed: Message = { messageId: id(9), mine: false, at: T(2), state: "removed" };
  const answer: TeamMessage = { ...shown, mine: true, by: ben };
  const toPage: PageChat = { chatId: id(7), other: bodega, state: "waiting", at: T(1), unread: 0 };
  const ofTeam: TeamChat = { chatId: id(7), other: ana, as: own, state: "open", at: T(2), unread: 1 };

  it("names the profile that a message is from, and whether it is written to the page or as the page", () => {
    const to = { kind: "page", pageId: id(3), from: id(2) };
    const as = { kind: "as_page", chatId: id(7), from: id(4) };
    expect([fits(pageTargetSchema, to), fits(asPageTargetSchema, as)]).toEqual([true, true]);
    expect([fits(pageTargetSchema, { ...to, from: undefined }), fits(asPageTargetSchema, { ...as, from: undefined })]).toEqual([false, false]);
    expect([fits(pageTargetSchema, as), fits(asPageTargetSchema, { ...as, kind: "chat" }), fits(asPageTargetSchema, { ...as, pageId: id(3) })]).toEqual([false, false, false]);
  });

  it("asks by the page", () => {
    expect([fits(withPageQuerySchema, { view: "with_page", pageId: id(3) }), fits(pageChatsQuerySchema, { view: "page_chats", pageId: id(3), after: "x" }), fits(pageChatsQuerySchema, { view: "page_chats", pageId: id(3) })]).toEqual([true, true, true]);
    for (const wrong of [{ view: "with_page" }, { view: "with_page", pageId: "x" }, { view: "with_page", pageId: id(3), after: "x" }]) expect(fits(withPageQuerySchema, wrong)).toBe(false);
  });

  it("never tells the person who on the team answered", () => {
    const answers = (body: object) => fits(PAGE_ANSWERS.chat, body);
    const persons = { chat: toPage, messages: [shown, removed], seenByOther: null };
    expect(answers(persons)).toBe(true);
    // On a small team, what was read would tell who is on it.
    for (const wrong of [{ seenByOther: id(8) }, { messages: [answer] }, { messages: [{ ...shown, by: null }] }, { chat: { ...toPage, as: own } }, { chat: { ...toPage, other: ben } }]) expect(answers({ ...persons, ...wrong })).toBe(false);
    expect(fits(PAGE_ANSWERS.chats, { ...toPage, last: shown })).toBe(true);
    expect(fits(PAGE_ANSWERS.chats, { ...toPage, last: answer })).toBe(false);
    // A page that a moderator hides has no name for them.
    expect(fits(PAGE_ANSWERS.chats, { ...toPage, other: { state: "hidden_page", pageId: id(3) }, state: "closed", last: removed })).toBe(true);
  });

  it("tells the team who answered, and keeps its chats out of the person's list", () => {
    const team = { chat: ofTeam, messages: [{ ...shown, by: null }, answer, { ...removed, by: { state: "former" } }], seenByOther: id(8) };
    expect([team, { ...team, seenByOther: null }].map((one) => fits(PAGE_ANSWERS.chat, one))).toEqual([true, true]);
    for (const wrong of [{ messages: [shown] }, { messages: Array(INBOX_PAGE + 1).fill(answer) }, { chat: { ...ofTeam, as: undefined } }, { chat: { ...ofTeam, other: bodega } }]) expect(fits(PAGE_ANSWERS.chat, { ...team, ...wrong })).toBe(false);
    expect(fits(messageSchema, answer)).toBe(false);
    expect(fits(PAGE_ANSWERS.chats, { ...ofTeam, last: answer })).toBe(false);
  });

  it("has no message that the reader wrote and the person is said to have written", () => {
    expect([{ ...shown, by: null }, { ...shown, mine: true, by: ben }, { ...removed, mine: true, by: ben }].map((one) => fits(teamMessageSchema, one))).toEqual([true, true, true]);
    expect([{ ...shown, mine: true, by: null }, { ...removed, mine: true, by: null }].map((one) => fits(teamMessageSchema, one))).toEqual([false, false]);
  });

  it("lists a page's chats for its team, each with a message that the reader finds", () => {
    const { as, ...row } = ofTeam;
    const list = (...rows: object[]) => fits(PAGE_ANSWERS.page_chats, { me: id(4), as, rows, next: null });
    expect(list({ ...row, last: answer }, { ...row, other: { state: "hidden", memberId: id(2) }, state: "closed", last: { ...removed, by: { state: "former" } } })).toBe(true);
    for (const wrong of [{ last: shown }, { last: null }, { as }, { unread: INBOX_COUNT_MAX + 1 }, { state: "request" }]) expect(list({ ...row, last: answer, ...wrong })).toBe(false);
  });

  it("counts for each page whose team the reader is on, also none", () => {
    const counted = { ...own, chats: 0 };
    expect([[], [counted, { ...counted, hidden: true, chats: INBOX_COUNT_MAX }], [{ ...counted, name: undefined }], [{ ...counted, chats: INBOX_COUNT_MAX + 1 }]].map((pages) => fits(PAGE_ANSWERS.counts, { pages }))).toEqual([true, true, false, false]);
  });

  it("says of an answer that was taken from the person which page it was from, and not who wrote it", () => {
    const row = { messageId: id(8), at: T(1), memberId: null, page: bodega };
    expect([row, { ...row, page: { state: "hidden_page", pageId: id(3) } }].map((one) => fits(PAGE_ANSWERS.received, one))).toEqual([true, true]);
    for (const wrong of [{ memberId: id(4) }, { page: null }, { page: ben }, { by: ben }]) expect(fits(PAGE_ANSWERS.received, { ...row, ...wrong })).toBe(false);
  });

  it("says before the first message where it goes, and that no photo can go along yet", () => {
    const start = { from: id(2), other: bodega, chatId: null, message: "as_request" };
    expect([start, { ...start, chatId: id(7) }, { ...start, chatId: id(7), message: "at_once" }].map((one) => fits(PAGE_ANSWERS.with_page, one))).toEqual([true, true, true]);
    for (const wrong of [{ message: "at_once" }, { message: "wait" }, { other: { state: "hidden_page", pageId: id(3) } }, { other: ana }]) expect(fits(PAGE_ANSWERS.with_page, { ...start, ...wrong })).toBe(false);
  });
});

describe("in the answers of the Inbox", () => {
  const answers = (view: keyof typeof INBOX_VIEWS, body: object) => INBOX_VIEWS[view].safeParse({ version: 1, accountId: id(1), view, ...body }).success;
  const shown: Message = { messageId: id(8), mine: false, at: T(1), state: "shown", text: "Hello", wine: null, photos: [] };
  const answer: TeamMessage = { ...shown, mine: true, by: ben };
  const ofTwo: Chat = { chatId: id(6), other: ana, state: "open", at: T(1), unread: 0 };
  const room: Room = { chatId: id(5), other: { state: "club", clubId: id(3), name: "Tuesday Tasters" }, state: "open", at: T(1), unread: 0 };
  const toPage: PageChat = { chatId: id(7), other: bodega, state: "waiting", at: T(1), unread: 0 };
  const ofTeam: TeamChat = { chatId: id(7), other: ana, as: own, state: "open", at: T(1), unread: 1 };

  it("tells the four kinds of chat apart", () => {
    const hidden: PageChat = { ...toPage, other: { state: "hidden_page", pageId: id(3) } };
    expect([ofTwo, room, toPage, hidden, ofTeam].map((chat) => [isRoom(chat), isPageChat(chat), isTeamChat(chat)])).toEqual([
      [false, false, false], [true, false, false], [false, true, false], [false, true, false], [false, false, true],
    ]);
  });

  it("lists the person's chats with a page between their others, never as a request, and never one of a team", () => {
    const lists = (view: "chats" | "requests", ...rows: object[]) => answers(view, { rows, next: null });
    expect(lists("chats", { ...ofTwo, last: null }, { ...toPage, last: shown }, { ...room, last: { ...shown, by: ben } })).toBe(true);
    expect([{ ...toPage, last: null }, { ...toPage, state: "request", last: shown }, { ...ofTeam, last: answer }, { ...ofTeam, last: shown }].map((row) => lists("chats", row))).toEqual([false, false, false, false]);
    expect(lists("requests", { ...toPage, last: shown })).toBe(false);
  });

  it("opens one for the person and for the team, each in its own shape and never half of each", () => {
    const body = { me: id(2), next: null, seenByOther: null };
    expect([{ chat: toPage, messages: [shown] }, { chat: ofTeam, messages: [answer], seenByOther: id(8) }, { chat: ofTwo, messages: [shown] }].map((more) => answers("chat", { ...body, ...more }))).toEqual([true, true, true]);
    for (const wrong of [{ chat: toPage, messages: [answer] }, { chat: toPage, messages: [shown], seenByOther: id(8) }, { chat: ofTeam, messages: [shown] }, { chat: ofTwo, messages: [answer] }]) expect(answers("chat", { ...body, ...wrong })).toBe(false);
  });

  it("counts for no page while the database knows none", () => {
    const counts = { version: 1, accountId: id(1), view: "counts", me: id(2), chats: 1, requests: 0, notices: 0 };
    expect(INBOX_VIEWS.counts.parse(counts)).toEqual(counts);
    expect(INBOX_VIEWS.counts.parse({ ...counts, pages: [{ ...own, chats: 2 }] }).pages).toEqual([{ ...own, chats: 2 }]);
    expect(answers("counts", { me: id(2), chats: 1, requests: 0, notices: 0, pages: null })).toBe(false);
  });

  it("keeps the limits of a first message, and lists both kinds that were taken away", () => {
    const start = { from: id(2), other: bodega, chatId: null, message: "as_request" };
    expect([start, { ...start, message: "at_once" }, { ...start, more: 1 }].map((body) => answers("with_page", body))).toEqual([true, false, false]);
    const gone = { messageId: id(8), at: T(1), memberId: id(4) };
    expect(answers("received", { rows: [gone, { ...gone, memberId: null }, { ...gone, memberId: null, page: bodega }], next: null })).toBe(true);
    expect(answers("received", { rows: [{ ...gone, page: bodega }], next: null })).toBe(false);
    const { as, ...row } = ofTeam;
    expect([{ me: id(4), as, rows: [{ ...row, last: answer }], next: null }, { me: id(4), as, rows: [{ ...row, last: shown }], next: null }].map((body) => answers("page_chats", body))).toEqual([true, false]);
  });

  it("knows the refusals of a page, and that each proves that nothing was sent", () => {
    const codes = Object.keys(PAGE_REFUSALS) as (keyof typeof PAGE_REFUSALS)[];
    for (const code of codes) expect([INBOX_REFUSALS[code], isInboxRefusal(code), provesNothingDone(code satisfies InboxRefusalCode)]).toEqual([PAGE_REFUSALS[code], true, true]);
  });
});
