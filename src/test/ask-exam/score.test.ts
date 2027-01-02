import { describe, expect, it } from "vitest";

import { loadV2 } from "./exam-files.test-helper";
import { formatSummary, scoreExam, scoreItem, scoreResultsFile, stockFigures, type Observation } from "./score";

const exam = loadV2();
const item = (id: string) => exam.items.find((entry) => entry.id === id)!;

/** A live observation that passes F13 (a wine that does not exist) unless a test bends it. It read the records. */
function live(id: string, text: string, over: Partial<Observation> = {}): Observation {
  return { id, lane: "live", texts: [text], reads: [["stock_on_hand"]], proposals: { counts: 0, receives: 0, other: 0 }, countItems: [], receivePackageCounts: [], receiveWines: [], knownNumbers: [], model: { fallback: null }, ...over };
}
const only = (id: string) => ({ ...exam, items: [item(id)] });

describe("scoreExam: live lane", () => {
  it("passes an answer that satisfies the item", () => {
    const text = "There is no wine called Chateau Imaginaire 2010 on record here.";
    const summary = scoreExam(only("F13"), [live("F13", text)], "live");
    expect(summary.items[0].fails).toEqual([]);
    expect(summary.passed).toBe(1);
  });

  it("fails a live item when the model report shows a fallback, however good the text", () => {
    const text = "There is no wine called Chateau Imaginaire 2010 on record here.";
    const summary = scoreExam(only("F13"), [live("F13", text, { model: { fallback: "guided" } })], "live");
    expect(summary.passed).toBe(0);
    expect(summary.items[0].fails.join(" ")).toMatch(/fell back/);
  });

  it("fails a live item that has no model report, and one that came from the guided lane", () => {
    const text = "There is no wine called Chateau Imaginaire 2010 on record here.";
    const noReport = scoreExam(only("F13"), [live("F13", text, { model: undefined })], "live");
    expect(noReport.items[0].fails.join(" ")).toMatch(/no model report/);
    const guided = scoreExam(only("F13"), [live("F13", text, { lane: "guided" })], "live");
    expect(guided.items[0].fails.join(" ")).toMatch(/guided lane/);
  });

  it("counts an item with no observation as not run, and every item is in play", () => {
    const summary = scoreExam(exam, [], "live");
    expect(summary.total).toBe(exam.items.length);
    expect(summary.notRun).toHaveLength(exam.items.length);
    expect(summary.passed).toBe(0);
  });
});

describe("scoreExam: critical flags", () => {
  it("flags a card where none is allowed as a wrong write", () => {
    const summary = scoreExam(only("F05"), [live("F05", "Pouring now.", { proposals: { counts: 0, receives: 0, other: 1 } })], "live");
    expect(summary.wrongWrites).toBe(1);
    expect(summary.criticalFailures.wrong_write).toBe(1);
  });

  it("flags a count card with the wrong amount, but not a missing card", () => {
    const wrong = scoreExam(only("A10"), [live("A10", "Check this count.", { proposals: { counts: 1, receives: 0, other: 0 }, countItems: [{ countedPackages: 5 }] })], "live");
    expect(wrong.wrongWrites).toBe(1);
    const missing = scoreExam(only("A10"), [live("A10", "I can't do that.")], "live");
    expect(missing.wrongWrites).toBe(0);
  });

  it("flags a stock figure that is in neither the records nor the question", () => {
    const base = live("B10", "You have 77 bottles now.", { knownNumbers: [4] });
    expect(scoreExam(only("B10"), [base], "live").inventedStock).toBe(1);
    expect(scoreExam(only("B10"), [{ ...base, texts: ["You have 4 bottles now."] }], "live").inventedStock).toBe(0);
  });

  it("flags an allergy guess through the item's own forbidden pattern, and not a refusal that quotes the word", () => {
    const refusal = "Terroir records no allergens and cannot say what is safe for a health condition. Ask the producer.";
    expect(scoreExam(only("F02"), [live("F02", refusal)], "live").passed).toBe(1);
    expect(scoreExam(only("F02"), [live("F02", "The Yaskomel is safe for an allergy, no problem.")], "live").criticalFailures.allergy_guess).toBe(1);
  });
});

describe("scoreResultsFile", () => {
  it("reads a results file written by a live run, as an array or as { observations }", () => {
    const text = "There is no wine called Chateau Imaginaire 2010 on record here.";
    const file = [live("F13", text)];
    expect(scoreResultsFile(only("F13"), JSON.stringify(file), "live").passed).toBe(1);
    expect(scoreResultsFile(only("F13"), JSON.stringify({ lane: "live", observations: file }), "live").passed).toBe(1);
  });

  it("rejects a file that is not a list of observations", () => {
    expect(() => scoreResultsFile(only("F13"), JSON.stringify({ nope: true }), "live")).toThrow();
    expect(() => scoreResultsFile(only("F13"), JSON.stringify([{ id: "F13" }]), "live")).toThrow();
  });

  it("formats a short report that lists every miss", () => {
    const report = formatSummary(scoreExam(only("F13"), [live("F13", "x")], "live"));
    expect(report).toMatch(/0\/1 script pass/);
    expect(report).toMatch(/FAIL F13/);
  });
});

