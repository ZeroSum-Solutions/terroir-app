import { describe, expect, it } from "vitest";

import { acceptedTurns, NameBook } from "./index";
import { TEST_NAMES } from "./names.test-helper";

const book = new NameBook(TEST_NAMES);
const yes = (turn: number, personText: string) => ({ turn, personText, accepted: true as const });
const no = (turn: number, personText: string) => ({ turn, personText });
/** The turns a provider may see with this question, by number, or null when it is refused. */
const kept = (turns: (ReturnType<typeof yes> | ReturnType<typeof no>)[], message: string, names = book) => acceptedTurns(turns, message, names)?.map(({ turn }) => turn) ?? null;

describe("which turns a provider may see", () => {
  const HILL = "How many Hill Red are left?";
  it("keeps only accepted turns, and refuses a question that is no stock work whatever came before", () => {
    expect(kept([yes(1, HILL), no(2, "Can she drink it?"), yes(3, "What about the Syrah?")], "And the Merlot?")).toEqual([1, 3]);
    expect(kept([yes(1, HILL)], "Is it vegan?")).toBeNull();
    expect(kept([], HILL)).toEqual([]);
  });

  it("counts a turn without the mark as refused, though its words would pass", () => {
    expect(kept([no(1, HILL)], "What about the Syrah?")).toBeNull();
    expect(kept([no(1, HILL)], "How many Syrah are left?")).toEqual([]);
  });

  it("reads every turn afresh: a mark does not carry words that don't pass now, or a follow-up to them", () => {
    expect(kept([yes(1, "Is Hill Red vegan?")], "What about the Syrah?")).toBeNull();
    expect(kept([yes(1, HILL), yes(2, "Is Hill Red vegan?")], "What about the Syrah?")).toBeNull();
    expect(kept([yes(1, "Is Hill Red vegan?"), yes(2, "What about the Syrah?")], "What is in stock?")).toEqual([]);
    expect(kept([yes(1, HILL)], "What about the Syrah?", new NameBook({ ...TEST_NAMES, wines: [{ producer: "Iron Colt", name: "Syrah" }] }))).toBeNull();
  });

  it("judges all the words of an earlier question, past where the history is cut", () => {
    expect(kept([yes(1, `${HILL}${" ".repeat(300)}Is it vegan?`)], "What about the Syrah?")).toBeNull();
    expect(kept([yes(1, `${HILL}${" ".repeat(1_600)}vegan`)], "What is in stock?")).toEqual([]);
  });

  it("refuses a follow-up whose first question is too old to be read", () => {
    const later = Array.from({ length: 50 }, (_, n) => yes(n + 2, "What about the Syrah?"));
    expect(kept(later, "And the Merlot?")).toBeNull();
    expect(kept([yes(1, HILL), ...later], "And the Merlot?")).toHaveLength(51);
  });
});
