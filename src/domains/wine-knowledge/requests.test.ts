import { describe, expect, it } from "vitest";
import { findWines } from "./find-wines";
import { namesFor, wine } from "./wines.test-helper";

const red = wine(1, { wineName: "Deep" }, { style: "red", body: "full", sweetness: "dry", grapes: ["Syrah"] });
const white = wine(2, { wineName: "Pale" }, { style: "white", body: "light", sweetness: "dry", grapes: ["Aligoté"] });
const sweet = wine(3, { wineName: "Late" }, { style: "white", body: "full", sweetness: "sweet" });
const pink = wine(4, { wineName: "Dawn" }, { style: "rose", body: "medium", sweetness: "off_dry" });
const fizz = wine(5, { wineName: "Spark" }, { style: "sparkling", body: "light", sweetness: "dry" });
const cellar = [red, white, sweet, pink, fizz];
const names = (query: string) => namesFor(query, cellar).sort();
const parts = (query: string) => { const { understood, notUsed, unclear } = findWines(cellar, query); return { understood, notUsed, unclear }; };

describe("saying no", () => {
  it.each([
    "anything but sweet", "less of a sweet wine", "never sweet", "hates sweet", "not a fan of sweet", "not a big fan of sweet wines", "not too sweet",
    "she doesn't like sweet", "not overly sweet", "nothing sweet", "not keen on sweet", "can't stand sweet", "neither sweet", "allergic to sweet",
    "hates anything sweet", "no sweet wines please",
  ])("never suggests a sweet wine for %j", query => {
    expect(names(query)).toEqual(["Dawn", "Deep", "Pale", "Spark"]);
  });
  it("does not turn a refused dish into a pairing", () => {
    for (const query of ["anything but steak", "not a fan of steak", "never steak"]) {
      expect(findWines(cellar, query)).toMatchObject({ matches: [], notUsed: ["not steak"] });
    }
  });
  it.each([
    ["not red or a white", ["not red or white"]], ["not sweet or very heavy", ["not sweet", "not full body"]], ["neither red nor white", ["not red or white"]],
    ["not red, white or rosé", ["not red, white or rosé"]], ["no reds and whites", ["not red or white"]], ["hates red and likes white", ["not red", "white"]],
    ["not sweet and full", ["not sweet", "full body"]], ["not sweet but dry", ["not sweet", "dry"]], ["not sweet, red or white", ["not sweet", "red or white"]],
    ["no, red please", ["red"]], ["nothing but red", ["red"]], ["doesn't mind sweet", ["sweet"]], ["not sweet for steak", ["not sweet", "for steak"]],
  ])("reads %j", (query, understood) => { expect(parts(query).understood).toEqual(understood); });
  it("uses a fact neither way when the refusal can't be placed", () => {
    expect(parts("not chaptalised sweet")).toEqual({ understood: [], notUsed: ["not chaptalised"], unclear: ["sweet"] });
    expect(names("not chaptalised sweet")).toEqual([]);
    expect(parts("sweet wines, no thanks").unclear).toEqual(["sweet wines"]);
    expect(parts("dry white without oak for fish")).toEqual({ understood: ["dry", "white", "for fish"], notUsed: ["not oak"], unclear: [] });
  });
  it("does not suggest what a later refusal may be about", () => {
    for (const query of ["sweet is not ok", "sweet isn't my thing"]) { expect(parts(query).unclear).toEqual(["sweet"]); expect(names(query)).toEqual([]); }
    expect(parts("red that is not sweet").understood).toEqual(["red", "not sweet"]);
    for (const query of ["un-sweet", "hold the sweet"]) expect(parts(query).understood).toEqual(["not sweet"]);
  });
  it("refuses a short label word only when it is there in full", () => {
    const oakville = wine(6, { wineName: "Oakville" }, { style: "red" });
    expect(namesFor("red without oak", [oakville])).toEqual(["Oakville"]);
    expect(namesFor("red but not oakville", [oakville, red])).toEqual(["Deep"]);
  });
  it("drops a refused style from what the guide prefers", () => {
    const fullWhite = wine(7, { wineName: "Broad" }, { style: "white", body: "full", sweetness: "dry" });
    expect(namesFor("steak, not red", [red, fullWhite])).toEqual(["Broad"]);
  });
});

