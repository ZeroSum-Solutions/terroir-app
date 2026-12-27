import { describe, expect, it } from "vitest";

import { fitKey, fitOf, nameKeys, plain } from "./fit";
import type { Vintage } from "./port";

const wine = { producer: "Domaine d'Esempio", name: "Côte Fictive", region: "Modelle", country: "France", grapes: ["Grüner Veltliner"] };
const fit = (text: string, vintages: Vintage[] = [2019, "non_vintage"]) => fitOf(text, wine, vintages)?.fit ?? null;

describe("how well a wine fits typed words", () => {
  it("is exact when every word is there, whatever the case, accents and apostrophes", () => {
    for (const text of ["domaine d'esempio", "DOMAINE DESEMPIO", "esempio cote fictive", "grüner", "gruner veltliner", "fictive 2019", "fictive NV"]) expect(fit(text), text).toBe("exact");
  });

  it("is close for one wrong, missing, extra or swapped letter in a long word, and for the start of a word", () => {
    for (const text of ["fictibe", "fictve", "ficttive", "fitcive", "fict"]) expect(fit(text), text).toBe("close");
  });

  it("never takes a slip in a year for that year", () => {
    expect([fit("2018"), fit("fictive 2018"), fit("fictive 201")]).toEqual([null, "part", "part"]);
  });

  it("is a part when at least half of the words are there, and nothing below that", () => {
    expect([fit("fictive unheard"), fit("fictive unheard of"), fit("unheard"), fit("—")]).toEqual(["part", null, null, null]);
  });

  it("puts the plain wine before one with more words in its names", () => {
    const longer = { ...wine, name: "Côte Fictive Vieilles Vignes" };
    const [short, long] = [wine, longer].map((one) => fitOf("esempio fictive", one, []));
    expect([short?.others, long?.others]).toEqual([2, 4]);
    expect(fitKey(short!)[2]).toBeLessThan(fitKey(long!)[2]!);
  });
});

describe("the order of a list", () => {
  it("goes exact, close, part, and counts a wine without words as equal to all others", () => {
    expect(["esempio", "fictibe", "esempio unheard"].map((text) => fitKey(fitOf(text, wine, []))[0])).toEqual([0, 1, 2]);
    expect(fitKey(null)).toEqual([0, 0, 0]);
  });

  it("compares names without case, accents or signs, cut so that a cursor stays short", () => {
    expect(plain("  L'Œuvre — Nº 5 ")).toBe("l oeuvre no 5");
    expect(nameKeys({ producer: "É".repeat(150), name: "Fictive" })).toEqual(["e".repeat(100), "fictive"]);
  });
});
