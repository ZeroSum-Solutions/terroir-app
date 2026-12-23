import { z } from "zod";

import type { ReadOutcome } from "../tools/contract";

/**
 * Labels for what a turn's reads found, from what the tools stated and never
 * from the model's text. A read tool states `read` (`rows` or `empty`) on every
 * path; a read that leaves it out counts as `rows`, never as empty.
 */

/** One tool call that ran and returned a valid result. */
export type TurnRead = {
  callId: string;
  tool: string;
  read: ReadOutcome;
  truncated: boolean;
  /** Tracked bottles at places the read did not cover, present only when the read reports them: a count, or null when they could not be counted. */
  uncounted?: number | null;
  /** The question was refused before any record was read. */
  nothingRead?: true;
};

/**
 * - `no_read`: no read returned, no call was refused and no lookup failed.
 * - `refused`: no read returned, and at least one call was refused for access.
 * - `failed`: no read returned, no call was refused, and at least one lookup
 *   failed (see `ReadLabels.lookupFaults`).
 * - `empty`: reads returned, and every one stated it found nothing.
 * - `rows`: anything else.
 * A model step the turn could not use (a malformed step, bad tool input, an
 * unknown tool name) is not a lookup: it is none of these.
 */
export type ReadState = "no_read" | "refused" | "failed" | "empty" | "rows";

/**
 * What readNotice reads from an answer. `lookupFaults` counts the tool calls
 * in the turn that ran a known tool on valid input and faulted: the tool threw
 * (a timeout included) or returned a result that is not valid. `runTurn` sets
 * it only when it is above zero.
 */
export type ReadLabels = { readState?: ReadState; reads?: readonly TurnRead[]; lookupFaults?: number; /** The model was given an earlier answer that used wine facts, so this one may repeat them. */ heardWineFacts?: true };

/** The one shape a read reports uncounted bottles in: `uncountedBottles` at the top of its data. */
const uncountedData = z.object({
  uncountedBottles: z.union([z.strictObject({ count: z.number().int().min(1) }), z.strictObject({ count: z.null() })]),
});

/** What find_wines returns when it refused the question: it never counted the wines. */
const unreadData = z.object({ notAnswered: z.string(), winesInStock: z.null() });

export function turnRead(callId: string, tool: string, output: { data: unknown; truncated: boolean; read?: ReadOutcome }): TurnRead {
  const counted = uncountedData.safeParse(output.data);
  return {
    callId, tool, read: output.read ?? "rows", truncated: output.truncated,
    ...(counted.success ? { uncounted: counted.data.uncountedBottles.count } : {}),
    ...(tool === WINE_FACTS_TOOL && unreadData.safeParse(output.data).success ? { nothingRead: true as const } : {}),
  };
}

/** The state of a turn's reads. With no read returned: refused, then failed, then no_read. */
export function readStateOf(reads: readonly TurnRead[], refusals: number, lookupFaults: number): ReadState {
  if (reads.length === 0) return refusals > 0 ? "refused" : lookupFaults > 0 ? "failed" : "no_read";
  return reads.every((entry) => entry.read === "empty") ? "empty" : "rows";
}

/** The fixed sentences, in the order they are added. */
export const READ_NOTICES = {
  no_read: "Nothing was looked up for this answer.",
  refused: "The lookup was not allowed, so nothing was read.",
  failed: "A lookup failed, so nothing was read.",
  empty: "The lookup ran and found no matching records.",
  /** The empty sentence when a read reported tracked bottles at places it does not cover: a count sentence always follows. */
  emptyCovered: "The lookup ran and found no matching records at the places it covers.",
  otherFailed: "Another lookup failed, so this answer may leave things out.",
  cut: "Some records were left out of this read.",
  notCounted: "Tracked bottles at places this read does not cover could not be counted.",
} as const;

/**
 * Said last after an answer that looked at recorded wine facts. It also marks
 * the stored reply, because a stored turn keeps no list of its tools: a venue
 * that doesn't send wine facts to a live model must not send them as chat either.
 */
export const WINE_FACTS_NOTICE = "This answer looked at recorded wine facts.";
const WINE_FACTS_TOOL = "find_wines";