describe("words about the food", () => {
  it.each([
    ["medium rare steak", ["for steak"], ["medium rare"]], ["sweet potato", ["for sweet potato"], []], ["red snapper", ["for red snapper"], []],
    ["white chocolate", ["for white chocolate"], []], ["sweet and sour pork", ["for sweet and sour", "for pork"], []], ["dry aged steak", ["for dry aged steak"], []],
    ["light lunch", ["for light lunch"], []], ["full red for medium steak", ["full body", "red", "for medium steak"], []],
  ])("reads %j as food, not as the wine", (query, understood, notUsed) => {
    expect(parts(query)).toEqual({ understood, notUsed, unclear: [] });
  });
  it("still suggests the full red for a medium rare steak", () => {
    expect(names("medium rare steak")).toEqual(["Deep"]);
  });
});

describe("words that are on no label", () => {
  it("offers a spelling and never searches for it", () => {
    expect(findWines(cellar, "Domaine Salomon")).toMatchObject({ matches: [], notUsed: ["salomon"], didYouMean: ["salmon"] });
    expect(findWines(cellar, "Berger")).toMatchObject({ matches: [], didYouMean: ["burger"] });
    expect(findWines(cellar, "flight")).toMatchObject({ matches: [], didYouMean: ["light"] });
  });
  it("keeps a word in another alphabet, matches it as typed and says when nothing does", () => {
    const greek = wine(8, { producerName: "Κτήμα Άλφα", wineName: "Hill" }, { sweetness: "dry" });
    expect(namesFor("Κτήμα dry", [...cellar, greek])).toEqual(["Hill"]);
    expect(findWines(cellar, "Κτήμα dry").notUsed).toEqual(["κτήμα"]);
    expect(namesFor("Κτήμα, 2020", [...cellar, greek])).toEqual(["Hill"]);
  });
});

describe("vintages and sizes", () => {
  const cuvee = wine(9, { producerName: "Maison", wineName: "L'Ermitage", vintageYear: 2018 });
  const chardonnay = wine(10, { wineName: "Chalk" }, { style: "white", sweetness: "dry", grapes: ["Chardonnay"] });
  it("reads a year before a French name as a year", () => {
    for (const query of ["2018 L'Ermitage", "2018 L’Ermitage", "2018 l ermitage"]) expect(findWines([cuvee, red], query)).toMatchObject({ matches: [{ packageId: cuvee.packageId }], notUsed: [] });
    expect(namesFor("1.5 L", [wine(11, { wineName: "Big", volumeMl: 1500 }), red])).toEqual(["Big"]);
  });
  it.each([["dry chardonnay 2019", "2019"], ["dry 1.5L", "1500 ml"], ["chalk 2019", "2019"], ["dry magnum", "1500 ml"]])("does not suggest another vintage or size for %j", (query, missing) => {
    const search = findWines([chardonnay], query);
    expect(search.matches).toEqual([]);
    expect(search.nearest).toMatchObject({ missing: [missing], matches: [{ packageId: chardonnay.packageId }] });
  });
  it("does not count a year or size as an answer about style", () => {
    const bare = wine(13, { wineName: "Bare" });
    expect(namesFor("750ml white", [chardonnay, bare])).toEqual(["Chalk"]);
    expect(findWines([chardonnay, bare], "750ml white").leftOut).toMatchObject([{ packageId: bare.packageId, reason: "facts_not_recorded" }]);
    expect(namesFor("2020", [chardonnay, bare]).sort()).toEqual(["Bare", "Chalk"]);
  });
  it("takes either of two vintages, and offers nothing nearer when one fits", () => {
    const newer = { ...chardonnay, packageId: wine(12, {}).packageId, evidence: [], vintageYear: 2022 };
    const search = findWines([chardonnay, newer], "chalk 2019 or 2020");
    expect(search).toMatchObject({ matches: [{ packageId: chardonnay.packageId }], nearest: null });
    expect(findWines([chardonnay], "2019").nearest).toEqual({ missing: ["2019"], matches: [] });
  });
});
