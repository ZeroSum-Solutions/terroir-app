import { describe, expect, it } from "vitest";

import { CLAIM_WORDS_MAX, type Claim } from "@/domains/pilot/bottles/port";

import { checkTold } from "./claim-check";
import { uuid } from "./bottles-test-helpers";

const bottleId = uuid(1);
function check(values: Record<string, string>, entryId: string | null = null, says: Claim | null = null) {
  const form = new FormData();
  for (const [name, value] of Object.entries({ kind: "bought", source: "memory", confidence: "sure", ...values })) form.set(name, value);
  const checked = checkTold(bottleId, entryId, form, says, new Date("2026-12-26T12:00:00Z"));
  return "problems" in checked ? checked : checked.commands[0];
}

describe("what the form takes", () => {
  it.each<[Record<string, string>, string | null]>([
    [{}, null], [{ year: "2019" }, "2019"], [{ year: " 2019 " }, "2019"], [{ year: "2019", month: "05" }, "2019-05"], [{ year: "2020", month: "02", day: "29" }, "2020-02-29"], [{ year: "2026", month: "12", day: "27" }, "2026-12-27"],
  ])("takes the date %j", (values, when) => expect(check(values)).toMatchObject({ claim: { when } }));

  it.each<[Record<string, string>, string]>([
    [{ month: "05" }, "Add the year too"], [{ day: "05" }, "Add the year too"], [{ year: "2019", day: "05" }, "Add the month too"], [{ year: "2019", month: "02", day: "30" }, "isn’t in the calendar"],
    [{ year: "19" }, "Use a year"], [{ year: "1700", month: "01" }, "Use a year"], [{ year: "2027" }, "That year is still to come. Use one like 2019"], [{ year: "2919" }, "That year"],
    [{ year: "2919", month: "05", day: "07" }, "That year"], [{ year: "2026", month: "12", day: "28" }, "That date is still to come. Choose an earlier one"],
  ])("refuses the date %j", (values, words) => expect(check(values)).toMatchObject({ problems: { when: expect.stringContaining(words) } }));

  it("fills nothing in for the person", () => {
    expect(check({ kind: "", source: "", confidence: "" })).toEqual({ problems: { kind: "Choose what happened.", source: "Choose how you know.", confidence: "Choose how sure you are." } });
  });

  it("needs words only for something else, and cleans them", () => {
    expect(check({ kind: "other", words: " \t " })).toEqual({ problems: { words: "Say what happened." } });
    expect(check({ words: "Two\r\nlines\u0007 " })).toMatchObject({ claim: { words: "Two\nlines" } });
    expect(check({ words: "One\ttwo\vthree\ffour\u0085five" })).toMatchObject({ claim: { words: "One two three four five" } });
    expect(check({ words: "cut \ud83c" })).toMatchObject({ claim: { words: "cut" } });
    // Counted as the port does, so an emoji is two.
    for (const [letter, most] of [["é", CLAIM_WORDS_MAX], ["🍷", CLAIM_WORDS_MAX / 2]] as const) {
      expect(check({ words: letter.repeat(most) })).toMatchObject({ claim: { words: letter.repeat(most) } });
      expect(check({ words: letter.repeat(most + 1) })).toEqual({ problems: { words: `Use at most ${CLAIM_WORDS_MAX} characters.` } });
    }
  });

  it("is a new line, or other words for the one that it names", () => {
    const claim = { kind: "gift", when: null, words: null, source: "memory", confidence: "sure" };
    expect(check({ kind: "gift" })).toEqual({ kind: "add_claim", bottleId, claim });
    expect(check({ kind: "gift" }, uuid(2))).toEqual({ kind: "correct_claim", bottleId, entryId: uuid(2), claim });
  });

  it("writes nothing when the line says the same already", () => {
    const says: Claim = { kind: "gift", when: "2019-05", words: "Two\nlines", source: "memory", confidence: "sure" };
    const same = { kind: "gift", year: "2019", month: "05", words: " Two\r\nlines " };
    expect(check(same, uuid(2), says)).toEqual({ problems: { kind: "It says all this already. Change something, or cancel." } });
    for (const [name, value] of [["kind", "bought"], ["month", ""], ["words", "Two"], ["source", "paper"], ["confidence", "likely"]]) expect(check({ ...same, [name]: value }, uuid(2), says)).toMatchObject({ kind: "correct_claim" });
  });
});