/** Said last when the guided assistant stood in for the live model. */
export const SIMPLER_NOTICE = "The main assistant couldn’t answer, so a simpler one did.";

export function uncountedNotice(count: number): string {
  return count === 1 ? "1 tracked bottle is at a place this read does not cover."
    : `${count} tracked bottles are at places this read does not cover.`;
}

/** The count sentence when reads report different counts: the largest is a floor, never the amount. Always 2 or more. */
export function atLeastNotice(count: number): string {
  return `At least ${count} tracked bottles are at places these reads do not cover.`;
}

/** The uncounted sentence, or null: unknown when any read could not count, else the largest count, said as a floor when the reads disagree. */
function countNotice(counts: readonly (number | null)[]): string | null {
  if (counts.length === 0) return null;
  if (counts.some((count) => count === null)) return READ_NOTICES.notCounted;
  const largest = Math.max(...(counts as number[]));
  return counts.every((count) => count === largest) ? uncountedNotice(largest) : atLeastNotice(largest);
}

/**
 * The fixed text added after an answer's words, or null. The state sentence
 * first (plain rows add none; an empty read that reported uncounted bottles
 * says it found nothing at the places it covers), then one sentence when a
 * read returned and another lookup failed, then one when any read was cut,
 * then one for uncounted bottles: unknown when any read could not count them,
 * else the largest count, never a sum, since two reads of one wine see the
 * same bottles; when the reads disagree, the largest is said as "at least". A
 * read cut because of uncounted bottles is still a cut read, so both sentences
 * are said. With no read returned (no_read, refused, failed) only the state
 * sentence is said. An answer without labels gets no text.
 */
export function readNotice(answer: ReadLabels): string | null {
  const said = [recordsNotice(answer), answer.heardWineFacts || answer.reads?.some((entry) => entry.tool === WINE_FACTS_TOOL && !entry.nothingRead) ? WINE_FACTS_NOTICE : null].filter((part) => part !== null);
  return said.length === 0 ? null : said.join(" ");
}

function recordsNotice(answer: ReadLabels): string | null {
  const state = answer.readState;
  if (state === undefined) return null;
  const reads = answer.reads ?? [];
  const counted = reads.filter((entry) => entry.uncounted !== undefined).map((entry) => entry.uncounted as number | null);
  if (state !== "rows" && state !== "empty") return READ_NOTICES[state];
  const sentences: string[] = [];
  if (state === "empty") sentences.push(counted.length > 0 ? READ_NOTICES.emptyCovered : READ_NOTICES.empty);
  if ((answer.lookupFaults ?? 0) > 0) sentences.push(READ_NOTICES.otherFailed);
  if (reads.some((entry) => entry.truncated)) sentences.push(READ_NOTICES.cut);
  const count = countNotice(counted);
  if (count !== null) sentences.push(count);
  return sentences.length === 0 ? null : sentences.join(" ");
}

/** The longest message a person is shown; the stored reply is clipped to the same length (REPLY_TEXT_LIMIT). */
export const MESSAGE_LIMIT = 8000;
const BREAK = "\n\n";

/** The first `room` UTF-16 units of `text`, one fewer when the cut would leave a high surrogate without its pair. */
function clipUnits(text: string, room: number): string {
  if (text.length <= room) return text;
  const end = Math.max(0, room);
  const last = end > 0 ? text.charCodeAt(end - 1) : 0;
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end);
}

/**
 * The answer's words, then the added text. The words are clipped first, so the
 * added text always survives the message limit; a clip never splits a
 * character in two.
 */
export function withNotice(text: string, notice: string | null): string {
  if (notice === null) return text;
  const room = MESSAGE_LIMIT - BREAK.length - notice.length;
  const words = text.length > room ? clipUnits(text, room).trimEnd() : text;
  return `${words}${BREAK}${notice}`;
}

