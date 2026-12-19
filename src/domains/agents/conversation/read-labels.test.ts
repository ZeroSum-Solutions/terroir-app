import { describe, expect, it } from "vitest";

import { REPLY_TEXT_LIMIT } from "./conversation-state";
import { turnResultMessage } from "./messages";
import type { TurnResult } from "./ports";
import { MESSAGE_LIMIT, READ_NOTICES, readNotice, readStateOf, turnRead, uncountedNotice, withNotice, type TurnRead } from "./read-labels";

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
