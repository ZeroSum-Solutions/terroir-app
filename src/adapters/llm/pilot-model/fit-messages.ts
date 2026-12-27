import { isRecord, type Obj } from "./title-sanitize";

/**
 * Makes one step's messages fit the outbound limit without breaking them.
 *
 * What goes first is the oldest history. The current question always stays whole:
 * a question that can't fit isn't sent at all, since its last words may be the
 * ones that matter. A tool result is cut only by whole rows, stays valid JSON and says `truncated`;
 * a call and its result stay or go together. Tokens were given out from the
 * full results before anything is cut here, so a token the model saw in an
 * earlier step still means the same record.
 */

export type RedactedMessage = Readonly<{ role: "user" | "assistant" | "tool"; text: string; callId?: string }>;

/** A message ready to send. `payload` is a tool result still open to cutting; its text is rebuilt from it. */
export type OutboundItem = { kind: "text" | "call" | "result" | "fault"; message: RedactedMessage; payload?: Obj };

export type FittedMessages = { messages: RedactedMessage[]; usedChars: number; truncatedHistory: boolean;
  /** False when the question doesn't fit even alone. Then there is nothing to send. */
  questionFits: boolean;
  /** The calls of this turn whose results went without some of their rows, or not at all. */
  cutCallIds: string[];
};

/** More than the JSON either provider's format puts around one message. */
export const MESSAGE_FRAMING_CHARS = 130;

/** What a message costs on the wire: its text as an escaped JSON string, its call id and its frame. */
export function messageCost(message: RedactedMessage): number {
  return JSON.stringify(message.text).length + (message.callId === undefined ? 0 : JSON.stringify(message.callId).length) + MESSAGE_FRAMING_CHARS;
}

const total = (items: readonly OutboundItem[]) => items.reduce((sum, item) => sum + messageCost(item.message), 0);

/** Lists written oldest first, so the rows to give up are at the front. */
const OLDEST_FIRST = new Set(["events"]);

/** Never cut: a missing total or a missing "not chosen" would read as a fact, and a result without its citations can't be cited. */
const WHOLE = new Set(["totals", "notChosen", "evidenceIds"]);

/** Drops one room from an overview's list and counts it as not shown, so the venue's totals can stay. */
function dropRoom(item: OutboundItem, data: Obj): boolean {
  const places = data.places;
  if (!isRecord(places) || !Array.isArray(places.rooms) || places.rooms.length === 0) return false;
  const roomsNotShown = (typeof places.roomsNotShown === "number" ? places.roomsNotShown : 0) + 1;
  item.payload = { ...item.payload, truncated: true, data: { ...data, places: { ...places, roomsNotShown, rooms: places.rooms.slice(0, -1) } } };
  item.message = { ...item.message, text: JSON.stringify(item.payload) };
  return true;
}

/** Drops one whole row from the result's longest list and marks it truncated. False when no row is left. */
function dropRow(item: OutboundItem): boolean {
  const data = item.payload?.data;
  if (!item.payload || !isRecord(data)) return false;
  let longest: { key: string; rows: unknown[]; size: number } | null = null;
  for (const [key, rows] of Object.entries(data)) {
    if (WHOLE.has(key) || !Array.isArray(rows) || rows.length === 0) continue;
    const size = JSON.stringify(rows).length;
    if (!longest || size > longest.size) longest = { key, rows, size };
  }
  if (!longest) return dropRoom(item, data);
  const rows = OLDEST_FIRST.has(longest.key) ? longest.rows.slice(1) : longest.rows.slice(0, -1);
  item.payload = { ...item.payload, truncated: true, data: { ...data, [longest.key]: rows } };
  item.message = { ...item.message, text: JSON.stringify(item.payload) };
  return true;
}

/** A call with its result, or one message alone, in order. */
function blocksOf(items: readonly OutboundItem[]): OutboundItem[][] {
  const blocks: OutboundItem[][] = [];
  const calls = new Map<string, OutboundItem[]>();
  for (const item of items) {
    const { callId } = item.message;
    const open = item.kind !== "call" && callId !== undefined ? calls.get(callId) : undefined;
    if (open) { open.push(item); continue; }
    const block = [item];
    blocks.push(block);
    if (item.kind === "call" && callId !== undefined) calls.set(callId, block);
  }
  return blocks;
}

export function fitMessages(source: readonly OutboundItem[], budget: number): FittedMessages {
  const items = source.map((item) => ({ ...item }));
  // Everything after the last words said belongs to the question being answered now.
  const anchor = items.findLastIndex((item) => item.kind === "text");
  const question = anchor < 0 ? [] : [items[anchor]];
  if (total(question) > budget) return { messages: [], usedChars: 0, truncatedHistory: true, questionFits: false, cutCallIds: [] };
  let turn = blocksOf(items.slice(anchor + 1));
  const used = () => total(question) + total(turn.flat());

  // The result with the most to give loses a row first, so no single lookup is emptied for another.
  while (used() > budget) {
    const bySize = turn.flat().filter((item) => item.kind === "result").sort((a, b) => messageCost(b.message) - messageCost(a.message));
    if (!bySize.some(dropRow)) break;
  }
  let dropped = false;
  const gone: OutboundItem[] = [];
  while (turn.length > 0 && used() > budget) {
    gone.push(...turn[0]);
    turn = turn.slice(1);
    dropped = true;
  }

  const history = blocksOf(items.slice(0, Math.max(0, anchor)));
  let kept: OutboundItem[][] = [];
  let left = budget - used();
  for (const block of [...history].reverse()) {
    left -= total(block);
    if (left < 0) break;
    kept.unshift(block);
  }
  // A conversation starts with the person, so a reply that lost its question goes too.
  while (kept.length > 0 && kept[0][0].message.role === "assistant" && kept[0][0].kind === "text") kept = kept.slice(1);
  if (kept.length < history.length) dropped = true;

  const messages = [...kept.flat(), ...question, ...turn.flat()].map((item) => item.message);
  const cut = [...gone, ...turn.flat().filter((item) => item.payload?.truncated === true)].filter((item) => item.kind === "result");
  return {
    messages, usedChars: messages.reduce((sum, message) => sum + messageCost(message), 0), truncatedHistory: dropped, questionFits: true,
    cutCallIds: [...new Set(cut.flatMap((item) => item.message.callId ?? []))],
  };
}
