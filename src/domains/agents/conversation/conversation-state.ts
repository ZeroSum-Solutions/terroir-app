import type { TurnHistoryMessage, TurnResult } from "./ports";
import { historyReply } from "./read-labels";

/**
 * Conversation state the server keeps, as pure rules. Migration 0171 applies
 * the same admission table under a row lock on the conversation
 * (`public.pilot_agent_conversation_begin`); its SQL suite mirrors the rows of
 * `decideAdmission` one for one. The route asks the store to begin a turn
 * BEFORE it builds context or calls the model, so only an admitted turn does
 * any work, and a replay returns what was stored.
 */

/** A pending turn this old may be admitted again with the same request (its first attempt is presumed lost). */
export const STALE_PENDING_MS = 120_000;
/** History sent to the model: the newest answered turns, two entries each, inside the former request caps. */
export const HISTORY_TURN_LIMIT = 10;
export const HISTORY_TEXT_LIMIT = 1500;
/** Turns a reload returns, newest last. */
export const RELOAD_TURN_LIMIT = 50;
/** Chats a list returns, newest first, and how much of each first question it shows (code points). */
export const CHAT_LIST_LIMIT = 20;
export const CHAT_QUESTION_LIMIT = 80;
/** The longest reply a turn stores, in code points (0171 `reply_text`). */
export const REPLY_TEXT_LIMIT = 8000;

export type StoredTurnStatus = "pending" | "answered" | "failed";
export type StoredResultKind = "answer" | "proposal" | "refused" | "failed";

/** One stored turn as the admission table sees it. */
export type StoredTurnState = Readonly<{ requestHash: string; status: StoredTurnStatus; admittedAt: number }>;

export type AdmissionInput = Readonly<{
  /** The highest turn the conversation has admitted; 0 for a new conversation. */
  lastTurn: number;
  turn: number;
  requestHash: string;
  /** The stored row for `turn`, when there is one. */
  stored: StoredTurnState | null;
  now: number;
}>;

/**
 * - `admitted`: the next turn, or a pending turn whose first attempt is presumed lost (`readmitted`).
 * - `replay`: the same request again; return the stored outcome, call nothing.
 * - `in_progress`: the same request is still running.
 * - `changed`: a stored turn with a different request.
 * - `skipped`: a turn after the next one.
 * - `stale`: an earlier turn that is not stored.
 */
export type Admission =
  | { outcome: "admitted"; readmitted: boolean }
  | { outcome: "replay" }
  | { outcome: "in_progress" }
  | { outcome: "changed" }
  | { outcome: "skipped" }
  | { outcome: "stale" };
export type AdmissionOutcome = Admission["outcome"];

/** The admission table. Pure; the database applies the same rows under a lock. */
export function decideAdmission(input: AdmissionInput): Admission {
  const { lastTurn, turn, requestHash, stored, now } = input;
  if (turn > lastTurn + 1) return { outcome: "skipped" };
  if (turn === lastTurn + 1) return { outcome: "admitted", readmitted: false };
  if (!stored) return { outcome: "stale" };
  if (stored.requestHash !== requestHash) return { outcome: "changed" };
  if (stored.status !== "pending") return { outcome: "replay" };
  return now - stored.admittedAt >= STALE_PENDING_MS ? { outcome: "admitted", readmitted: true } : { outcome: "in_progress" };
}

/** The plain sentence for each refused admission; the route answers 409 with it. */
export const ADMISSION_REFUSALS: Readonly<Record<"in_progress" | "changed" | "skipped" | "stale", string>> = {
  in_progress: "This message is still being answered. Wait a moment, then reload the conversation.",
  changed: "This turn was already sent with a different message. Reload the conversation to continue.",
  skipped: "An earlier message in this conversation is missing. Reload the conversation to continue.",
  stale: "This message is older than the conversation. Reload the conversation to continue.",
};

/** What a turn's request hash covers: the turn number, the message and the screen it was sent from. */
export type TurnRequestShape = Readonly<{
  turn: number;
  message: string;
  screen: Readonly<{ route: string; entity?: Readonly<{ kind: string; id: string }> }>;
}>;

