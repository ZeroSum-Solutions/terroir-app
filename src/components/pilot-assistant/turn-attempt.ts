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
export type ThreadNotice = { message: string; action: "reload" | "check" | "resend" | "recover" | null };
export const NOTICE_ACTIONS = { reload: "Reload", check: "Check again", resend: "Send again", recover: "See how it ended" } as const;

export const NOT_FOUND: ThreadNotice = { message: "Stopped. We didn’t find your question on the server.", action: null };
export const NOT_CHECKED: ThreadNotice = {
  message: "Stopped, but we couldn’t check how it ended. Check again before you ask something else.", action: "check",
};
export const LEFT_UNCHECKED: ThreadNotice = {
  message: "We couldn’t check how your last question in the other chat ended. Look in Past chats before you ask it again.", action: null,
};
export const CUT_OFF: ThreadNotice = {
  message: "We couldn’t check how your last question ended. If you ask it again here, it’s sent as the same question, so nothing is prepared twice.", action: null,
};
/** Says nothing about whose words they are: until the check is over, someone else may be reading. */
export const CHECKING_ACCOUNT: ThreadNotice = {
  message: "We’re still checking who is signed in. Anything you left here comes back after that.", action: null,
};
export const OTHER_CAME_FIRST: ThreadNotice = {
  message: "Another question was asked in this chat first, so yours wasn’t asked. It’s back in the message box.", action: null,
};

/** A question that seemed lost had arrived after all. What it says may be older than the person expects. */
export const ANSWERED_BEFORE: ThreadNotice = { message: "Your question had arrived after all. This is the answer it got then.", action: null };

/**
 * Said for as long as the chat on screen holds a turn the server hasn't
 * finished. `overdue` is the turn that can be sent again: the server takes its
 * first attempt as lost by then, and looks for what that prepared before it
 * runs the turn once more. `lost` is as overdue, but this browser doesn't have
 * the request any more, so the server is only asked to end it.
 */
export function stillFinishing(entries: readonly AssistantThreadEntry[], overdue: number | null, lost: number | null = null): ThreadNotice | null {
  if (!entries.some((entry) => entry.pending)) return null;
  const which = entries.at(-1)?.turn === (overdue ?? lost) ? "Your last question" : "An earlier question";
  if (overdue !== null) {
    return { message: `${which} is taking longer than it should. Send it again to finish it. It won’t be asked twice.`, action: "resend" };
  }
  if (lost !== null) {
    return { message: `${which} was never finished. Find out whether anything was prepared for it. It won’t be asked again.`, action: "recover" };
  }
  return {
    message: entries.at(-1)?.pending
      ? "Your last question is still being finished. Reload the chat to see how it ended, or ask something else."
      : "An earlier question is still being finished. Reload the chat to see how it ended.",
    action: "reload",
  };
}
