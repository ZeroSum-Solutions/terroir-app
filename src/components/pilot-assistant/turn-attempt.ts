import type { AssistantEntityContext, AssistantScreen } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import type { ChatTarget } from "./read-chat";

/** What a person took off the question. Each removal is its own object, so an answer uses up only the one its question was asked with. */
export type RemovedEntity = Readonly<{ kind: AssistantEntityContext["kind"]; id: string }>;
export type TurnAttempt = {
  kind: "turn"; turn: number; message: string; startKey?: string; conversationId?: string; screen: AssistantScreen;
  /** What `screen` names, in words. Never sent. */
  about: AssistantEntityContext | null;
  /** The removal in force when it was asked. Never sent. */
  removed: RemovedEntity | null;
};
/** What Retry does: ask again, look again how a stopped question ended, or read a chat again. */
export type FailedAttempt = TurnAttempt | { kind: "check"; attempt: TurnAttempt; sentAt: number } | { kind: "reload"; target: ChatTarget };

/** Something to know that isn't a failure, and what the person can do to learn more. */
export type ThreadNotice = { message: string; action: "reload" | "check" | "resend" | null };
export const NOTICE_ACTIONS = { reload: "Reload", check: "Check again", resend: "Send again" } as const;

export const NOT_FOUND: ThreadNotice = { message: "Stopped. We didn’t find your question on the server.", action: null };
export const NOT_CHECKED: ThreadNotice = {
  message: "Stopped, but we couldn’t check how it ended. Check again before you ask something else.", action: "check",
};
export const LEFT_UNCHECKED: ThreadNotice = {
  message: "We couldn’t check how your last question in the other chat ended. Look in Past chats before you ask it again.", action: null,
};
export const OTHER_CAME_FIRST: ThreadNotice = {
  message: "Another question was asked in this chat first, so yours wasn’t asked. It’s back in the message box.", action: null,
};

/**
 * Said for as long as the chat on screen holds a turn the server hasn't
 * finished. `overdue` is the turn that can be sent again: the server takes its
 * first attempt as lost by then, and looks for what that prepared before it
 * runs the turn once more.
 */
export function stillFinishing(entries: readonly AssistantThreadEntry[], overdue: number | null): ThreadNotice | null {
  if (!entries.some((entry) => entry.pending)) return null;
  if (overdue !== null) {
    const which = entries.at(-1)?.turn === overdue ? "Your last question" : "An earlier question";
    return { message: `${which} is taking longer than it should. Send it again to finish it. It won’t be asked twice.`, action: "resend" };
  }
  return {
    message: entries.at(-1)?.pending
      ? "Your last question is still being finished. Reload the chat to see how it ended, or ask something else."
      : "An earlier question is still being finished. Reload the chat to see how it ended.",
    action: "reload",
  };
}
