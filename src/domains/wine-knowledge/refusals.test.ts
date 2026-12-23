import { describe, expect, it } from "vitest";
import { findWines } from "./find-wines";
import { namesFor, wine } from "./wines.test-helper";

const red = wine(1, { wineName: "Deep" }, { style: "red", body: "full", sweetness: "dry" });
const white = wine(2, { wineName: "Pale" }, { style: "white", body: "light", sweetness: "dry" });
const sweet = wine(3, { wineName: "Late" }, { style: "white", body: "full", sweetness: "sweet" });
const pink = wine(4, { wineName: "Dawn" }, { style: "rose", body: "medium", sweetness: "dry" });
const cellar = [red, white, sweet, pink];
const names = (query: string) => namesFor(query, cellar).sort();
const parts = (query: string) => { const { understood, notUsed, unclear } = findWines(cellar, query); return { understood, notUsed, unclear }; };

describe("a refusal never reads as a wish", () => {
  it.each([
    "not in the mood for sweet", "not here for sweet", "no room for sweet", "don't bother with sweet", "no appetite for sweet", "not in the mood for sweet white",
    "hardly sweet", "far from sweet", "anti sweet", "anti-sweet", "sweet wines are out", "sweet is off the table", "red and sweet are out", "zero sweet", "we are out of sweet", "any white but sweet", "without resorting to sweet", "without bothering with sweet",
  ])("never suggests the sweet wine for %j", query => { expect(names(query)).not.toContain("Late"); });
  it("asks again instead of guessing", () => {
    expect(parts("not in the mood for steak")).toMatchObject({ understood: [], unclear: ["steak"] });
    expect(names("not in the mood for steak")).toEqual([]);
    expect(parts("sweet or red are out").unclear).toEqual(["sweet", "red"]);
  });
  it("reads but as except after any, and as a wish after a comma", () => {
    expect(parts("any white but sweet").understood).toEqual(["white", "not sweet"]);
    expect(parts("any white, but dry").understood).toEqual(["white", "dry"]);
  });
  it.each(["dry white without oak for fish", "dry white, no oak for fish", "dry white w/o oak w/ fish", "dry white, not oaky for fish"])("still pairs the dish in %j", query => {
    expect(parts(query).understood).toEqual(["dry", "white", "for fish"]);
  });
});

describe("signs and numbers", () => {
  it.each(["no reds/whites", "hates red/white", "no reds & whites", "no red / white"])("refuses both in %j", query => { expect(names(query)).toEqual(["Dawn"]); });
  it("says so when a sign leaves it open", () => {
    // White is neither asked for nor refused, so only the red is out.
    expect(parts("not red & white")).toEqual({ understood: ["not red"], notUsed: [], unclear: ["white"] });
  });
  it("refuses a vintage and a size, and still reads a number on a label", () => {
    const newer = { ...wine(5, { wineName: "Young", vintageYear: 2022 }, { style: "red" }) };
    expect(namesFor("no 2020 red", [red, newer])).toEqual(["Young"]);
    expect(namesFor("no 750 red", [red, newer])).toEqual([]);
    expect(namesFor("No 7", [wine(6, { wineName: "No 7" }), red])).toEqual(["No 7"]);
    expect(namesFor("2020/2022 red", [red, newer]).sort()).toEqual(["Deep", "Young"]);
  });
  it("finds a label with a sign in it", () => {
    expect(namesFor("Smith & Sons", [wine(7, { producerName: "Smith & Sons", wineName: "Estate" }), red])).toEqual(["Estate"]);
  });
});

describe("food words", () => {
  it.each(["steak medium", "steak, medium", "medium rare steak", "red with steak medium"])("reads %j as how the meat is cooked", query => { expect(names(query)).toEqual(["Deep"]); });
  it("keeps medium for the wine when it says so", () => {
    expect(parts("steak medium bodied").understood).toEqual(["for steak", "medium body"]);
    expect(parts("steak, medium red").understood).toEqual(["for steak", "medium body", "red"]);
  });
  it("reads red velvet cake as a dessert", () => { expect(names("red velvet cake")).toEqual(["Late"]); });
  it("does not take a name in the possessive for a body or a style", () => {
    for (const query of ["Domaine Rich's", "Domaine Rich’s", "Domaine Richs"]) expect(findWines(cellar, query)).toMatchObject({ matches: [], notUsed: ["richs"], understood: ["“domaine” on the label"] });
    expect(names("reds")).toEqual(["Deep"]);
  });
});
