import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { leaveBehind, remember, type OpenQuestion } from "./open-questions";
import type { TurnAttempt } from "./turn-attempt";
import { moved, type Drafts } from "./use-drafts";

/** The question on its way to an answer, and when it left. */
export type SentQuestion = Readonly<{ attempt: TurnAttempt; sentAt: number }>;
/** What a person would lose with the sheet: the questions without a known end, and the words not sent yet. */
export type Kept = Readonly<{ open: OpenQuestion[]; drafts: Drafts; /** Whether nobody has said yet that one of them couldn't be checked. */ unknown: boolean }>;

/**
 * Coming back to the browser tab checks who is signed in, and closes the sheet
 * until that is known. The same person then finds their questions and words here
 * when they open it again. Held only in this page's memory, for one venue, and
 * dropped by a real session change: another person's page never sees them.
 */
let kept: { scopeKey: string; what: Kept } | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("terroir:session-changed", (event) => { if (!isPilotVisibilityCheck(event)) kept = null; });
}

/** What stays when the sheet goes back to an empty chat: the same as when the person leaves the chat for a new one. */
export function keepQuestions(scopeKey: string, { open, drafts, conversationId, sent }: {
  open: readonly OpenQuestion[]; drafts: Drafts; conversationId: string | null; sent: SentQuestion | null;
}): Kept {
  // Its answer is cut off, so nobody knows how it ended, and its words left the box when it was sent.
  const left = leaveBehind(sent ? remember(open, sent.attempt, sent.sentAt, true) : open);
  const words = sent && !drafts.text.trim() ? { ...drafts, text: sent.attempt.message } : drafts;
  const what = { open: left.open, drafts: moved(words, conversationId, null, left.gone), unknown: left.unknown };
  kept = { scopeKey, what };
  return what;
}

export const keptQuestions = (scopeKey: string): Kept | null => (kept?.scopeKey === scopeKey ? kept.what : null);
/** Once a sheet holds them itself, they would only go out of date here. */
export const dropKept = (): void => { kept = null; };
