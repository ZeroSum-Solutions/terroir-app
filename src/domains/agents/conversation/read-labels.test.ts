import { describe, expect, it } from "vitest";

import { REPLY_TEXT_LIMIT } from "./conversation-state";
import { turnResultMessage } from "./messages";
import type { TurnResult } from "./ports";
import {
  MESSAGE_LIMIT, READ_NOTICES, SIMPLER_NOTICE, WINE_FACTS_NOTICE, atLeastNotice, historyReply, readNotice, readStateOf, stripReadLabels, turnRead, uncountedNotice, usedWineFacts, withNotice,
  type ReadLabels, type TurnRead,
} from "./read-labels";

const read = (overrides: Partial<TurnRead> = {}): TurnRead => ({ callId: "c1", tool: "stock_on_hand", read: "rows", truncated: false, ...overrides });
type Answer = Extract<TurnResult, { kind: "answer" }>;
const answer = (reads: TurnRead[], refusals = 0, text = "Two bottles.", lookupFaults = 0): Answer & ReadLabels => ({ kind: "answer", text,
  grounded: reads.length > 0, refusals: [], evidence: [], evidenceTrimmed: false, reads, readState: readStateOf(reads, refusals, lookupFaults),
  ...(lookupFaults > 0 ? { lookupFaults } : {}) });
