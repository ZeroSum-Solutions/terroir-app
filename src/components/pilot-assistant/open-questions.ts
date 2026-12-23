import type { AssistantApiErrorOutcome, ReloadConversationData } from "./assistant-api";
import type { FailedAttempt, TurnAttempt } from "./turn-attempt";

/** A question this browser asked and hasn't seen the end of. Held only in memory. */
export type OpenQuestion = Readonly<{
  attempt: TurnAttempt;
  sentAt: number;
  /** The server may have it, or may have prepared something for it. */
  unsure: boolean;
  /** Its chat was seen holding it unfinished. Then the thread shows it, not the message box. */
  held: boolean;
}>;

/** Whether this question was asked in that chat. A first question knows its chat only by the start key. */
export function askedIn(attempt: TurnAttempt, chat: { id?: string; startKey?: string }): boolean {
  return attempt.conversationId ? attempt.conversationId === chat.id : attempt.startKey !== undefined && attempt.startKey === chat.startKey;
}

/** Whether both would take the same turn of the same chat. */
const sameTurn = (a: TurnAttempt, b: TurnAttempt) => a.turn === b.turn && a.conversationId === b.conversationId && a.startKey === b.startKey;
const same = (a: TurnAttempt, b: TurnAttempt) => sameTurn(a, b) && a.message === b.message;

export const findOpen = (open: readonly OpenQuestion[], attempt: TurnAttempt) => open.find((item) => same(item.attempt, attempt));
/**
 * The earlier try of this question that the server may hold, or null. It has to
 * go again exactly as it was: the server compares the screen it was asked from
 * too, so a bottle chosen since would make it a different question.
 */
export function heldBefore(open: readonly OpenQuestion[], attempt: TurnAttempt): TurnAttempt | null {
  const before = findOpen(open, attempt);
  return before?.unsure ? before.attempt : null;
}
/** Once a turn is answered, nothing else can take it. */
export const withoutTurn = (open: readonly OpenQuestion[], attempt: TurnAttempt) => open.filter((item) => !sameTurn(item.attempt, attempt));

/** Only these, a 400 and a 429 say for certain that the question was not taken. Any other failure can come after it was. */
const NOT_TAKEN = new Set(["changed", "skipped", "stale"]);
export function mayBeTaken(outcome: AssistantApiErrorOutcome): boolean {
  return outcome.status !== 400 && outcome.status !== 429 && !(outcome.code !== undefined && NOT_TAKEN.has(outcome.code));
}

/** Adds a question, or updates it. An earlier try that may have been taken still may have been, so what it sent is kept. */
export function remember(open: readonly OpenQuestion[], attempt: TurnAttempt, sentAt: number, unsure: boolean): OpenQuestion[] {
  const before = findOpen(open, attempt);
  return [...open.filter((item) => item !== before),
    { attempt: before?.unsure ? before.attempt : attempt, sentAt, unsure: unsure || before?.unsure === true, held: before?.held === true }];
}

/**
 * What a chat read from the server says about the questions asked in it: those
 * still open, those answered, and the texts that must leave the message box.
 *
 * Stored turns carry no screen, so one the server refused as `changed` can look
 * like its own although another tab asked it. Its words leave the box, but it
 * is not taken as answered, so what was removed from it stays removed.
 *
 * A question the chat doesn't hold is let go, and its words asked again are a
 * new question about what is on screen. If the first request still arrives
 * before that one, the server refuses the second as `changed` and says so.
 */
export function settleWith(open: readonly OpenQuestion[], chat: ReloadConversationData, startKey?: string): { open: OpenQuestion[]; answered: TurnAttempt[]; taken: string[] } {
  const id = chat.conversation.id, taken: string[] = [], answered: TurnAttempt[] = [];
  const left = open.flatMap((item): OpenQuestion[] => {
    if (!askedIn(item.attempt, { id, startKey })) return [item];
    const stored = chat.turns.find((turn) => turn.turn === item.attempt.turn && turn.personText === item.attempt.message);
    if (!stored || stored.status === "failed") return [];
    taken.push(item.attempt.message);
    if (stored.status !== "pending") {
      if (item.unsure) answered.push(item.attempt);
      return [];
    }
    return [{ ...item, unsure: true, held: true, attempt: { ...item.attempt, conversationId: id, startKey: undefined, removed: item.unsure ? item.attempt.removed : null } }];
  });
  return { open: left, answered, taken };
}

/**
 * Leaving a chat: the questions that nobody can settle from the next one, and
 * the rest. A removal made for a lost one then lasts one more question, even if
 * its answer turns up later. The chip shows that, and nothing extra is sent.
 */
export function leaveBehind(open: readonly OpenQuestion[]): { open: OpenQuestion[]; lost: string[] } {
  const stays = (item: OpenQuestion) => item.held || !item.unsure;
  return { open: open.filter(stays), lost: open.filter((item) => !stays(item)).map((item) => item.attempt.message) };
}

/**
 * Whether the chat on screen still has a question without an answer, which leaving for another venue would drop: one
 * that Retry or Check again keeps, or one the server may have. One the server holds counts only while the thread shows
 * it unfinished: a later look can show its answer, and one held in another chat is found again there.
 */
export function unanswered(
  open: readonly OpenQuestion[], conversationId: string | null, entries: readonly { turn: number; pending?: boolean }[], failed: FailedAttempt | null,
): boolean {
  return (failed !== null && failed.kind !== "reload") || open.some((item) => item.unsure && (!item.held
    || (item.attempt.conversationId === conversationId && entries.some((entry) => entry.pending && entry.turn === item.attempt.turn))));
}
