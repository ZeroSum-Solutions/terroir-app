import { describe, expect, it } from "vitest";

import type { InboxRead, Message, PageChat, Room, TeamChat } from "@/domains/pilot/inbox/port";

import { withNewest, withOlder } from "./held-chat";

const at = (n: number) => `2026-12-26T12:00:${String(n).padStart(2, "0")}.000000Z`;
const message = (n: number, state: "shown" | "removed" = "shown"): Message => {
  const wrote = { messageId: `m${n}`, mine: false, at: at(n) };
  return state === "removed" ? { ...wrote, state } : { ...wrote, state, text: `Message ${n}`, wine: null, photos: [] };
};
type OfTwo = Exclude<InboxRead<"chat">, { chat: Room | PageChat | TeamChat }>;
const answer = (numbers: number[], next: string | null, more: Partial<OfTwo["chat"]> = {}): OfTwo => ({
  version: 1, accountId: "a", view: "chat", me: "me", next, seenByOther: null, messages: numbers.map((n) => message(n)),
  chat: { chatId: "c", other: { state: "member", memberId: "p", handle: "ana", displayName: "Ana" }, state: "open", at: at(59), unread: 0, ...more },
});
const ids = ({ messages }: { messages: Message[] }) => messages.map(({ messageId }) => messageId).join(" ");

describe("what an open page holds of a chat", () => {
  const start = withNewest(null, answer([4, 5, 6], "before 4"));
  const deep = withOlder(start, answer([1, 2, 3], null));

  it("grows at both ends, and knows how to go on", () => {
    expect([ids(start), start.next]).toEqual(["m4 m5 m6", "before 4"]);
    expect([ids(deep), deep.next]).toEqual(["m1 m2 m3 m4 m5 m6", null]);
    const more = withNewest(deep, answer([5, 6, 7], "before 5"));
    expect([ids(more), more.next]).toEqual(["m1 m2 m3 m4 m5 m6 m7", null]);
  });

  it("takes the newest answer for everything from its oldest message on", () => {
    const newest = answer([4, 6], "before 4");
    const after = withNewest(deep, { ...newest, messages: [message(4, "removed"), message(6)] });
    expect(ids(after)).toBe("m1 m2 m3 m4 m6");
    expect(after.messages[3].state).toBe("removed");
  });

  it("starts over when something would be missing in between, or when the chat has changed", () => {
    expect(withNewest(deep, answer([8, 9], "before 8"))).toMatchObject({ messages: [{ messageId: "m8" }, { messageId: "m9" }], next: "before 8" });
    expect(ids(withNewest(deep, answer([5, 6], "before 5", { state: "closed" })))).toBe("m5 m6");
    expect(ids(withNewest(deep, answer([5, 6], "before 5", { other: { state: "hidden", memberId: "p" } })))).toBe("m5 m6");
    expect(ids(withNewest(deep, answer([], null)))).toBe("");
  });

  it("goes on when somebody gives the first answer for a producer's page, to whom much may have been written by then", () => {
    const toPage = (state: "waiting" | "open" | "closed") => ({ chatId: "c", other: { state: "page", pageId: "b", name: "Bodega Uno" }, state, at: at(59), unread: 0 }) as const;
    const waiting = { ...deep, chat: toPage("waiting") };
    expect(ids(withNewest(waiting, { ...answer([5, 6, 7], "before 5"), chat: toPage("open"), seenByOther: null }))).toBe("m1 m2 m3 m4 m5 m6 m7");
    expect(ids(withNewest(waiting, { ...answer([5, 6], "before 5"), chat: toPage("closed"), seenByOther: null }))).toBe("m5 m6");
    const toTeam = (state: "waiting" | "open") => ({ ...deep.chat, as: { pageId: "b", name: "Bodega Uno", hidden: false }, state }) as TeamChat;
    expect(ids(withNewest({ ...deep, chat: toTeam("waiting") }, { ...answer([5, 6, 7], "before 5"), chat: toTeam("open") } as never))).toBe("m1 m2 m3 m4 m5 m6 m7");
    expect(ids(withNewest({ ...deep, chat: { ...deep.chat, state: "waiting" } as typeof deep.chat }, answer([5, 6], "before 5")))).toBe("m5 m6");
  });

  it("is the answer alone when nothing lies before that, so that whoever left no other sign goes", () => {
    const all = withNewest(null, answer([1, 2, 3], null));
    expect(ids(withNewest(all, answer([2, 3, 4], null)))).toBe("m2 m3 m4");
  });

  it("holds an unbroken stretch when a page of older ones reaches into it", () => {
    expect(ids(withOlder(start, answer([2, 3, 4], "before 2")))).toBe("m2 m3 m4 m5 m6");
  });
});
