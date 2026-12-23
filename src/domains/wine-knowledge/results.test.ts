import { describe, expect, it } from "vitest";
import { explainWine, findWines } from "./find-wines";
import { leftOut, named, namesFor, wine } from "./wines.test-helper";

describe("grapes as they were recorded", () => {
  const twoSources = wine(1, { wineName: "Split" }, { style: "red", grapes: ["Syrah"] }, { style: "red", grapes: ["Merlot"] });
  it("never joins two sources into a claim neither makes", () => {
    const search = findWines([twoSources], "syrah or merlot");
    expect(search).toMatchObject({ matches: [], leftOut: [{ reason: "sources_disagree", fields: ["grapes"] }] });
    const [match] = findWines([twoSources], "red syrah or merlot").matches;
    expect(match.reasons.map(r => r.text)).toEqual(["Recorded as red."]);
    expect(match.disagreements.map(d => d.text)).toEqual(["Sources disagree about grapes: Merlot or Syrah."]);
  });
  it("tells the two Cabernets apart", () => {
    const cabernets = wine(2, {}, { grapes: ["Cabernet Franc"] }, { grapes: ["Cabernet Sauvignon"] });
    expect(findWines([cabernets], "cabernet")).toMatchObject({ matches: [], leftOut: [{ reason: "sources_disagree" }] });
    const franc = wine(3, { wineName: "Franc" }, { grapes: ["Cabernet Franc"] });
    expect(namesFor("cabernet", [franc])).toEqual(["Franc"]);
  });
  it("names only the grape every source names", () => {
    const blend = wine(4, {}, { grapes: ["Shiraz"] }, { grapes: ["Syrah", "Grenache"] });
    const [match] = findWines([blend], "syrah or grenache").matches;
    expect(match.reasons.map(r => r.text)).toEqual(["Recorded grapes include Syrah."]);
    expect(match.reasons[0].assertionIds).toHaveLength(2);
    expect(match.disagreements).toHaveLength(1);
  });
  it.each(["Syrah 100%", "100% Shiraz", "60% Syrah / 40% Merlot", "Old vine Syrah"])("finds the grape inside %j", text => {
    const found = wine(5, { wineName: "Found" }, { grapes: [text] });
    expect(namesFor("syrah", [found])).toEqual(["Found"]);
    expect(findWines([found], "not syrah").matches).toEqual([]);
  });
  it.each(["Red blend", "GSM", "Syrha", "Syrah100", "Local varieties", "Merlot and others"])("never says a grape is absent when it recorded %j", text => {
    const vague = wine(6, { wineName: "Vague" }, { grapes: [text] });
    for (const query of ["not syrah", "syrah"]) {
      expect(findWines([vague], query)).toMatchObject({ matches: [], leftOut: [{ reason: "grapes_unclear", fields: ["grapes"] }] });
    }
  });
  it("still says so when the record is plain", () => {
    for (const text of ["Merlot", "80% Merlot, 20% Malbec", "Aligoté"]) expect(findWines([wine(7, {}, { grapes: [text] })], "not syrah").matches).toHaveLength(1);
  });
  it("keeps one wine's grape text from changing how a search is read", () => {
    const verdot = wine(8, { wineName: "Verdot" }, { style: "red", grapes: ["Petit Verdot"] });
    const cheval = wine(9, { producerName: "Le Petit", wineName: "Cheval" }, { style: "red", body: "full", sweetness: "dry", grapes: ["Merlot"] });
    expect(namesFor("petit cheval for steak", [verdot, cheval])).toEqual(["Cheval"]);
    expect(namesFor("petit for steak", [verdot, cheval]).sort()).toEqual(["Cheval", "Verdot"]);
    const oddSweet = wine(10, { wineName: "Odd" }, { grapes: ["Not Sweet"], sweetness: "sweet" });
    const dry = wine(11, { wineName: "Lean" }, { sweetness: "dry" });
    expect(namesFor("not sweet", [oddSweet, dry])).toEqual(["Lean"]);
    expect(namesFor("sweet", [oddSweet, dry])).toEqual(["Odd"]);
  });
});