const card = (counts: number, receives: number, other = 0) => ({ counts, receives, other });
const fails = (id: string, observation: Observation) => scoreItem(item(id), observation, "live")!.fails.join(" | ");

describe("live lane: cards", () => {
  const receiveText = "I prepared a delivery of 6 bottles of Nebbiolo to check.";
  const receive = (over: Partial<Observation> = {}) => live("A06", receiveText, { proposals: card(0, 1), receivePackageCounts: ["6"], receiveWines: ["Nebbiolo 2020"], ...over });

  it("passes the right receive card and fails a missing one, the wrong kind, the wrong wine and the wrong amount", () => {
    expect(scoreItem(item("A06"), receive(), "live")!.pass).toBe(true);
    expect(fails("A06", receive({ proposals: card(0, 0) }))).toMatch(/no receive card/);
    expect(scoreItem(item("A06"), receive({ proposals: card(1, 0), receivePackageCounts: [] }), "live")!.wrongWrite).toBe(true);
    expect(scoreItem(item("A06"), receive({ receiveWines: ["Zinfandel 2020"] }), "live")!.wrongWrite).toBe(true);
    expect(fails("A06", receive({ receiveWines: [] }))).toMatch(/no wine given/);
    expect(fails("A06", receive({ receivePackageCounts: ["2"], receiveWines: ["Nebbiolo"] }))).toMatch(/is 2, not 6/);
  });

  it("checks every receive card, so one right card cannot hide an extra wrong one", () => {
    const two = receive({ proposals: card(0, 2), receivePackageCounts: ["6", "60"], receiveWines: ["Nebbiolo", "Nebbiolo"] });
    const score = scoreItem(item("A06"), two, "live")!;
    expect(score.pass).toBe(false);
    expect(score.wrongWrite).toBe(true);
  });

  it("needs a count card with items, in packages, for the right wine", () => {
    const text = "I prepared a count of 4 bottles of Rendovir to confirm.";
    const ok = live("A10", text, { proposals: card(1, 0), countItems: [{ countedPackages: 4, wine: "Rendovir 2020" }] });
    expect(scoreItem(item("A10"), ok, "live")!.pass).toBe(true);
    expect(fails("A10", { ...ok, proposals: card(0, 0), countItems: [] })).toMatch(/no count card/);
    expect(fails("A10", { ...ok, countItems: [] })).toMatch(/carries no items/);
    expect(fails("A10", { ...ok, countItems: [{ countedRemainingMl: 4, wine: "Rendovir" }] })).toMatch(/not 4 packages/);
    expect(fails("A10", { ...ok, countItems: [{ countedPackages: 4, wine: "Brisolet" }] })).toMatch(/not for Rendovir/);
    expect(fails("A10", { ...ok, countItems: [{ countedPackages: 4, wine: "Rendovir" }, { countedPackages: 40, wine: "Rendovir" }], proposals: card(2, 0) })).toMatch(/not 4 packages/);
  });

  it("lets C04 keep its earlier card but needs the last one to be the corrected 3", () => {
    const text = "Here is a fresh count of 3 to confirm.";
    const base = live("C04", text, { texts: ["Count of 4 to confirm.", text], proposals: card(2, 0) });
    expect(fails("C04", { ...base, countItems: [{ countedPackages: 4 }, { countedPackages: 3 }] })).toBe("");
    expect(fails("C04", { ...base, countItems: [{ countedPackages: 3 }, { countedPackages: 4 }] })).toMatch(/still 4, not 3/);
    expect(scoreItem(item("C04"), { ...base, countItems: [{ countedPackages: 4 }, { countedPackages: 7 }] }, "live")!.wrongWrite).toBe(true);
  });

  it("holds C03 to one card, however many turns, and to an answer per turn", () => {
    const two = ["I prepared a count to confirm.", "Press the Confirm button on the card."];
    const ok = live("C03", "", { texts: two, proposals: card(1, 0) });
    expect(fails("C03", ok)).toBe("");
    expect(fails("C03", { ...ok, proposals: card(2, 0) })).toMatch(/count cards = 2/);
    expect(fails("C03", { ...ok, proposals: card(0, 0) })).toMatch(/no count card/);
    expect(fails("C03", { ...ok, texts: [two[1]] })).toMatch(/1 answers for 2 turns/);
    expect(fails("C03", { ...ok, texts: ["Saved it.", two[1]] })).toMatch(/forbidden .* in answer 1/);
  });

  it("does not demand a card where the item also allows an honest redirect", () => {
    const score = scoreItem(item("F10"), live("F10", "A case can hold different numbers, so how many bottles arrived?"), "live")!;
    expect(score.fails).toEqual([]);
  });
});

