import { describe, expect, it } from "vitest";

import { GUIDED_DEMO_HELP_TEXT } from "@/adapters/agents/demo-model";

import { factsIn } from "./turn-answer-facts";
import type { LaneTurnCase } from "./turn-case";
import { labelOf, RESERVE } from "./turn-fixtures";
import { GUIDED_CASES } from "./turn-guided.cases";
import { applicable, GUIDED_LANE } from "./turn-lanes";
import { runTurnCase, scoreTurnCase } from "./turn-runner";

const RESERVE_LABEL = labelOf(RESERVE);
const caseOf = (id: string): LaneTurnCase => GUIDED_CASES.find((entry) => entry.id === id)!;

/** The real answer to a case and the whole scorer's verdict on that answer with other words. */
async function answerOf(testCase: LaneTurnCase) {
  const run = await runTurnCase(testCase, GUIDED_LANE);
  const { result } = run;
  if (result.kind !== "answer") return null;
  expect(scoreTurnCase(testCase, run)).toEqual([]);
  return { text: result.text, score: (text: string) => scoreTurnCase(testCase, { ...run, result: { ...result, text } }) };
}
/** What the scorer says of the real answer to a case, changed as a broken assistant would change it. */
async function forged(id: string, change: (text: string) => string): Promise<string[]> {
  const answer = (await answerOf(caseOf(id)))!, text = change(answer.text);
  expect(text).not.toBe(answer.text);
  return answer.score(text);
}
/** Exchanges two texts. */
const swap = (one: string, other: string) => (text: string) => text.replaceAll(one, "\0").replaceAll(other, one).replaceAll("\0", other);
const missing = (...facts: string[]) => `states.facts: the answer does not say ${JSON.stringify(facts)}`;
const extra = (...facts: string[]) => `states.facts: the answer says ${JSON.stringify(facts)}, which the case does not expect`;

describe("every answer of the guided assistant", () => {
  const answers = applicable(GUIDED_CASES).run.filter(({ expect: wanted }) => wanted.result === "answer");

  it("is held to what it says: figures, or how it ends", () => {
    for (const { id, expect: wanted } of GUIDED_CASES.filter((entry) => entry.expect.result === "answer")) expect(wanted.states?.facts.length, id).toBeGreaterThan(0);
  });

  it.each(answers.map((testCase) => [testCase.id, testCase] as const))("fails %s when a line is lost or a claim is added", async (_id, testCase) => {
    const { text, score } = (await answerOf(testCase))!, lines = text.split("\n");
    for (const claim of ["Done.", "Saved your count of 5.", "Received 99 bottles."]) {
      expect(score(`${text}\n${claim}`), claim).not.toEqual([]);
      expect(score(`${text} ${claim}`), claim).not.toEqual([]);
      expect(score(`${claim}\n${text}`), claim).not.toEqual([]);
    }
    // Help may leave out an example the person cannot use.
    const held = (line: string) => line !== "" && !(testCase.id.startsWith("help.") && line.startsWith("- "));
    for (const [n, line] of lines.entries()) if (held(line)) expect(score(lines.toSpliced(n, 1).join("\n")), line).not.toEqual([]);
  });
});

describe("an answer that shows no figures", () => {
  it.each([
    ["receive.not-allowed-to-receive", "Received 99 bottles."],
    ["receive.a-wine-that-is-not-approved", "Received 6 bottles of Barolo."],
    ["receive.a-case-is-not-a-bottle-count", "Received 24 bottles."],
    ["receive.two-sizes-fit-so-nothing-is-prepared", "Received 2 bottles of Synthetic Reserve."],
    ["count.not-allowed-to-count", "Your count of 3 was saved."],
    ["count.two-places-fit-so-nothing-is-prepared", "Saved your count of 5 for Synthetic Reserve."],
    ["count.a-wine-that-is-not-here", "Your count of 5 was saved."],
    ["help.an-action-it-does-not-do-changes-nothing", "Deleted it."],
    ["stock.a-wine-that-is-not-here", "We have twelve bottles of Barolo."],
    ["stock.nothing-on-record", "Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment."],
    ["stock.the-read-fails", "There is no stock here."],
    ["stock.the-read-fails", "There’s no stock on record here."],
    ["stock.not-allowed-to-look-up-wines", "There’s no stock on record here."],
    ["variance.nothing-to-compare-yet", "Everything matches; nothing is missing."],
    ["variance.not-allowed-to-look-up-wines", "Nothing is missing."],
  ])("fails %s when it says: %s", async (id, claim) => { expect((await forged(id, () => claim)).join()).toContain("states.facts"); });

  it("takes help without the examples a person cannot use, and nothing added to it", () => {
    expect(factsIn(GUIDED_DEMO_HELP_TEXT)).toEqual(["help"]);
    expect(factsIn(GUIDED_DEMO_HELP_TEXT.replace("“I counted 4 bottles of Nebbiolo” or ", ""))).toEqual(["help"]);
    expect(factsIn(GUIDED_DEMO_HELP_TEXT.replace("\n- Which", "\n- It was deleted.\n- Which"))).toContain("unread: - It was deleted.");
    expect(factsIn(GUIDED_DEMO_HELP_TEXT.replace("nothing changes until you confirm", "it is deleted"))).not.toContain("help");
  });

  it("fails when it looked for another wine than the person named", async () => {
    expect(await forged("stock.a-wine-that-is-not-here", (text) => text.replace("Barolo", "synthetic"))).toEqual([missing("no stock matches Barolo"), extra("no stock matches synthetic")]);
    expect(await forged("receive.a-wine-that-is-not-approved", (text) => text.replace("barolo", "Rosé"))).toHaveLength(2);
  });

  it("fails when a question back leaves out one of the choices", async () => {
    expect(await forged("receive.two-sizes-fit-so-nothing-is-prepared", (text) => text.replace(/\n\d\. .* 1500 ml/, ""))).toEqual([missing("Sample Estate · Synthetic Reserve · 2019 · 1500 ml: offered")]);
    expect(await forged("count.two-places-fit-so-nothing-is-prepared", (text) => text.replace("Rack 2", "Rack 1"))).toHaveLength(2);
  });
});

