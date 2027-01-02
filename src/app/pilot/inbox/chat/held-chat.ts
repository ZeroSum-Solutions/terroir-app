import { isPageChat, isTeamChat, type InboxRead } from "@/domains/pilot/inbox/port";

export type ChatAnswer = InboxRead<"chat">;
/** What an open page holds of a chat: an unbroken stretch of messages up to the newest one, oldest first. */
export type HeldChat = { me: string; chat: ChatAnswer["chat"]; messages: ChatAnswer["messages"][number][]; next: string | null; seenByOther: string | null };
/** Who on the team of a producer's page wrote this answer, the reader too. Null for anything else. */
export const answeredBy = ({ chat }: Pick<HeldChat, "chat">, message: HeldChat["messages"][number]) => (isTeamChat(chat) && "by" in message ? message.by : null);

/**
 * The stretch after the newest messages were read again. The answer replaces everything from its oldest message on, so what
 * was deleted leaves the page. The page starts over from the answer when nothing lies before it, because then it is all there is:
 * in a room, somebody whose messages the reader doesn't find any more leaves no other sign. Also when nothing it held is in there,
 * because then something is missing in between, and when the chat or the other person is not what they were. The first answer to what
 * waits at a producer's page changes nothing that was read before, and there can be much of that.
 */
export function withNewest(held: HeldChat | null, { me, chat, messages, next, seenByOther }: ChatAnswer): HeldChat {
  const fresh = { me, chat, messages, next, seenByOther };
  if (held === null || next === null || (held.chat.state !== chat.state && !((isPageChat(chat) || isTeamChat(chat)) && held.chat.state === "waiting" && chat.state === "open")) || held.chat.other.state !== chat.other.state) return fresh;
  const known = new Set(held.messages.map(({ messageId }) => messageId));
  if (!messages.some(({ messageId }) => known.has(messageId))) return fresh;
  const older = held.messages.filter(({ at }) => at < messages[0].at);
  return older.length === 0 ? fresh : { ...fresh, messages: [...older, ...messages], next: held.next };
}

/** The stretch with an older page in front of it. The rest stays: that is read again by itself. */
export function withOlder(held: HeldChat, { messages, next }: ChatAnswer): HeldChat {
  const from = held.messages.at(0)?.at;
  return { ...held, messages: [...messages.filter(({ at }) => from === undefined || at < from), ...held.messages], next };
}
