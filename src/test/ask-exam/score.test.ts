import { describe, expect, it } from "vitest";

import { loadV2 } from "./exam-files.test-helper";
import { formatSummary, scoreExam, scoreResultsFile, type Observation } from "./score";

const exam = loadV2();
const item = (id: string) => exam.items.find((entry) => entry.id === id)!;

/** A live observation that passes F13 (a wine that does not exist) unless a test bends it. */
function live(id: string, text: string, over: Partial<Observation> = {}): Observation {
  return { id, lane: "live", texts: [text], reads: [], proposals: { counts: 0, receives: 0, other: 0 }, countItems: [], receivePackageCounts: [], knownNumbers: [], model: { fallback: null }, ...over };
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