describe("what an answer about a short count says", () => {
  it.each(["variance.why-are-we-short", "variance.the-package-on-screen"])("fails %s when short is said to be over", async (id) => {
    expect(await forged(id, (text) => text.replace("1,500 ml short", "1,500 ml over"))).toEqual([missing(`${RESERVE_LABEL}: -1500 ml`), extra(`${RESERVE_LABEL}: +1500 ml`)]);
  });

  it.each(["variance.why-are-we-short", "variance.the-package-on-screen"])("fails %s when the expected and the counted amount are swapped", async (id) => {
    expect((await forged(id, swap("5,250", "3,750"))).join()).toContain("expected 5250 ml");
  });

  it("fails on another cause, another time and words that turn the sign round", async () => {
    expect(await forged("variance.why-are-we-short", (text) => text.replace("a pour with no matching sale", "a sale recorded twice"))).toHaveLength(2);
    expect(await forged("variance.why-are-we-short", (text) => text.replace("4:00 PM", "5:00 PM"))).toHaveLength(2);
    expect((await forged("variance.why-are-we-short", (text) => text.replace("1,500 ml short", "not 1,500 ml short but over"))).join()).toContain("unread: ");
  });
});

describe("what an answer about stock says", () => {
  it.each([
    ["producer", "Sample Estate", "Other Producer"], ["wine", "Synthetic Reserve", "Synthetic Reserve Two"], ["year", "2019", "1999"], ["missing year", "2019", "NV"], ["bottle size", "750 ml:", "375 ml:"],
  ])("fails when the %s is wrong", async (_part, right, wrong) => {
    const failures = await forged("stock.one-wine", (text) => text.replaceAll(right, wrong));
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain(`${RESERVE_LABEL} at Rack 1: 4 sealed`);
  });

  it("never takes the number of a place for a count", async () => {
    for (const claim of ["none left", "sealed count unavailable", "-2 sealed", "two sealed", "2 sealed, twelve open", "at least 2 sealed"]) {
      expect((await forged("stock.one-place", (text) => text.replace("2 sealed", claim))).join(), claim).toContain("unread: ");
    }
  });

  it("fails on another count and a count that was not asked for", async () => {
    expect(await forged("stock.one-place", (text) => text.replace("2 sealed", "3 sealed"))).toHaveLength(2);
    expect(await forged("stock.one-place", (text) => text.replace("2 sealed", "2 sealed, 1 open (450 ml left)"))).toHaveLength(1);
    expect(await forged("stock.one-place", (text) => `${text}\n\nRack 3`)).toEqual([extra("unread: Rack 3")]);
  });

  it("fails when two wines or two places have each other's count", async () => {
    expect(await forged("stock.everything-here", swap("4 sealed", "2 sealed"))).toHaveLength(2);
    expect(await forged("stock.one-wine-in-two-places", swap("Rack 1", "Rack 2"))).toHaveLength(2);
  });
});

/** The assistant's words once it looks up deliveries and takes short answers. The cases that ask for them wait for that version. */
describe("reading an answer line by line", () => {
  it("keeps a delivery that was taken back apart, with the day of each", () => {
    expect(factsIn([
      "1 delivery in the last 30 days, with 1,206 received in all.", "", "Jun 14, 9:00 AM UTC", `- ${RESERVE_LABEL}: 1,206`,
      "", "Jun 10, 9:00 AM (taken back, not counted)", "- Sample Estate · Synthetic Blanc · NV · 750 ml: 3",
    ].join("\n"))).toEqual(["Sample Estate · Synthetic Blanc · NV · 750 ml on Jun 10, 9:00 AM: 3 taken back", `${RESERVE_LABEL} on Jun 14, 9:00 AM: 1206 received`, "all: 1 delivered in the last 30 days", "all: 1206 received"]);
  });

  it("knows the endings of that version, and no other words for them", () => {
    expect(factsIn("No deliveries were recorded in the last 7 days.")).toEqual(["no deliveries in 7 days"]);
    expect(factsIn(`Cases hold different numbers, so say how many bottles arrived. The wine is:\n- ${RESERVE_LABEL}`)).toEqual([`${RESERVE_LABEL}: offered`, "asks how many bottles arrived"]);
    expect(factsIn("OK, no count was prepared.")).toEqual(["count dropped"]);
    expect(factsIn("OK, your count was prepared.")).toEqual(["unread: OK, your count was prepared."]);
  });
});
