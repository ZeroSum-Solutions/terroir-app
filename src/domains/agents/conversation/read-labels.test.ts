import { describe, expect, it } from "vitest";

import { REPLY_TEXT_LIMIT } from "./conversation-state";
import { turnResultMessage } from "./messages";
import type { TurnResult } from "./ports";
import {
  MESSAGE_LIMIT, READ_NOTICES, readNotice, readStateOf, stripReadLabels, turnRead, uncountedNotice, withNotice, type TurnRead,
} from "./read-labels";

const read = (overrides: Partial<TurnRead> = {}): TurnRead => ({ callId: "c1", tool: "stock_on_hand", read: "rows", truncated: false, ...overrides });
type Answer = Extract<TurnResult, { kind: "answer" }>;
const answer = (reads: TurnRead[], refusals = 0, text = "Two bottles."): Answer => ({ kind: "answer", text, grounded: reads.length > 0,
  refusals: [], evidence: [], evidenceTrimmed: false, reads, readState: readStateOf(reads, refusals) });

describe("read labels", () => {
  it("reads each state from the reads and the refusals, never from the words", () => {
    expect(readStateOf([], 0)).toBe("no_read");
    expect(readStateOf([], 2)).toBe("refused");
    expect(readStateOf([read({ read: "empty" }), read({ callId: "c2", read: "empty" })], 1)).toBe("empty");
    expect(readStateOf([read({ read: "empty" }), read({ callId: "c2" })], 0)).toBe("rows");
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
    expect(readNotice(answer([read({ read: "empty" })]))).toBe(READ_NOTICES.empty);
    expect(readNotice(answer([read()]))).toBeNull();
    expect(readNotice({})).toBeNull();
  });

  it("adds the cut sentence, then the count, in that order", () => {
    const reads = [read({ read: "empty", truncated: true, uncounted: 1 })];
    expect(readNotice(answer(reads))).toBe(`${READ_NOTICES.empty} ${READ_NOTICES.cut} 1 tracked bottle is at a place this read does not cover.`);
    expect(readNotice(answer([read({ truncated: true })]))).toBe(READ_NOTICES.cut);
  });

  it("says the largest count, never a sum, and says not counted when any read could not count", () => {
    expect(uncountedNotice(1)).toBe("1 tracked bottle is at a place this read does not cover.");
    expect(uncountedNotice(3)).toBe("3 tracked bottles are at places this read does not cover.");
    const two = [read({ truncated: true, uncounted: 2 }), read({ callId: "c2", truncated: true, uncounted: 5 })];
    expect(readNotice(answer(two))).toBe(`${READ_NOTICES.cut} ${uncountedNotice(5)}`);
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

  it("leaves an answer without labels as its words", () => {
    const bare: Answer = { kind: "answer", text: "Words only.", grounded: false, refusals: [], evidence: [], evidenceTrimmed: false };
    expect(turnResultMessage(bare)).toBe("Words only.");
  });
});

/** Every distinct suffix turnResultMessage can add, built through readNotice itself. */
function everyNotice(): string[] {
  const notices = new Set<string>([readNotice(answer([]))!, readNotice(answer([], 1))!]);
  for (const outcome of ["rows", "empty"] as const) {
    for (const truncated of [false, true]) {
      for (const uncounted of [undefined, null, 1, 2, 3, 9, 10, 12, 100, 4321]) {
        const notice = readNotice(answer([read({ read: outcome, truncated, ...(uncounted === undefined ? {} : { uncounted }) })]));
        if (notice !== null) notices.add(notice);
      }
    }
  }
  return [...notices];
}

describe("stripReadLabels", () => {
  it("takes every suffix turnResultMessage can add back off, leaving exactly the words", () => {
    const notices = everyNotice();
    // no_read and refused, then rows or empty, cut or not, and no count, unknown or one of eight counts, less plain rows.
    expect(notices).toHaveLength(2 + 2 * 2 * 10 - 1);
    for (const text of ["Two bottles.", "", "First paragraph.\n\nSecond paragraph.", "Ends with a break.\n\n", "Line one.\nLine two."]) {
      expect(stripReadLabels(turnResultMessage(answer([], 0, text)))).toBe(text);
      for (const notice of notices) expect(stripReadLabels(withNotice(text, notice))).toBe(text);
    }
  });

  it("returns the clipped words when the words were clipped to make room for the sentences", () => {
    const words = "word ".repeat(3000);
    for (const notice of everyNotice()) {
      const clipped = words.slice(0, MESSAGE_LIMIT - 2 - notice.length).trimEnd();
      expect(stripReadLabels(withNotice(words, notice))).toBe(clipped);
    }
  });

  it("leaves a reply untouched unless it ends with exactly a generated suffix after a break", () => {
    const { empty, cut, no_read, refused } = READ_NOTICES;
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
    ]) {
      expect(stripReadLabels(reply)).toBe(reply);
    }
  });

  it("takes off only the last suffix, so a words paragraph before it stays", () => {
    const { empty } = READ_NOTICES;
    expect(stripReadLabels(`Two bottles.\n\n${empty}\n\n${empty}`)).toBe(`Two bottles.\n\n${empty}`);
  });
});