/** A UTF-16 string with no lone surrogate, checked without the product's code. */
const wellFormed = (text: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
const GLASS = "\u{1F377}";

describe("read labels", () => {
  it("reads each state from the reads, the refusals and the failed lookups, never from the words", () => {
    expect(readStateOf([], 0, 0)).toBe("no_read");
    expect(readStateOf([], 2, 0)).toBe("refused");
    expect(readStateOf([], 0, 1)).toBe("failed");
    // Refused, then failed, then no_read: a refusal is the truer reason nothing was read.
    expect(readStateOf([], 1, 1)).toBe("refused");
    expect(readStateOf([read({ read: "empty" }), read({ callId: "c2", read: "empty" })], 1, 1)).toBe("empty");
    expect(readStateOf([read({ read: "empty" }), read({ callId: "c2" })], 0, 1)).toBe("rows");
  });

  it("takes the stated outcome, counts an unstated one as rows, and takes the count only from uncountedBottles", () => {
    expect(turnRead("c1", "t", { data: {}, truncated: false })).toEqual(read({ tool: "t" }));
    expect(turnRead("c1", "t", { data: { groups: [] }, truncated: true, read: "empty" })).toEqual(read({ tool: "t", read: "empty", truncated: true }));
    expect(turnRead("c1", "t", { data: { uncountedBottles: { count: 4 } }, truncated: true })).toMatchObject({ uncounted: 4 });
    expect(turnRead("c1", "t", { data: { uncountedBottles: { count: null } }, truncated: true })).toMatchObject({ uncounted: null });
    for (const data of [{ uncountedBottles: { count: 0 } }, { uncountedBottles: { count: "3" } }, { nested: { uncountedBottles: { count: 3 } } }, null, [1]]) {
      expect(turnRead("c1", "t", { data, truncated: false })).not.toHaveProperty("uncounted");
    }
  });

  it("says one fixed sentence per state, and nothing for plain rows", () => {
    expect(readNotice(answer([]))).toBe(READ_NOTICES.no_read);
    expect(readNotice(answer([], 1))).toBe(READ_NOTICES.refused);
    expect(readNotice(answer([], 0, "Two bottles.", 1))).toBe(READ_NOTICES.failed);
    expect(readNotice(answer([], 1, "Two bottles.", 1))).toBe(READ_NOTICES.refused);
    expect(readNotice(answer([read({ read: "empty" })]))).toBe(READ_NOTICES.empty);
    expect(readNotice(answer([read()]))).toBeNull();
    expect(readNotice({})).toBeNull();
  });

  it("says another lookup failed after the state sentence and before the cut, when a read returned", () => {
    expect(readNotice(answer([read()], 0, "Two bottles.", 1))).toBe(READ_NOTICES.otherFailed);
    expect(readNotice(answer([read({ read: "empty", truncated: true })], 0, "Two bottles.", 1)))
      .toBe(`${READ_NOTICES.empty} ${READ_NOTICES.otherFailed} ${READ_NOTICES.cut}`);
    expect(readNotice(answer([read({ truncated: true, uncounted: 2 })], 1, "Two bottles.", 1)))
      .toBe(`${READ_NOTICES.otherFailed} ${READ_NOTICES.cut} ${uncountedNotice(2)}`);
  });

  it("adds the cut sentence, then the count, in that order", () => {
    expect(readNotice(answer([read({ truncated: true })]))).toBe(READ_NOTICES.cut);
    expect(readNotice(answer([read({ truncated: true, uncounted: 1 })]))).toBe(`${READ_NOTICES.cut} 1 tracked bottle is at a place this read does not cover.`);
  });

  it("says an empty read found nothing only at the places it covers when it reported uncounted bottles", () => {
    expect(READ_NOTICES.emptyCovered).toBe("The lookup ran and found no matching records at the places it covers.");
    expect(readNotice(answer([read({ read: "empty", truncated: true, uncounted: 1 })])))
      .toBe(`${READ_NOTICES.emptyCovered} ${READ_NOTICES.cut} 1 tracked bottle is at a place this read does not cover.`);
    expect(readNotice(answer([read({ read: "empty", uncounted: null })]))).toBe(`${READ_NOTICES.emptyCovered} ${READ_NOTICES.notCounted}`);
    expect(readNotice(answer([read({ read: "empty" }), read({ callId: "c2", read: "empty", uncounted: 3 })])))
      .toBe(`${READ_NOTICES.emptyCovered} ${uncountedNotice(3)}`);
    // A plain empty read keeps the plain sentence, cut or not.
    expect(readNotice(answer([read({ read: "empty", truncated: true })]))).toBe(`${READ_NOTICES.empty} ${READ_NOTICES.cut}`);
  });

  it("says the largest count, never a sum, as at least N when the reads disagree, and not counted when any read could not count", () => {
    expect(uncountedNotice(1)).toBe("1 tracked bottle is at a place this read does not cover.");
    expect(uncountedNotice(3)).toBe("3 tracked bottles are at places this read does not cover.");
    expect(atLeastNotice(5)).toBe("At least 5 tracked bottles are at places these reads do not cover.");
    const same = [read({ truncated: true, uncounted: 5 }), read({ callId: "c2", truncated: true, uncounted: 5 })];
    expect(readNotice(answer(same))).toBe(`${READ_NOTICES.cut} ${uncountedNotice(5)}`);
    const two = [read({ truncated: true, uncounted: 2 }), read({ callId: "c2", truncated: true, uncounted: 5 })];
    expect(readNotice(answer(two))).toBe(`${READ_NOTICES.cut} ${atLeastNotice(5)}`);
    expect(readNotice(answer([read({ uncounted: 1 }), read({ callId: "c2", uncounted: 2 })]))).toBe(atLeastNotice(2));
    // A read that reports no uncounted bottles does not disagree with one that does.
    expect(readNotice(answer([read({ uncounted: 4 }), read({ callId: "c2" })]))).toBe(uncountedNotice(4));
    expect(readNotice(answer([...two, read({ callId: "c3", truncated: true, uncounted: null })]))).toBe(`${READ_NOTICES.cut} ${READ_NOTICES.notCounted}`);
  });

  it("puts the sentences after the words, and clips the words so the sentences survive the stored limit", () => {
    expect(MESSAGE_LIMIT).toBe(REPLY_TEXT_LIMIT);
    expect(turnResultMessage(answer([]))).toBe(`Two bottles.\n\n${READ_NOTICES.no_read}`);
    expect(turnResultMessage(answer([read()]))).toBe("Two bottles.");
    const long = turnResultMessage(answer([], 0, "word ".repeat(3000)));
    expect(long.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
    expect(long.endsWith(`word\n\n${READ_NOTICES.no_read}`)).toBe(true);
    expect(withNotice("text", null)).toBe("text");
  });

  it("never splits a character at the clip", () => {
    const words = `a${GLASS.repeat(5000)}`;
    const rooms = new Set<number>();
    for (const notice of everyNotice()) {
      const room = MESSAGE_LIMIT - 2 - notice.length;
      rooms.add(room % 2);
      const message = withNotice(words, notice);
      expect(wellFormed(message)).toBe(true);
      expect(message.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
      expect(message.endsWith(`${GLASS}\n\n${notice}`)).toBe(true);
      // The clip keeps every whole character that fits: one unit short only when the next one would be half a character.
      expect(message.length).toBe(MESSAGE_LIMIT - (room % 2 === 0 ? 1 : 0));
    }
    // Both parities ran, so a clip that lands inside a pair was exercised.
    expect([...rooms].sort()).toEqual([0, 1]);
  });

  it("keeps words that end exactly at the limit, and drops a character the limit would cut in half", () => {
    const notice = READ_NOTICES.no_read;
    const room = MESSAGE_LIMIT - 2 - notice.length;
    const exact = `${"a".repeat(room - 2)}${GLASS}`;
    expect(withNotice(exact, notice)).toBe(`${exact}\n\n${notice}`);
    expect(withNotice(exact, notice)).toHaveLength(MESSAGE_LIMIT);
    const over = `${"a".repeat(room - 1)}${GLASS}`;
    expect(withNotice(over, notice)).toBe(`${"a".repeat(room - 1)}\n\n${notice}`);
    expect(stripReadLabels(withNotice(exact, notice))).toBe(exact);
  });

  it("leaves an answer without labels as its words", () => {
    const bare: Answer = { kind: "answer", text: "Words only.", grounded: false, refusals: [], evidence: [], evidenceTrimmed: false };
    expect(turnResultMessage(bare)).toBe("Words only.");
  });
});

const COUNTS = [1, 2, 3, 9, 10, 12, 100, 4321];

/** Every distinct suffix turnResultMessage can add, built through readNotice itself. */
function everyNotice(): string[] {
  const notices = new Set<string>([readNotice(answer([]))!, readNotice(answer([], 1))!, readNotice(answer([], 0, "", 1))!]);
  // Each shape of uncounted report: none, not counted, one count, two reads that agree, two that disagree, a count and not counted.
  const reports: (number | null)[][] = [[], [null], ...COUNTS.map((n) => [n]), ...COUNTS.map((n) => [n, n]),
    ...COUNTS.filter((n) => n > 1).map((n) => [1, n]), ...COUNTS.map((n) => [n, null])];
  for (const outcome of ["rows", "empty"] as const) {
    for (const faults of [0, 1]) {
      for (const truncated of [false, true]) {
        for (const report of reports) {
          const reads = (report.length === 0 ? [undefined] : report).map((uncounted, index) => read({ callId: `c${index}`, read: outcome,
            truncated: truncated && index === 0, ...(uncounted === undefined ? {} : { uncounted }) }));
          const notice = readNotice(answer(reads, 0, "", faults));
          if (notice !== null) notices.add(notice);
        }
      }
    }
  }
  return [...notices];
}

/** The same suffixes written out from the grammar, without readNotice: what stripReadLabels must take off. */
function grammar(): string[] {
  const { cut, empty, emptyCovered, failed, no_read, notCounted, otherFailed, refused } = READ_NOTICES;
  const counts = [notCounted, ...COUNTS.map(uncountedNotice), ...COUNTS.filter((n) => n > 1).map(atLeastNotice)];
  const out: string[] = [no_read, refused, failed];
  for (const state of ["rows", "empty"]) {
    for (const other of [[], [otherFailed]]) {
      for (const cutPart of [[], [cut]]) {
        for (const count of [null, ...counts]) {
          const head = state === "rows" ? [] : [count === null ? empty : emptyCovered];
          const parts = [...head, ...other, ...cutPart, ...(count === null ? [] : [count])];
          if (parts.length > 0) out.push(parts.join(" "));
        }
      }
    }
  }
  return out;
}

const WORD_SHAPES = ["Two bottles.", "", "First paragraph.\n\nSecond paragraph.", "Ends with a break.\n\n", "Line one.\nLine two.",
  `A glass ${GLASS}.`, "At least 3 tracked bottles are at places these reads do not cover"];

describe("stripReadLabels", () => {
  it("takes every suffix turnResultMessage can add back off, leaving exactly the words", () => {
    const notices = everyNotice();
    // no_read, refused and failed; then rows or empty, another lookup failed or not, cut or not, and no count or one of 16 count sentences, less plain rows.
    expect(notices).toHaveLength(3 + 2 * 2 * 2 * 17 - 1);
    expect(new Set(notices)).toEqual(new Set(grammar()));
    for (const text of WORD_SHAPES) {
      expect(stripReadLabels(turnResultMessage(answer([], 0, text)))).toBe(text);
      for (const notice of notices) expect(stripReadLabels(withNotice(text, notice))).toBe(text);
    }
  });

  it("returns the clipped words when the words were clipped to make room for the sentences", () => {
    for (const words of ["word ".repeat(3000), `a${GLASS.repeat(5000)}`]) {
      for (const notice of everyNotice()) {
        const room = MESSAGE_LIMIT - 2 - notice.length;
        const end = /[\uD800-\uDBFF]/.test(words[room - 1]) ? room - 1 : room;
        expect(stripReadLabels(withNotice(words, notice))).toBe(words.slice(0, end).trimEnd());
      }
    }
  });

  it("leaves a reply untouched unless it ends with exactly a generated suffix after a break", () => {
    const { cut, empty, emptyCovered, failed, no_read, notCounted, otherFailed, refused } = READ_NOTICES;
    for (const reply of [
      "Two bottles.",
      "Two bottles.\n\nAsk again if you want the vintages.",
      `Two bottles.\n\nThe lookup ran and found no matching`,
      `Two bottles.\n\nSome records were left out`,
      `Two bottles.\n\n${empty}\n\nMore words.`,
      `Two bottles.\n\n${empty} Thanks.`,
      `Two bottles.\n\n${empty}\n`,
      `Two bottles.\n${empty}`,
      `Two bottles. ${empty}`,
      empty,
      "Two bottles.\n\nThe lookup ran and found no matching record.",
      "Two bottles.\n\n0 tracked bottles are at places this read does not cover.",
      "Two bottles.\n\n1 tracked bottles are at places this read does not cover.",
      "Two bottles.\n\n01 tracked bottles are at places this read does not cover.",
      "Two bottles.\n\n2 tracked bottle is at a place this read does not cover.",
      "Two bottles.\n\nThree tracked bottles are at places this read does not cover.",
      `Two bottles.\n\n${cut} ${empty}`,
      `Two bottles.\n\n${empty}  ${cut}`,
      `Two bottles.\n\n${no_read} ${cut}`,
      `Two bottles.\n\n${refused} ${empty}`,
      // failed stands alone: nothing follows it and it follows nothing.
      `Two bottles.\n\n${failed} ${cut}`,
      `Two bottles.\n\n${failed} ${otherFailed}`,
      `Two bottles.\n\n${empty} ${failed}`,
      `Two bottles.\n\n${failed} ${uncountedNotice(3)}`,
      // Another lookup failed comes only after a state sentence of a read that returned, and before the cut.
      `Two bottles.\n\n${no_read} ${otherFailed}`,
      `Two bottles.\n\n${refused} ${otherFailed}`,
      `Two bottles.\n\n${cut} ${otherFailed}`,
      `Two bottles.\n\n${otherFailed} ${empty}`,
      `Two bottles.\n\n${uncountedNotice(3)} ${otherFailed}`,
      `Two bottles.\n\n${otherFailed} ${otherFailed}`,
      // The covered empty sentence always has a count after it; the plain one never does.
      `Two bottles.\n\n${emptyCovered}`,
      `Two bottles.\n\n${emptyCovered} ${cut}`,
      `Two bottles.\n\n${emptyCovered} ${otherFailed}`,
      `Two bottles.\n\n${empty} ${atLeastNotice(3)}`,
      `Two bottles.\n\n${empty} ${otherFailed} ${uncountedNotice(3)}`,
      `Two bottles.\n\n${cut} ${emptyCovered} ${notCounted}`,
      // At least N: 2 or more, written plainly, in its own words, and last.
      "Two bottles.\n\nAt least 1 tracked bottles are at places these reads do not cover.",
      "Two bottles.\n\nAt least 0 tracked bottles are at places these reads do not cover.",
      "Two bottles.\n\nAt least 02 tracked bottles are at places these reads do not cover.",
      "Two bottles.\n\nAt least 3 tracked bottles are at places this read does not cover.",
      "Two bottles.\n\nat least 3 tracked bottles are at places these reads do not cover.",
      `Two bottles.\n\n${atLeastNotice(3)} ${cut}`,
      `Two bottles.\n\n${atLeastNotice(3)} ${uncountedNotice(3)}`,
      `Two bottles.\n\n${uncountedNotice(3)} ${atLeastNotice(3)}`,
    ]) {
      expect(stripReadLabels(reply)).toBe(reply);
    }
  });

  it("leaves a plain empty sentence followed by a count, which readNotice no longer builds", () => {
    const { cut, empty, notCounted, otherFailed } = READ_NOTICES;
    for (const uncounted of [null, 1, 3]) {
      for (const truncated of [false, true]) {
        const reads = [read({ read: "empty", truncated, uncounted })];
        const notice = readNotice({ readState: readStateOf(reads, 0, 0), reads })!;
        expect(notice === empty || notice.startsWith(`${empty} `)).toBe(false);
      }
    }
    for (const suffix of [`${empty} ${uncountedNotice(1)}`, `${empty} ${uncountedNotice(3)}`, `${empty} ${notCounted}`,
      `${empty} ${cut} ${uncountedNotice(1)}`, `${empty} ${cut} ${notCounted}`, `${empty} ${otherFailed} ${uncountedNotice(3)}`,
      `${empty} ${atLeastNotice(3)}`]) {
      for (const text of WORD_SHAPES) expect(stripReadLabels(`${text}\n\n${suffix}`)).toBe(`${text}\n\n${suffix}`);
    }
  });

  it("takes off a count up to the largest safe integer, and leaves a digit run past it, which readNotice never builds", () => {
    const { cut, emptyCovered } = READ_NOTICES;
    const max = Number.MAX_SAFE_INTEGER;
    expect(Object.values(READ_NOTICES).some((sentence) => /\d/.test(sentence))).toBe(false);
    expect(turnRead("c1", "stock_on_hand", { data: { uncountedBottles: { count: max + 1 } }, truncated: true }).uncounted).toBeUndefined();
    for (const reads of [[read({ truncated: true, uncounted: max })], [read({ uncounted: 2 }), read({ callId: "c2", uncounted: max })],
      [read({ read: "empty", truncated: true, uncounted: max })]]) {
      const notice = readNotice(answer(reads))!;
      expect(notice).toContain(String(max));
      for (const text of WORD_SHAPES) expect(stripReadLabels(withNotice(text, notice))).toBe(text);
    }
    for (const digits of [String(max + 1), "9999999999999999", "99999999999999999999", `1${"0".repeat(16)}`]) {
      for (const suffix of [`${digits} tracked bottles are at places this read does not cover.`,
        `At least ${digits} tracked bottles are at places these reads do not cover.`,
        `${cut} ${digits} tracked bottles are at places this read does not cover.`,
        `${emptyCovered} ${cut} At least ${digits} tracked bottles are at places these reads do not cover.`]) {
        const reply = `Words.\n\n${suffix}`;
        expect(stripReadLabels(reply), reply).toBe(reply);
      }
    }
  });

  it("takes off the simpler-assistant sentence, alone or after any suffix, and nothing else", () => {
    const { cut, empty, no_read } = READ_NOTICES;
    for (const text of WORD_SHAPES) {
      for (const notice of [SIMPLER_NOTICE, ...[no_read, empty, cut, `${cut} ${uncountedNotice(3)}`].map((label) => `${label} ${SIMPLER_NOTICE}`)]) {
        expect(stripReadLabels(withNotice(text, notice))).toBe(text);
      }
    }
    for (const reply of [SIMPLER_NOTICE, `Words. ${SIMPLER_NOTICE}`, `Words.\n\n${SIMPLER_NOTICE} More.`, `Words.\n\nOther words. ${SIMPLER_NOTICE}`,
      `Words.\n\n${SIMPLER_NOTICE} ${cut}`]) expect(stripReadLabels(reply)).toBe(reply);
    for (const label of ["", `${cut} `]) expect(stripReadLabels(withNotice("Hill Syrah.", `${label}${WINE_FACTS_NOTICE} ${SIMPLER_NOTICE}`))).toBe("Hill Syrah.");
  });

  it("takes off only the last suffix, so a words paragraph before it stays", () => {
    const { empty, failed } = READ_NOTICES;
    expect(stripReadLabels(`Two bottles.\n\n${empty}\n\n${empty}`)).toBe(`Two bottles.\n\n${empty}`);
    expect(stripReadLabels(`Two bottles.\n\n${failed}\n\n${failed}`)).toBe(`Two bottles.\n\n${failed}`);
  });

  it("marks an answer that read wine facts last, takes the mark off with the rest, and keeps it in history after a clip", () => {
    const wines = read({ tool: "find_wines" });
    expect(readNotice(answer([wines]))).toBe(WINE_FACTS_NOTICE);
    expect(readNotice(answer([{ ...wines, truncated: true }]))).toBe(`${READ_NOTICES.cut} ${WINE_FACTS_NOTICE}`);
    // A question about health is refused before a wine is read, so no fact was looked at.
    const refused = turnRead("c1", "find_wines", { data: { notAnswered: "health_or_diet", winesInStock: null }, truncated: false, read: "rows" });
    expect(readNotice(answer([refused]))).toBeNull();
    expect(readNotice(answer([refused, wines]))).toBe(WINE_FACTS_NOTICE);
    const clip = (text: string) => text.slice(0, 5);
    for (const reads of [[wines], [{ ...wines, truncated: true }], [{ ...wines, read: "empty" as const }]]) {
      const stored = turnResultMessage(answer(reads));
      expect(stripReadLabels(stored)).toBe("Two bottles.");
      expect(historyReply(stored, clip)).toBe(`Two b\n\n${WINE_FACTS_NOTICE}`);
      expect(usedWineFacts(historyReply(stored, clip))).toBe(true);
    }
    expect(historyReply(turnResultMessage(answer([read({ truncated: true })])), clip)).toBe("Two b");
    expect(stripReadLabels(`Two bottles. ${WINE_FACTS_NOTICE}`)).toBe(`Two bottles. ${WINE_FACTS_NOTICE}`);
  });
});
