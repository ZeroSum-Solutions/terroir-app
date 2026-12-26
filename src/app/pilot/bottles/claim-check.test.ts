import { describe, expect, it } from "vitest";

import { CLAIM_WORDS_MAX } from "@/domains/pilot/bottles/port";

import { checkClaim } from "./claim-check";

function check(values: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries({ kind: "bought", source: "memory", confidence: "sure", ...values })) form.set(name, value);
  return checkClaim(form, new Date("2026-12-26T12:00:00Z"));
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
    // Counted as the port and the database do, so one emoji is one.
    for (const letter of ["é", "🍷"]) {
      expect(check({ words: letter.repeat(CLAIM_WORDS_MAX) })).toMatchObject({ claim: { words: letter.repeat(CLAIM_WORDS_MAX) } });
      expect(check({ words: letter.repeat(CLAIM_WORDS_MAX + 1) })).toEqual({ problems: { words: `Use at most ${CLAIM_WORDS_MAX} characters.` } });
    }
  });
});