describe("a label that says one thing and records that say another", () => {
  const offDry = wine(20, { producerName: "Aster", wineName: "Off-Dry Riesling" }, { sweetness: "off_dry", grapes: ["Riesling"] });
  const dry = wine(21, { producerName: "Zinnia", wineName: "Riesling" }, { sweetness: "dry", grapes: ["Riesling"] });
  const sweetDry = wine(22, { producerName: "Briar", wineName: "Dry Riesling" }, { sweetness: "sweet", grapes: ["Riesling"] });
  it("finds the wine by name, shows what is against it and ranks it below wines that fit", () => {
    const wines = [offDry, dry, sweetDry];
    const search = findWines(wines, "dry riesling");
    expect(named(search, wines)).toEqual(["Riesling", "Off-Dry Riesling", "Dry Riesling"]);
    expect(search.matches.map(m => m.kind)).toEqual(["suggested", "named", "named"]);
    expect(search.matches[1].cautions).toMatchObject([{ basis: "recorded", text: "Asked for dry. Recorded as off-dry.", assertionIds: [offDry.evidence[0].assertionId] }]);
  });
  it("still keeps an off-dry wine out of a plain search for dry", () => {
    expect(namesFor("dry", [offDry, dry, sweetDry])).toEqual(["Riesling"]);
  });
});

describe("every wine is accounted for", () => {
  const red = wine(30, { wineName: "Red wall" }, { style: "red", body: "full", sweetness: "dry" });
  const white = wine(31, { wineName: "Chalk" }, { style: "white", body: "light", sweetness: "dry", grapes: ["Riesling"] });
  const fizz = wine(32, { wineName: "Spark" }, { style: "sparkling", body: "light", sweetness: "dry" });
  const pink = wine(33, { wineName: "Dawn" }, { style: "rose", body: "medium", sweetness: "dry" });
  const bare = wine(34, { wineName: "Bare" });
  const partial = wine(35, { wineName: "Partial" }, { style: "red", body: "light" });
  const cellar = [red, white, fizz, pink, bare, partial];
  it("names every wine it did not suggest for a dish, with a reason", () => {
    const search = findWines(cellar, "steak");
    expect(named(search, cellar)).toEqual(["Red wall"]);
    expect(leftOut(search, cellar)).toEqual({ Bare: "facts_not_recorded", Partial: "facts_not_recorded", Chalk: "does_not_suit", Spark: "does_not_suit", Dawn: "does_not_suit" });
    expect(search.leftOut.find(l => l.reason === "does_not_suit")?.dishes).toEqual(["steak"]);
  });
  it.each([
    ["steak and oysters", ["Chalk", "Red wall", "Spark"]], ["spicy beef", ["Chalk", "Red wall", "Spark"]], ["salmon with mushrooms", ["Chalk", "Dawn", "Partial", "Red wall"]],
  ])("judges each dish in %j by itself", (query, expected) => {
    const search = findWines(cellar, query);
    expect(named(search, cellar).sort()).toEqual(expected);
    expect(search.matches.length + search.leftOut.length).toBe(cellar.length);
  });
  it("says which dish a wine suits and which it doesn't", () => {
    const match = findWines([red], "steak and oysters").matches[0];
    expect(match.reasons.map(r => r.text)).toEqual(["Red suits steak.", "Full body suits steak.", "Dry suits steak."]);
    expect(match.cautions[0].text).toContain("For oysters the guide prefers white or sparkling.");
  });
  it.each(["riesling for steak", "white with steak"])("keeps a wine that is what the guest asked for in %j", query => {
    const search = findWines(cellar, query);
    expect(search.matches[0]).toMatchObject({ packageId: white.packageId, kind: "suggested" });
    expect(search.matches[0].cautions.length).toBeGreaterThan(0);
  });
  it("does not let the start of a label word hide the wines that suit", () => {
    const freshwater = wine(36, { producerName: "Freshwater", wineName: "Estate" });
    const wines = [...cellar, freshwater];
    const search = findWines(wines, "fresh white for oysters");
    expect(named(search, wines)).toEqual(["Chalk", "Estate"]);
    expect(search.matches[1].kind).toBe("named");
  });
  it("says when a whole label word kept the others out", () => {
    const search = findWines(cellar, "chalk for steak");
    expect(named(search, cellar)).toEqual(["Chalk"]);
    expect(leftOut(search, cellar)["Red wall"]).toBe("not_the_name");
    expect(leftOut(findWines(cellar, "sweet chalk"), cellar).Chalk).toBe("recorded_otherwise");
  });
});

describe("explaining a wine that was already chosen", () => {
  const red = wine(40, { wineName: "Deep" }, { style: "red", body: "full", sweetness: "dry" });
  it("says what the guide and the records hold against it", () => {
    const salmon = explainWine(red, "grilled salmon");
    expect(salmon.usesGuide).toBe(true);
    expect(salmon.match.cautions[0].text).toBe("For salmon the guide prefers white or rosé. This wine is recorded as red.");
    expect(explainWine(red, "something not red").match.cautions[0].text).toBe("Asked to avoid red. Recorded as red.");
    expect(explainWine(red, "a deep sweet wine").match).toMatchObject({ matchedName: [], cautions: [{ text: "Asked for sweet. Recorded as dry." }] });
  });
});
