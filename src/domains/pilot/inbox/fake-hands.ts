import { expect } from "vitest";

import type { InboxWorld, Joined } from "./fake";
import {
  INBOX_VIEWS, inboxResultSchema, matchesInboxResult, type InboxCommand, type InboxQuery, type InboxRead, type InboxRefusalCode,
  type InboxResult, type InboxView, type Message,
} from "./port";

type Kind = InboxCommand["kind"];
type Result<K extends Kind> = InboxResult & { kind: K };
type Extras = Partial<Pick<Extract<InboxCommand, { kind: "send" }>, "wine" | "photos">>;

/** One account's hands on the port. Every answer must fit its schema and its request. A refusal is thrown as its code. */
export function hands(world: InboxWorld, who: Joined) {
  const port = world.reader(who.accountId);
  async function run<K extends Kind>(command: Extract<InboxCommand, { kind: K }>, operationKey: string = crypto.randomUUID()): Promise<Result<K>> {
    const request = { version: 1 as const, accountId: who.accountId, operationKey, command };
    const answer = await port.run(request);
    if (!answer.ok) throw new Error(answer.refusal);
    expect(matchesInboxResult(request, inboxResultSchema.parse(answer.value))).toBe(true);
    return answer.value as Result<K>;
  }
  async function read<V extends InboxView>(query: Extract<InboxQuery, { view: V }>): Promise<InboxRead<V>> {
    const answer = await port.read<V>(query);
    if (!answer.ok) throw new Error(answer.refusal);
    INBOX_VIEWS[query.view].parse(answer.value);
    expect(answer.value.accountId).toBe(who.accountId);
    return answer.value;
  }
  const words = (messages: (Message | null)[]) => messages.map((message) => (message?.state === "shown" ? message.text : message?.state ?? null));
  return {
    ...who, run, read,
    write: (to: Joined, text: string | null, extras: Extras = {}, key?: string) =>
      run({ kind: "send", to: { kind: "member", memberId: to.memberId, from: who.memberId }, text, wine: null, photos: [], ...extras }, key),
    reply: (chatId: string, text: string | null, extras: Extras = {}, key?: string) => run({ kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos: [], ...extras }, key),
    /** Writes in a room. */
    tell: (chatId: string, text: string | null, extras: Extras = {}, key?: string) =>
      run({ kind: "send", to: { kind: "room", chatId, from: who.memberId }, text, wine: null, photos: [], ...extras }, key),
    /** Writes to a producer's page, and answers as one. */
    ask: (pageId: string, text: string | null, extras: Extras = {}, key?: string) =>
      run({ kind: "send", to: { kind: "page", pageId, from: who.memberId }, text, wine: null, photos: [], ...extras }, key),
    answer: (chatId: string, text: string | null, extras: Extras = {}, key?: string) =>
      run({ kind: "send", to: { kind: "as_page", chatId, from: who.memberId }, text, wine: null, photos: [], ...extras }, key),
    withPage: (pageId: string) => read({ view: "with_page", pageId }),
    /** The chats of a page, as its team finds them: the last words of each, with its state. */
    ofPage: async (pageId: string) => (await read({ view: "page_chats", pageId })).rows.map(({ last, state }) => `${words([last])[0]} ${state}`),
    /** For each page whose team they are on, how many of its chats have something new. */
    pages: async () => (await read({ view: "counts" })).pages?.map(({ chats }) => chats),
    accept: (chatId: string) => run({ kind: "accept", chatId }),
    leave: (chatId: string) => run({ kind: "leave", chatId, onlyRequest: false }),
    sayNo: (chatId: string, key?: string) => run({ kind: "leave", chatId, onlyRequest: true }, key),
    drop: (messageId: string) => run({ kind: "delete", messageId }),
    see: (chatId: string, messageId: string) => run({ kind: "seen", chatId, messageId }),
    chat: (id: string, before?: string) => read({ view: "chat", id, before }),
    room: async (clubId: string) => (await read({ view: "room", clubId })).room,
    with: ({ memberId }: Joined) => read({ view: "with", id: memberId }),
    received: async () => (await read({ view: "received" })).rows.map(({ messageId }) => messageId),
    counts: async () => { const { chats, requests, notices } = await read({ view: "counts" }); return [chats, requests, notices]; },
    says: async (id: string) => words((await read({ view: "chat", id })).messages),
    /** The last words of each chat in a list, with its state. */
    list: async (view: "chats" | "requests") => (await read({ view })).rows.map(({ last, state }) => `${words([last])[0]} ${state}`),
  };
}
export type Hands = ReturnType<typeof hands>;
export const refused = (work: Promise<unknown>, code: InboxRefusalCode) => expect(work).rejects.toThrow(new Error(code));
