import { describe, expect, it } from "vitest";

import type { LaneTurnCase, TurnEvalExpect } from "./turn-case";
import { GUIDED_CASES } from "./turn-guided.cases";
import { GUIDED_LANE } from "./turn-lanes";
import { runTurnCase } from "./turn-runner";
import { figuresIn, statesFailures } from "./turn-states-score";

const caseOf = (id: string): LaneTurnCase => GUIDED_CASES.find((entry) => entry.id === id)!;

/** The real answer to a case, changed as a broken assistant would change it, and what the scorer says of it. */
async function forged(id: string, change: (text: string) => string): Promise<string[]> {
  const testCase = caseOf(id);
  const { result } = await runTurnCase(testCase, GUIDED_LANE);
  if (result.kind !== "answer") throw new Error("the case gives no answer");
  const text = change(result.text);
  expect(text).not.toBe(result.text);
  expect(statesFailures(testCase.expect as TurnEvalExpect, result)).toEqual([]);
  return statesFailures(testCase.expect as TurnEvalExpect, { ...result, text });
}
/** Exchanges two texts. */
const swap = (one: string, other: string) => (text: string) => text.replaceAll(one, "\0").replaceAll(other, one).replaceAll("\0", other);

describe("what an answer about a short count states", () => {
  it.each(["variance.why-are-we-short", "variance.the-package-on-screen"])("fails %s when short is said to be over", async (id) => {
    const failures = await forged(id, (text) => text.replace("1,500 ml short", "1,500 ml over"));
    expect(failures).toEqual([
      "states.figures: the answer does not carry [\"Synthetic Reserve: -1500 ml\"]",
      "states.figures: the answer carries [\"Synthetic Reserve: +1500 ml\"], which the records do not say",
    ]);
  });

  it.each(["variance.why-are-we-short", "variance.the-package-on-screen"])("fails %s when the expected and the counted amount are swapped", async (id) => {
    expect((await forged(id, swap("5,250", "3,750"))).join()).toContain("expected 5250 ml");
  });

  it("fails when the explained part goes missing", async () => {
    expect(await forged("variance.why-are-we-short", (text) => text.replace(/\n {2}May be .*/, ""))).toEqual(["states.figures: the answer does not carry [\"Synthetic Reserve: may be explained 750 ml\"]"]);
  });
});

describe("what an answer about stock states", () => {
  it("never takes the number of a place for a count", async () => {
    expect(await forged("stock.one-place", (text) => text.replace("2 sealed", "none left"))).toEqual(["states.figures: the answer does not carry [\"Synthetic Blanc at Rack 2: 2 sealed\"]"]);
  });

  it("fails on another count, a count that was not asked for, and a number with no meaning it knows", async () => {
    expect(await forged("stock.one-place", (text) => text.replace("2 sealed", "3 sealed"))).toHaveLength(2);
    expect(await forged("stock.one-place", (text) => text.replace("2 sealed", "2 sealed, 1 open"))).toEqual(["states.figures: the answer carries [\"Synthetic Blanc at Rack 2: 1 open\"], which the records do not say"]);
    expect(await forged("stock.one-place", (text) => `${text}\nThat makes 12 bottles.`)).toEqual(["states.figures: the answer carries [\"all: unread 12\"], which the records do not say"]);
    expect(await forged("stock.a-wine-that-is-not-here", (text) => `${text} There are 4 sealed.`)).toHaveLength(1);
  });

  it("fails when two wines or two places have each other's count", async () => {
    expect(await forged("stock.everything-here", swap("4 sealed", "2 sealed"))).toHaveLength(2);
    expect(await forged("stock.one-wine-in-two-places", swap("Rack 1", "Rack 2"))).toHaveLength(2);
  });
});

describe("reading the figures of an answer", () => {
  it("leaves out years, sizes, places and times, and keeps a delivery that was taken back apart", () => {
    expect(figuresIn([
      "1 delivery in the last 30 days, with 1,206 received in all.", "", "Jun 14, 9:00 AM", "- Sample Estate · Synthetic Reserve · 2019 · 750 ml: 1,206",
      "", "Jun 10, 9:00 AM (taken back, not counted)", "- Sample Estate · Synthetic Blanc · NV · 1,500 ml: 3",
    ].join("\n"))).toEqual(["Synthetic Blanc: 3 taken back", "Synthetic Reserve: 1206 received", "all: 1 delivered", "all: 1206 received"]);
  });
});