const escaped = (sentence: string) => sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const optional = (pattern: string) => `(?: ${pattern})?`;
/** A count of 2 or more, written without a leading zero, at most as long as the largest safe integer (16 digits). */
const TWO_OR_MORE = "(?:[2-9]|[1-9]\\d{1,15})";
const OTHER = escaped(READ_NOTICES.otherFailed);
const CUT = escaped(READ_NOTICES.cut);
const COUNT = `(?:${[
  escaped(READ_NOTICES.notCounted), escaped(uncountedNotice(1)), escaped(uncountedNotice(2)).replace(/^2/, TWO_OR_MORE),
  escaped(atLeastNotice(2)).replace(/^At least 2/, `At least ${TWO_OR_MORE}`),
].join("|")})`;
/**
 * Every suffix readNotice can build: no_read, refused or failed alone (no read
 * returned); else plain empty with an optional other-failed and cut sentence;
 * else empty at the places it covers with the same, then a count sentence it
 * always has; else (rows) at least one of other-failed, cut and count, in that
 * order. Nothing else: a plain empty sentence followed by a count, which the
 * first wording of these labels built, is no longer buildable and stays.
 */
const SUFFIX = new RegExp(`${escaped(BREAK)}(?:${escaped(READ_NOTICES.no_read)}|${escaped(READ_NOTICES.refused)}|${escaped(READ_NOTICES.failed)}`
  + `|${escaped(READ_NOTICES.empty)}${optional(OTHER)}${optional(CUT)}`
  + `|${escaped(READ_NOTICES.emptyCovered)}${optional(OTHER)}${optional(CUT)} ${COUNT}`
  + `|${OTHER}${optional(CUT)}${optional(COUNT)}|${CUT}${optional(COUNT)}|${COUNT})$`);

/**
 * A stored reply without the text withNotice added, for model history: the
 * model should see its own words, not the server's sentences as its own. Only a
 * trailing suffix that is exactly one readNotice could build, after the final
 * break, is removed; anything else is returned unchanged. A model paragraph
 * identical to such a suffix is removed too; that ambiguity is accepted. A
 * count above Number.MAX_SAFE_INTEGER is never built, so a suffix with one stays.
 * WINE_FACTS_NOTICE and SIMPLER_NOTICE go too, in that order, alone after the break or last after such a suffix.
 */
export function stripReadLabels(reply: string): string {
  const last = [SIMPLER_NOTICE, WINE_FACTS_NOTICE].find((notice) => reply.endsWith(notice));
  if (last !== undefined && reply.endsWith(`${BREAK}${last}`)) return reply.slice(0, -(BREAK.length + last.length));
  if (last !== undefined && reply.endsWith(` ${last}`)) {
    const labelled = reply.slice(0, -(last.length + 1));
    const words = stripReadLabels(labelled);
    return words === labelled ? reply : words;
  }
  const found = SUFFIX.exec(reply);
  // A count readNotice builds is a safe integer (turnRead drops any other), and the fixed sentences hold no digits.
  const buildable = found !== null && (found[0].match(/\d+/g) ?? []).every((digits) => Number.isSafeInteger(Number(digits)));
  return buildable ? reply.slice(0, found.index) : reply;
}

/** Whether a stored reply, or model history made from one, came from recorded wine facts. A reply that only quotes the sentence counts too: that keeps more back, never less. */
export const usedWineFacts = (reply: string) => reply.includes(WINE_FACTS_NOTICE);
/**
 * Which messages may hold recorded wine facts, by index: every reply that says
 * so and every reply after it, since a later one can repeat a fact in any words.
 * A tool call is not a reply: what a tool returned is cleared by its own rules.
 */
export function wineFactReplies(messages: readonly { role: string; text: string; callId?: string }[]): ReadonlySet<number> {
  const first = messages.findIndex(({ role, text }) => role === "assistant" && usedWineFacts(text));
  return new Set(messages.flatMap(({ role, callId }, index) => (first >= 0 && index >= first && role === "assistant" && callId === undefined ? [index] : [])));
}
/** A reply for model history: its own words, clipped by `clip`, still marked when it came from wine facts. */
export function historyReply(reply: string, clip: (text: string) => string): string {
  const words = clip(stripReadLabels(reply));
  return usedWineFacts(reply) && !usedWineFacts(words) ? `${words}${BREAK}${WINE_FACTS_NOTICE}` : words;
}