const HASH_LABEL = "terroir.agent.turn-request.v1";

/** SHA-256 (lowercase hex) of the canonical request: a fixed-order JSON array, so key order cannot change it. */
export async function requestHash(request: TurnRequestShape): Promise<string> {
  const canonical = JSON.stringify([
    HASH_LABEL, request.turn, request.message, request.screen.route,
    request.screen.entity?.kind ?? null, request.screen.entity?.id ?? null,
  ]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A stored turn as reads return it. */
export type StoredTurn = Readonly<{
  turn: number;
  status: StoredTurnStatus;
  personText: string;
  replyText: string | null;
  resultKind: StoredResultKind | null;
  proposalId: string | null;
}>;

const clip = (text: string, limit = HISTORY_TEXT_LIMIT) => {
  const points = Array.from(text);
  return points.length <= limit ? text : points.slice(0, limit).join("");
};

/**
 * Model history from stored turns, never from the request: answered turns
 * before `beforeTurn`, oldest first, the newest HISTORY_TURN_LIMIT of them, each
 * text clipped to HISTORY_TEXT_LIMIT code points. Pending and failed turns are
 * left out: the model only sees what a person was actually answered. The stored
 * reply keeps the server's read sentences (a retry returns it byte for byte);
 * they are taken off before clipping, so the model sees only its own words.
 * The one that says wine facts were used is put back, for `redactMessage`.
 * A reply that unanswered turns came after carries what they said, as
 * `unanswered`: no provider is sent it. `interrupted` adds one whose words never
 * reached the server.
 */
export function historyFromTurns(turns: readonly StoredTurn[], beforeTurn: number, interrupted = false): TurnHistoryMessage[] {
  const answered = turns.filter((turn) => turn.status === "answered" && turn.turn < beforeTurn && turn.replyText !== null)
    .sort((a, b) => a.turn - b.turn)
    .slice(-HISTORY_TURN_LIMIT);
  const said = new Map(turns.map((turn) => [turn.turn, clip(turn.personText)]));
  return answered.flatMap((turn, index) => {
    const between = (answered[index + 1]?.turn ?? beforeTurn) - turn.turn - 1;
    const unanswered = Array.from({ length: Math.min(between, HISTORY_TURN_LIMIT) }, (_, after) => said.get(turn.turn + after + 1) ?? "");
    if (interrupted && index === answered.length - 1) unanswered.push("");
    return [
      { role: "user" as const, text: clip(turn.personText) },
      { role: "assistant" as const, text: historyReply(turn.replyText!, (words) => clip(words)), ...(unanswered.length > 0 ? { unanswered } : {}) },
    ];
  });
}

/** A turn as a reload returns it. `overdue` marks one left unfinished for so long that its first attempt is presumed lost. */
export type ReloadableTurn = StoredTurn & Readonly<{ overdue?: true }>;
export type StoredConversation = Readonly<{ id: string; lastTurn: number; turns: ReloadableTurn[] }>;

/** One of the caller's chats as the list shows it. `startKey` is the key the caller's own browser made for it. */
export type StoredChat = Readonly<{ id: string; startKey: string; createdAt: string; lastTurn: number; firstQuestion: string }>;

/** A first question on one line, at most CHAT_QUESTION_LIMIT code points with the mark that says it was cut. */
export function chatQuestion(personText: string): string {
  const line = personText.replace(/\s+/g, " ").trim();
  return Array.from(line).length <= CHAT_QUESTION_LIMIT ? line : `${clip(line, CHAT_QUESTION_LIMIT - 1).trimEnd()}…`;
}

/** Stored when an answered turn's message is blank, since an answered turn always keeps reply text. */
const EMPTY_REPLY = "No reply text.";

/** What a stopped turn says; the sheet knows a stopped turn by it after a reload. */
export const TURN_STOPPED_TEXT = "This was stopped before it was answered. Nothing was prepared or changed.";

/** What a turn says when it ends with no answer and a proposal it may have made couldn't be looked up. */
export const TURN_UNSURE_TEXT = "This wasn’t finished, but something may have been prepared. Look on Today before you ask again.";

/** What a finished turn stores: an answer, proposal or refusal is answered; a turn failure is failed. */
export function turnCompletion(result: TurnResult, message: string): Pick<CompleteTurn, "status" | "replyText" | "resultKind" | "proposalId"> {
  const replyText = message.trim().length > 0 ? clip(message, REPLY_TEXT_LIMIT) : null;
  switch (result.kind) {
    case "answer":
    case "refused":
      return { status: "answered", replyText: replyText ?? EMPTY_REPLY, resultKind: result.kind, proposalId: null };
    case "proposal":
      return { status: "answered", replyText: replyText ?? EMPTY_REPLY, resultKind: "proposal", proposalId: result.proposal.id };
    case "failed":
      return { status: "failed", replyText, resultKind: "failed", proposalId: null };
  }
}

/** A turn that ended before or outside the model loop (a thrown error, a refused or mismatched context). */
export const FAILED_TURN: Pick<CompleteTurn, "status" | "replyText" | "resultKind" | "proposalId"> =
  { status: "failed", replyText: null, resultKind: null, proposalId: null };

/** The scope and owner a store call is made for; the database re-derives and checks all of it from the session. */
export type ConversationScope = Readonly<{ businessId: string; venueId: string }>;

export type BeginTurn = Readonly<{
  conversationId: string;
  /** Sent only on turn 1 of a new conversation; creates the conversation, idempotently for the same owner. */
  startKey: string | null;
  turn: number;
  requestHash: string;
  personText: string;
}>;

/** What the store answers to a begin: an admission, plus the stored outcome on a replay. */
export type BeginResult =
  | { outcome: "admitted"; readmitted: boolean; lastTurn: number }
  | { outcome: "replay"; stored: StoredTurn }
  | { outcome: "in_progress" | "changed" | "skipped" | "stale" };

export type CompleteTurn = Readonly<{
  conversationId: string;
  turn: number;
  requestHash: string;
  status: Exclude<StoredTurnStatus, "pending">;
  replyText: string | null;
  resultKind: StoredResultKind | null;
  proposalId: string | null;
}>;

/** Why the store refused, distinct from a fault. */
export type ConversationRefusalCode = "unavailable" | "turn_closed" | "invalid";

export class ConversationRefusal extends Error {
  constructor(readonly code: ConversationRefusalCode, options?: { cause?: unknown }) {
    super(code, options);
    this.name = "ConversationRefusal";
  }
}

/** The server-held conversation, as the turn and conversation routes use it. Implemented in the adapters. */
export type ConversationStore = {
  begin(scope: ConversationScope, request: BeginTurn): Promise<BeginResult>;
  complete(scope: ConversationScope, request: CompleteTurn): Promise<void>;
  /** The newest answered turns before `beforeTurn` (at most HISTORY_TURN_LIMIT), oldest first, for model history. Newest unanswered ones come with them when some are missing in between. */
  history(scope: ConversationScope, conversationId: string, beforeTurn: number): Promise<StoredTurn[]>;
  /** How one turn stands, by its number, or null when the caller has no such turn. */
  find(scope: ConversationScope, conversationId: string, turn: number): Promise<(Omit<StoredTurnState, "admittedAt"> & Pick<StoredTurn, "personText">) | null>;
  /** The newest `limit` turns, or the newest before `beforeTurn`, oldest first; null when the caller has no such conversation. */
  read(scope: ConversationScope, conversationId: string, limit: number, beforeTurn?: number): Promise<StoredConversation | null>;
  /** The caller's newest `limit` chats in this venue, newest first. */
  list(scope: ConversationScope, limit: number): Promise<StoredChat[]>;
  /** Deletes the caller's conversation and its turns; proposals and stock are untouched. */
  forget(scope: ConversationScope, conversationId: string): Promise<boolean>;
};