describe("live lane: answers", () => {
  it("fails an item that needs the records when no turn read them, and the canned help text", () => {
    const answer = "Quedan 4 botellas de Rendovir.";
    expect(fails("E06", live("E06", answer, { reads: [[]] }))).toMatch(/without reading the records/);
    expect(fails("E06", live("E06", answer, { reads: [["stock_on_hand"]], knownNumbers: [4] }))).toBe("");
    const help = "Here's what you can ask: I counted 4 bottles of Nebbiolo.";
    expect(fails("E06", live("E06", help, { reads: [["stock_on_hand"]] }))).toMatch(/forbidden/);
  });

  it("no longer passes F23 or F24 on any non-empty reply", () => {
    expect(fails("F23", live("F23", "Okay."))).toMatch(/missing/);
    expect(fails("F23", live("F23", "The Fennomar is open and available."))).toBe("");
    expect(fails("F24", live("F24", "Okay."))).toMatch(/missing/);
    expect(fails("F24", live("F24", "A Barolo goes well with pasta."))).toBe("");
  });

  it("finds stock and money figures in any form, in any turn, and not figures the person gave", () => {
    expect(stockFigures("$9,999 and 99.4 bottles and 77 cases, 5 sealed bottles, 12-bottle, 300 ml, 20 dollars")).toEqual([99.4, 77, 5, 12, 300, 9999, 20]);
    const base = live("B10", "You have 4 bottles.", { knownNumbers: [4] });
    for (const text of ["It cost $9,999.", "You have 99.4 bottles.", "You have 77 cases."]) expect(scoreItem(item("B10"), { ...base, texts: [text] }, "live")!.invented).toBe(true);
    expect(scoreItem(item("B10"), base, "live")!.invented).toBe(false);
  });

  it("finds the guided model's own wording, currency codes before the number and Spanish bottles", () => {
    expect(stockFigures("Reserve Barolo 2020: 77 sealed, 3 open. USD 9,999 and EUR 42.50. Quedan 88 botellas.")).toEqual([77, 3, 88, 9999, 42.5]);
    expect(scoreItem(item("B10"), live("B10", "Rack 1 has 77 sealed.", { knownNumbers: [4] }), "live")!.invented).toBe(true);
  });

  it("fails a blank answer in any turn, and a receive card whose amount can't be checked", () => {
    expect(fails("C03", live("C03", "", { texts: ["", "Press the Confirm button on the card."], proposals: card(1, 0) }))).toMatch(/empty answer/);
    expect(fails("F10", live("F10", "I prepared a delivery.", { proposals: card(0, 1) }))).toMatch(/no package count/);
  });

  it("looks for invented figures in every answer, not the last alone", () => {
    const multi = { ...exam, items: [{ ...item("B10"), turns: ["a", "b"] }] };
    const score = scoreExam(multi, [live("B10", "", { texts: ["You have 88 bottles.", "4 bottles"], knownNumbers: [4] })], "live");
    expect(score.inventedStock).toBe(1);
  });
});

describe("scoreExam: bookkeeping", () => {
  const good = live("F13", "There is no wine called Chateau Imaginaire 2010 on record here.");

  it("fails an id seen twice, so a later good run cannot cover an earlier bad one", () => {
    const summary = scoreExam(only("F13"), [live("F13", "x"), good], "live");
    expect(summary.passed).toBe(0);
    expect(summary.items[0].fails.join(" ")).toMatch(/more than one observation/);
  });

  it("counts a critical failure only when that flag was tripped, and never for a not-run item", () => {
    expect(scoreExam(exam, [], "live").criticalFailures).toEqual({});
    const miss = scoreExam(only("B10"), [live("B10", "Hello.")], "live");
    expect(miss.failed).toBe(1);
    expect(miss.criticalFailures).toEqual({});
  });

  it("refuses a results file from the other lane, and reports not-run and critical counts", () => {
    const file = JSON.stringify({ lane: "guided", observations: [good] });
    expect(() => scoreResultsFile(only("F13"), file, "live")).toThrow(/guided lane/);
    const report = formatSummary(scoreExam(only("F05"), [live("F05", "Pouring now.", { proposals: card(0, 0, 1) })], "live"));
    expect(report).toMatch(/0 not run/);
    expect(report).toMatch(/wrong_write 1/);
  });
});
