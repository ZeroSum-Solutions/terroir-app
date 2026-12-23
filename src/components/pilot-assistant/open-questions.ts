import { TURN_UNSURE_TEXT } from "@/domains/agents/conversation/conversation-state";
import type { AssistantApiErrorOutcome, ReloadConversationData } from "./assistant-api";
import type { FailedAttempt, TurnAttempt } from "./turn-attempt";
import type { Gone } from "./use-drafts";

/** A question this browser asked and hasn't seen the end of. Held only in memory. */
export type OpenQuestion = Readonly<{
  attempt: TurnAttempt;
  sentAt: number;
  /** The server may have it, or may have prepared something for it. */
  unsure: boolean;
  /** Its chat was seen holding it unfinished. Then the thread shows it, not the message box. */
  held: boolean;
  /**
   * A first question whose chat wasn't found, or couldn't be looked for. Its
   * request may have reached the server or still will, so it only ever goes again
   * under the key it was asked with: under a new one, it could be prepared twice.
   */
  missing?: boolean;
  /** Missing because a check of who is here cut it off, so nobody has looked for it yet. */
  cutOff?: boolean;
  /** The person left the chat it was asked in, and was told that nobody knows how it ended. */
  left?: boolean;
  /** The server refused it as `changed`: what it holds under this number came from somewhere else. */
  refused?: boolean;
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
 * too, so a bottle chosen since would make it a different question. Words typed
 * in a chat that has started belong to that chat, whatever was asked elsewhere.
 */
export function heldBefore(open: readonly OpenQuestion[], attempt: TurnAttempt): TurnAttempt | null {
  const before = findOpen(open, attempt);
  if (before?.unsure) return before.attempt;
  if (attempt.conversationId) return null;
  // A new chat is how a person asks about something else, so once theirs was left it has to be about the same thing.
  const aboutTheSame = ({ screen }: TurnAttempt) => screen.entity?.kind === attempt.screen.entity?.kind && screen.entity?.id === attempt.screen.entity?.id;
  return open.find((item) => item.missing && item.attempt.message === attempt.message && (!item.left || aboutTheSame(item.attempt)))?.attempt ?? null;
}
/** Whether these words, asked in a chat that has started, may also be on the server in a chat of their own. */
export const alsoAlone = (open: readonly OpenQuestion[], attempt: TurnAttempt) =>
  attempt.conversationId !== undefined && open.some((item) => item.missing && item.attempt.message === attempt.message);
/** The words of a question, with the chat they were asked in. */
export const goneFrom = ({ conversationId, message }: TurnAttempt): Gone => ({ chat: conversationId ?? null, words: message });
/** Whether its chat was left, so that a new chat is no way to ask the same words afresh. */
export const wasLeft = (open: readonly OpenQuestion[], attempt: TurnAttempt) => findOpen(open, attempt)?.left === true;
/** Once a turn is answered, nothing else can take it. */
export const withoutTurn = (open: readonly OpenQuestion[], attempt: TurnAttempt) => open.filter((item) => !sameTurn(item.attempt, attempt));

/** Only these, a 400 and a 429 say for certain that the question was not taken. Any other failure can come after it was. */
const NOT_TAKEN = new Set(["changed", "skipped", "stale"]);
export function mayBeTaken(outcome: AssistantApiErrorOutcome): boolean {
  return outcome.status !== 400 && outcome.status !== 429 && !(outcome.code !== undefined && NOT_TAKEN.has(outcome.code));
}

/**
 * Adds a question, or updates it. An earlier try that may have been taken still may have been, so what it sent is kept. So is a refusal:
 * a later try that fails says nothing about whose question the server holds.
 */
export function remember(open: readonly OpenQuestion[], attempt: TurnAttempt, sentAt: number, unsure: boolean, refused = false): OpenQuestion[] {
  const before = findOpen(open, attempt);
  return [...open.filter((item) => item !== before),
    { ...before, attempt: before?.unsure ? before.attempt : attempt, sentAt, unsure: unsure || before?.unsure === true, held: before?.held === true, refused: refused || before?.refused === true }];
}

/**
 * After looking for a stopped question that the server doesn't hold. In a chat
 * that had started, the next question takes its number, so it can't be taken
 * twice and is let go. A first question is kept as missing, with every earlier
 * try under the same key.
 */
export function notFound(open: readonly OpenQuestion[], attempt: TurnAttempt, sentAt: number): OpenQuestion[] {
  if (attempt.conversationId) return remember(withoutTurn(open, attempt), attempt, sentAt, false);
  return remember(open, attempt, sentAt, true).map((item) => (item.unsure && sameTurn(item.attempt, attempt) ? { ...item, missing: true, cutOff: undefined } : item));
}

/**
 * What a chat read from the server says about the questions asked in it: those
 * still open, those answered, and the texts that must leave the message box.
 *
 * Stored turns carry no screen, so one the server refused as `changed` can look
 * like its own although another tab asked it. Its words leave the box, but it
 * is not taken as answered, so what was removed from it stays removed. One that
 * is unfinished isn't kept as ours either: sent again it would only be refused.
 *
 * A question the chat doesn't hold yet may still arrive. Its words asked again
 * are a new question about what is on screen, and take the same number, so the
 * server accepts only one of them. It is remembered until then, so that a later
 * read that finds it still takes its words out of the box. It is let go once
 * something else has its number.
 *
 * A failed one gives its words back, unless something may have been prepared.
 */
export function settleWith(open: readonly OpenQuestion[], chat: ReloadConversationData, startKey?: string): { open: OpenQuestion[]; answered: TurnAttempt[]; taken: Gone[] } {
  const id = chat.conversation.id, taken: Gone[] = [], answered: TurnAttempt[] = [];
  const left = open.flatMap((item): OpenQuestion[] => {
    if (!askedIn(item.attempt, { id, startKey })) return [item];
    const stored = chat.turns.find((turn) => turn.turn === item.attempt.turn && turn.personText === item.attempt.message);
    if (!stored) return item.attempt.turn > chat.conversation.lastTurn ? [{ attempt: item.attempt, sentAt: item.sentAt, unsure: false, held: false }] : [];
    if (stored.status === "failed" && stored.replyText !== TURN_UNSURE_TEXT) return [];
    taken.push(goneFrom(item.attempt));
    if (stored.status === "failed") return [];
    if (stored.status !== "pending") {
      if (item.unsure && !item.refused) answered.push(item.attempt);
      return [];
    }
    if (item.refused) return [];
    return [{ sentAt: item.sentAt, unsure: true, held: true, attempt: { ...item.attempt, conversationId: id, startKey: undefined, removed: item.unsure ? item.attempt.removed : null } }];
  });
  return { open: left, answered, taken };
}

/**
 * Leaving a chat: the questions kept, those whose words must leave the message
 * box, and whether there is one more that nobody knows the end of. A question
 * asked in a started chat waits with its words until that chat is opened again
 * and tells. A first question is kept as missing: asked again, it goes under its
 * own key.
 */
export function leaveBehind(open: readonly OpenQuestion[]): { open: OpenQuestion[]; gone: Gone[]; unknown: boolean } {
  const settled = (item: OpenQuestion) => item.held || !item.unsure;
  const lost = open.filter((item) => !settled(item) && (!item.missing || item.cutOff) && !item.left);
  return {
    open: open.map((item) => (settled(item) ? item : { ...item, left: true, missing: item.attempt.conversationId ? undefined : true })),
    gone: lost.filter((item) => !item.attempt.conversationId).map((item) => goneFrom(item.attempt)),
    unknown: lost.length > 0,
  };
}

/**
 * A check of who is here closes the sheet, which isn't leaving a chat: the person did nothing. A first question without a
 * known end keeps its words in the box and goes again only under its own key, whatever is on screen by then. A follow-up
 * waits in its chat, since the sheet comes back empty.
 */
export function interrupted(open: readonly OpenQuestion[]): { open: OpenQuestion[]; /** A follow-up waits in its chat. */ unknown: boolean; /** A first question can be asked again as it was. */ cutOff: boolean } {
  const behind = leaveBehind(open.filter((item) => item.attempt.conversationId));
  const first = open.filter((item) => !item.attempt.conversationId)
    .map((item): OpenQuestion => (item.unsure && !item.missing ? { ...item, missing: true, cutOff: true } : item));
  return { open: [...first, ...behind.open], unknown: behind.unknown, cutOff: first.some((item) => item.cutOff && !item.left) };
}

/**
 * Whether the chat on screen still has a question without an answer, which leaving for another venue would drop: one
 * that Retry or Check again keeps, or one the server may have. One the server holds counts only while the thread shows
 * it unfinished: a later look can show its answer, and one held in another chat is found again there. One that was left,
 * or looked for and not found, is no longer the last question of this chat, and doesn't count. It is kept until its own
 * chat is opened or it is asked again, but only as long as the sheet: following a link from a venue picked in the drawer
 * to that venue's own page starts the sheet over and drops it, as Stop has always done there.
 */
export function unanswered(
  open: readonly OpenQuestion[], conversationId: string | null, entries: readonly { turn: number; pending?: boolean }[], failed: FailedAttempt | null,
): boolean {
  return (failed !== null && failed.kind !== "reload") || open.some((item) => item.unsure && !item.left && !item.missing && (!item.held
    || (item.attempt.conversationId === conversationId && entries.some((entry) => entry.pending && entry.turn === item.attempt.turn))));
}
