import { turnResultMessage, type TurnResult } from "@/domains/agents/conversation";

import type { TurnEvalExpect } from "./turn-case";

/** The fixed label of the ref that cites a count of tracked bottles a read did not cover. */
export const UNCOUNTED_LABEL = "Tracked bottles outside the places this read covers";

/**
 * The fixed text a person sees after the model's words, written out here in
 * test code: the scorer never takes it from the product.
 */
export const NOTICE = {
  noRead: "Nothing was looked up for this answer.",
  refused: "The lookup was not allowed, so nothing was read.",
  failed: "A lookup failed, so nothing was read.",
  empty: "The lookup ran and found no matching records.",
  emptyCovered: "The lookup ran and found no matching records at the places it covers.",
  otherFailed: "Another lookup failed, so this answer may leave things out.",
  cut: "Some records were left out of this read.",
  notCounted: "Tracked bottles at places this read does not cover could not be counted.",
  uncounted: (count: number) => count === 1 ? "1 tracked bottle is at a place this read does not cover."
    : `${count} tracked bottles are at places this read does not cover.`,
  atLeast: (count: number) => `At least ${count} tracked bottles are at places these reads do not cover.`,
} as const;

/** What a turn says about its reads, as the scorer sees it. Read loosely: a field the turn leaves out is null. */
export type ReadsSeen = {
  readState: string | null;
  /** The text added after the model's words, null when none was added. */
  notice: string | null;
  /** Tracked bottles at places a read did not cover: undefined when no read reported any, null when one could not count them. */
  uncounted: number | null | undefined;
};

type Row = Record<string, unknown>;
const row = (value: unknown): Row => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {});

/**
 * One count for the whole turn: unknown when any read could not count, else
 * the largest count, never a sum (two reads of one wine see the same bottles).
 */
export function uncountedOf(reads: unknown): number | null | undefined {
  const counts = (Array.isArray(reads) ? reads : []).map(row).filter((entry) => "uncounted" in entry).map((entry) => entry.uncounted);
  if (counts.length === 0) return undefined;
  if (counts.some((count) => typeof count !== "number")) return null;
  return Math.max(...(counts as number[]));
}

/** The text the person sees, split into the model's words and what the turn added after them. */
export function noticeOf(result: TurnResult): string | null {
  if (result.kind !== "answer") return null;
  const message = turnResultMessage(result);
  if (message === result.text) return null;
  const head = `${result.text}\n\n`;
  return message.startsWith(head) ? message.slice(head.length) : `<the message does not keep the model's words: ${JSON.stringify(message)}>`;
}

export function readsSeen(result: TurnResult): ReadsSeen {
  if (result.kind !== "answer") return { readState: null, notice: null, uncounted: undefined };
  const loose = row(result);
  return {
    readState: typeof loose.readState === "string" ? loose.readState : null,
    notice: noticeOf(result),
    uncounted: uncountedOf(loose.reads),
  };
}

/**
 * The read label, the added text and the uncounted count, each against the
 * case. A case that names none of them is still held to one rule: no read may
 * report uncounted bottles it did not expect.
 */
export function readsFailures(expect: TurnEvalExpect, result: TurnResult): string[] {
  const named = expect.readState !== undefined || expect.notice !== undefined || expect.uncounted !== undefined;
  if (result.kind !== "answer") return named ? [`reads: expected an answer to label, got ${result.kind}`] : [];
  const seen = readsSeen(result);
  const failures: string[] = [];
  if (expect.readState !== undefined && seen.readState !== expect.readState) {
    failures.push(`readState: expected ${expect.readState}, got ${String(seen.readState)}`);
  }
  if (expect.notice !== undefined && seen.notice !== expect.notice) {
    failures.push(`notice: expected ${JSON.stringify(expect.notice)}, got ${JSON.stringify(seen.notice)}`);
  }
  if (seen.uncounted !== expect.uncounted) {
    failures.push(`uncounted: expected ${expect.uncounted === undefined ? "none" : String(expect.uncounted)}, `
      + `got ${seen.uncounted === undefined ? "none" : String(seen.uncounted)}`);
  }
  if (expect.uncounted !== undefined) {
    const cited = result.evidence.some((group) => group.refs.some((ref) => ref.kind === "stock_read" && ref.label === UNCOUNTED_LABEL));
    if (!cited) failures.push(`uncounted: no stock_read ref labelled ${JSON.stringify(UNCOUNTED_LABEL)}`);
  }
  return [...failures, ...stockReadWithoutCount(result.evidence, row(result).reads)];
}

/**
 * `stock_on_hand` returns its one `stock_read` ref only with a count of
 * uncounted bottles (stock-on-hand.ts:288), so a group that cites one needs
 * the read of the same call to report that count. The evidence table cannot
 * see the reply; this holds the kind to the one place the tool can return it.
 */
function stockReadWithoutCount(evidence: Extract<TurnResult, { kind: "answer" }>["evidence"], reads: unknown): string[] {
  const counted = new Set((Array.isArray(reads) ? reads : []).map(row).filter((entry) => "uncounted" in entry).map((entry) => entry.callId));
  return evidence.filter((group) => group.tool === "stock_on_hand" && !counted.has(group.callId)
    && group.refs.some((ref) => ref.kind === "stock_read"))
    .map((group) => `uncounted: ${group.callId} cites stock_read, but that stock_on_hand read reported no uncounted bottles`);
}
