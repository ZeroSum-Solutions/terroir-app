import { describe, expect, it } from "vitest";
import { evidenceNotes } from "@/domains/pilot/advice/evaluate";
import { embeddingText } from "./embedding-port";
import { explainWine, findWines } from "./find-wines";
import { FAMILIES, GRAPES } from "./grape-names";
import { plainText } from "./name-match";
import { leftOut, namesFor, wine } from "./wines.test-helper";

const recorded = (...sources: string[][]) => wine(1, { wineName: "Hill" }, ...sources.map(grapes => ({ grapes })));
const reasons = (query: string, ...sources: string[][]) => findWines([recorded(...sources)], query).matches.flatMap(m => m.reasons.map(r => r.text));

describe("a grape reason says only what the sources say", () => {
  it("names the agreed grape and not the rest of an entry", () => {
    const search = findWines([recorded(["Syrah"], ["60% Syrah / 40% Merlot"])], "syrah");
    expect(search.matches[0].reasons).toMatchObject([{ text: "Recorded grapes include Syrah.", assertionIds: [expect.any(String), expect.any(String)] }]);
  });
  it("keeps the colours of Grenache apart", () => {
    const split = recorded(["Grenache Noir"], ["Grenache Blanc"]);
    expect(findWines([split], "grenache noir")).toMatchObject({ matches: [], leftOut: [{ reason: "sources_disagree" }] });
    expect(namesFor("grenache noir", [recorded(["Grenache Blanc"])])).toEqual([]);
    expect(leftOut(findWines([recorded(["Grenache Blanc"])], "not grenache"), [recorded()])).toEqual({ Hill: "grapes_unclear" });
    expect(evidenceNotes(split, "pairing")).toEqual(["grapes_differ"]);
    expect(embeddingText(split)).not.toContain("Grenache");
  });
  it.each(["No Syrah", "0% Syrah", "0.0 % Syrah", "Syrah?", "Merlot, not Syrah", "Syrah-free", "possibly Syrah"])("takes %j as unclear", text => {
    for (const query of ["syrah", "not syrah"]) expect(findWines([recorded([text])], query)).toMatchObject({ matches: [], leftOut: [{ reason: "grapes_unclear" }] });
  });
  it("does not read 40% or 100% as none", () => {
    for (const text of ["40% Syrah, 60% Merlot", "100% Syrah", "10.0% Syrah, 90% Merlot"]) expect(reasons("syrah", [text])).toEqual(["Recorded grapes include Syrah."]);
  });
  it("never joins two sources into a blend", () => {
    const { match } = explainWine(recorded(["Syrah"], ["Merlot"]), "malbec");
    expect(match.cautions.map(c => c.text)).toEqual(["Asked for malbec. Sources disagree about grapes: Merlot or Syrah."]);
    expect(explainWine(recorded(["Syrah", "Merlot"]), "malbec").match.cautions[0].text).toBe("Asked for malbec. Recorded grapes are Syrah and Merlot.");
    expect(explainWine(recorded(["Cabernet Franc"], ["Cabernet Sauvignon"]), "not cabernet").match.cautions[0].text)
      .toBe("Asked to avoid cabernet. Sources disagree about grapes: Cabernet Sauvignon or Cabernet Franc.");
  });
});

describe("a grape is only absent when every part of the record is a known grape", () => {
  it.each([
    ["TBD", "not syrah"], ["Merlot / 西拉", "not syrah"], ["Merlot, Obscuro", "not syrah"], ["Pinot", "not pinot noir"], ["Cabernet", "not cabernet franc"],
  ])("can't tell from %j for %j", (text, query) => {
    expect(findWines([recorded([text])], query)).toMatchObject({ matches: [], leftOut: [{ reason: "grapes_unclear" }] });
  });
  it.each([
    ["Cab Franc", "cabernet franc"], ["Pinot Nero", "pinot noir"], ["Spätburgunder", "pinot noir"], ["Weißburgunder", "pinot blanc"], ["Cannonau", "grenache"], ["Garnacha Tinta", "grenache noir"],
  ])("reads %j as %s", (text, grape) => {
    expect(namesFor(grape, [recorded([text])])).toEqual(["Hill"]);
    expect(findWines([recorded([text])], `not ${grape}`).matches).toEqual([]);
  });
  it("holds each name once, in plain letters", () => {
    const names = [...GRAPES, ...FAMILIES].flat();
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    expect(names.filter(name => plainText(name) !== name)).toEqual([]);
  });
});
