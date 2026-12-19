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
};

/**
 * - `no_read`: no call ran and none was refused.
 * - `refused`: no call ran, and at least one was refused for access.
 * - `empty`: calls ran, and every one stated it found nothing.
 * - `rows`: anything else.
 * A call that faulted neither ran nor was refused.
 */
export type ReadState = "no_read" | "refused" | "empty" | "rows";

/** The one shape a read reports uncounted bottles in: `uncountedBottles` at the top of its data. */
const uncountedData = z.object({
  uncountedBottles: z.union([z.strictObject({ count: z.number().int().min(1) }), z.strictObject({ count: z.null() })]),
});

export function turnRead(callId: string, tool: string, output: { data: unknown; truncated: boolean; read?: ReadOutcome }): TurnRead {
  const counted = uncountedData.safeParse(output.data);
  return {
    callId, tool, read: output.read ?? "rows", truncated: output.truncated,
    ...(counted.success ? { uncounted: counted.data.uncountedBottles.count } : {}),
  };
}

export function readStateOf(reads: readonly TurnRead[], refusals: number): ReadState {
  if (reads.length === 0) return refusals > 0 ? "refused" : "no_read";
  return reads.every((entry) => entry.read === "empty") ? "empty" : "rows";
}

/** The fixed sentences, in the order they are added. */
export const READ_NOTICES = {
  no_read: "Nothing was looked up for this answer.",
  refused: "The lookup was not allowed, so nothing was read.",
  empty: "The lookup ran and found no matching records.",
  cut: "Some records were left out of this read.",
  notCounted: "Tracked bottles at places this read does not cover could not be counted.",
} as const;

export function uncountedNotice(count: number): string {
  return count === 1 ? "1 tracked bottle is at a place this read does not cover."
    : `${count} tracked bottles are at places this read does not cover.`;
}

/**
 * The fixed text added after an answer's words, or null. The state sentence
 * first (plain rows add none), then one sentence when any read was cut, then
 * one for uncounted bottles: unknown when any read could not count them, else
 * the largest count, never a sum, since two reads of one wine see the same
 * bottles. A read cut because of uncounted bottles is still a cut read, so both
 * sentences are said. An answer without labels gets no text.
 */
export function readNotice(answer: { readState?: ReadState; reads?: readonly TurnRead[] }): string | null {
  if (answer.readState === undefined) return null;
  const reads = answer.reads ?? [];
  const sentences: string[] = [];
  if (answer.readState !== "rows") sentences.push(READ_NOTICES[answer.readState]);
  if (reads.some((entry) => entry.truncated)) sentences.push(READ_NOTICES.cut);
  const counts = reads.filter((entry) => entry.uncounted !== undefined).map((entry) => entry.uncounted);
  if (counts.some((count) => count === null)) sentences.push(READ_NOTICES.notCounted);
  else if (counts.length > 0) sentences.push(uncountedNotice(Math.max(...(counts as number[]))));
  return sentences.length === 0 ? null : sentences.join(" ");
}

/** The longest message a person is shown; the stored reply is clipped to the same length (REPLY_TEXT_LIMIT). */
export const MESSAGE_LIMIT = 8000;
const BREAK = "\n\n";

/**
 * The answer's words, then the added text. The words are clipped first, so the
 * added text always survives the message limit.
 */
export function withNotice(text: string, notice: string | null): string {
  if (notice === null) return text;
  const room = MESSAGE_LIMIT - BREAK.length - notice.length;
  const words = text.length > room ? text.slice(0, room).trimEnd() : text;
  return `${words}${BREAK}${notice}`;
}

const escaped = (sentence: string) => sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const STATE = escaped(READ_NOTICES.empty);
const CUT = escaped(READ_NOTICES.cut);
const COUNT = [
  escaped(READ_NOTICES.notCounted),
  escaped(uncountedNotice(1)),
  escaped(uncountedNotice(2)).replace(/^2/, "(?:[2-9]|[1-9]\\d+)"),
].join("|");
/** Every suffix readNotice can build: no_read and refused alone (no read ran), else an optional empty, cut and count sentence in that order. */
const SUFFIX = new RegExp(`${escaped(BREAK)}(?:${escaped(READ_NOTICES.no_read)}|${escaped(READ_NOTICES.refused)}|`
  + `${STATE}(?: ${CUT})?(?: (?:${COUNT}))?|${CUT}(?: (?:${COUNT}))?|(?:${COUNT}))$`);

/**
 * A stored reply without the text withNotice added, for model history: the
 * model should see its own words, not the server's sentences as its own. Only a
 * trailing suffix that is exactly one readNotice could build, after the final
 * break, is removed; anything else is returned unchanged. A model paragraph
 * identical to such a suffix is removed too; that ambiguity is accepted.
 */
export function stripReadLabels(reply: string): string {
  const found = SUFFIX.exec(reply);
  return found === null ? reply : reply.slice(0, found.index);
}
