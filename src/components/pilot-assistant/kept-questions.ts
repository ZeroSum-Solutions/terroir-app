import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { findOpen, interrupted, leaveBehind, remember, type OpenQuestion } from "./open-questions";
import { CUT_OFF, LEFT_UNCHECKED, type ThreadNotice, type TurnAttempt } from "./turn-attempt";
import { joined, moved, type Drafts } from "./use-drafts";

/** The question on its way to an answer, and when it left. */
export type SentQuestion = Readonly<{ attempt: TurnAttempt; sentAt: number }>;
/** What a person would lose with the sheet: the questions without a known end, and the words not sent yet. */
export type Kept = Readonly<{ open: OpenQuestion[]; drafts: Drafts; /** What has to be said about them. */ notice: ThreadNotice | null }>;

/**
 * Coming back to the browser tab checks who is signed in, and closes the sheet
 * until that is known. The same person then finds their questions and words
 * here. Held only in this page's memory, for one account in one venue, and
 * handed out only once the check has named that account again. A real session
 * change drops it.
 */
let kept: { scopeKey: string; accountId: string; what: Kept } | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("terroir:session-changed", (event) => { if (!isPilotVisibilityCheck(event)) kept = null; });
}

/** Adds `more` to what is kept, without a question that is in both. */
const withMore = (open: readonly OpenQuestion[], more: readonly OpenQuestion[]) => [...open.filter((item) => !findOpen(more, item.attempt)), ...more];

/** Keeps what a sheet holds when a check of who is here closes it, beside what is still waiting for an earlier check. */
export function keepQuestions(scopeKey: string, accountId: string, { open, drafts, conversationId, sent }: {
  open: readonly OpenQuestion[]; drafts: Drafts; conversationId: string | null; sent: SentQuestion | null;
}): void {
  // Its answer is cut off, so nobody knows how it ended, and its words left the box when it was sent.
  const cut = interrupted(sent ? remember(open, sent.attempt, sent.sentAt, true) : open);
  const words = moved(sent && !drafts.text.trim() ? { ...drafts, text: sent.attempt.message } : drafts, conversationId, null);
  const before = isKept(scopeKey) && kept?.accountId === accountId ? kept.what : null;
  const what: Kept = {
    open: before ? withMore(before.open, cut.open) : cut.open,
    drafts: before ? joined(words, null, before.drafts) : words,
    notice: cut.unknown ? LEFT_UNCHECKED : cut.cutOff ? CUT_OFF : before?.notice ?? null,
  };
  const empty = what.open.length === 0 && !what.drafts.text.trim() && what.drafts.others.size === 0;
  kept = empty ? null : { scopeKey, accountId, what };
}

/** Whether something is kept for this venue, whoever left it. */
export const isKept = (scopeKey: string): boolean => kept?.scopeKey === scopeKey;
export const keptQuestions = (scopeKey: string, accountId: string | null): Kept | null =>
  (kept !== null && accountId !== null && kept.scopeKey === scopeKey && kept.accountId === accountId ? kept.what : null);
/** Once a sheet holds them itself, they would only go out of date here. */
export const dropKept = (): void => { kept = null; };

/** What was kept, for a sheet that has a chat open by now: the person has left the empty one that it would have come back to. */
export function keptBehind({ open, drafts, notice }: Kept): Kept {
  const left = leaveBehind(open);
  return { open: left.open, drafts: moved(drafts, null, null, left.gone), notice: left.unknown || notice ? LEFT_UNCHECKED : null };
}
