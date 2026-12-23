import type { AssistantScreen, ReloadConversationData } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import type { ChatTarget } from "./read-chat";

export type TurnAttempt = { kind: "turn"; turn: number; message: string; startKey?: string; conversationId?: string; screen: AssistantScreen };
/** What Retry does: ask again, look again how a stopped question ended, or read a chat again. */
export type FailedAttempt = TurnAttempt | { kind: "check"; attempt: TurnAttempt } | { kind: "reload"; target: ChatTarget };

/** Something to know that isn't a failure, and what the person can do to learn more. */
export type ThreadNotice = { message: string; action: "reload" | "check" | null };

export const NOT_FOUND: ThreadNotice = { message: "Stopped. We didn’t find your question on the server.", action: null };
export const NOT_CHECKED: ThreadNotice = {
  message: "Stopped, but we couldn’t check how it ended. Check again before you ask something else.", action: "check",
};
export const OTHER_CAME_FIRST: ThreadNotice = {
  message: "Another question was asked in this chat first, so yours wasn’t asked. It’s back in the message box.", action: null,
};

/** Said for as long as the chat on screen holds a turn the server hasn't finished. */
export function stillFinishing(entries: readonly AssistantThreadEntry[]): ThreadNotice | null {
  if (!entries.some((entry) => entry.pending)) return null;
  return {
    message: entries.at(-1)?.pending
      ? "Your last question is still being finished. Reload the chat to see how it ended, or ask something else."
      : "An earlier question is still being finished. Reload the chat to see how it ended.",
    action: "reload",
  };
}

/** Whether this question was asked in that chat. A first question knows its chat only by the start key. */
export function askedIn(attempt: TurnAttempt, chat: { id?: string; startKey?: string }): boolean {
  return attempt.conversationId ? attempt.conversationId === chat.id : attempt.startKey !== undefined && attempt.startKey === chat.startKey;
}

/** Whether the server holds this question with an answer, or is still working on one, so asking it again would ask it twice. */
export function heldBy(attempt: TurnAttempt, chat: ReloadConversationData): boolean {
  return chat.turns.some((turn) => turn.turn === attempt.turn && turn.personText === attempt.message && turn.status !== "failed");
}
