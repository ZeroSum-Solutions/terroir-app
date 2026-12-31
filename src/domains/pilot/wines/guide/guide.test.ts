import { describe, expect, it } from "vitest";

import { PAIRING_GUIDE } from "@/domains/wine-knowledge/pairing-guide";
import { plainText } from "@/domains/wine-knowledge/name-match";
import { MEMBER_ORIGIN } from "../port";
import { GRAPE_NOTES } from "./grapes";
import { AXES, DISHES, GRAPE_KEYS, inFahrenheit, kindOf, knownGrapes, MEALS, pairingsFor, regionOf, servingFor, tasteOf, vintageStory, type WineKind } from "./guide";
import { REGION_NOTES } from "./regions";
import { VINTAGE_NOTES } from "./vintages";

const wine = (more: Partial<WineKind> = {}): WineKind => ({ style: null, country: null, region: null, grapes: [], ...more });
const words = (kind: WineKind) => Object.fromEntries(tasteOf(kind)!.axes.map((one) => [one.axis, one.words]));

describe("the notes", () => {
  it("name each grape by the name that stands for it, with values on the scale", () => {
    for (const [key, { body, acidity, tannin, flavours }] of Object.entries(GRAPE_NOTES)) {
      expect(GRAPE_KEYS, key).toContain(key);
      for (const value of [body, acidity, tannin ?? 1]) expect([1, 2, 3, 4, 5], key).toContain(value);
      expect(flavours, key).toHaveLength(3);
    }
  });
  it("write region and country names as they are compared, and give no name in one country to two regions", () => {
    const seen = new Set<string>();
    for (const { names, countries } of Object.values(REGION_NOTES)) {
      for (const name of [...names, ...countries]) expect(plainText(name)).toBe(name);
      for (const name of names) { const one = `${countries[0]} ${name}`; expect(seen, one).not.toContain(one); seen.add(one); }
    }
  });
  it("tell of years only in regions that are there", () => {
    for (const key of Object.keys(VINTAGE_NOTES)) expect(REGION_NOTES).toHaveProperty(key);
  });
  it("have words for every dish of the pairing guide", () => {
    expect(Object.keys(DISHES).sort()).toEqual(Object.keys(PAIRING_GUIDE.rules).sort());
  });
});

describe("how a wine usually tastes", () => {
  it("goes by its grapes, whatever they are called", () => {
    const one = wine({ style: "red", grapes: ["Shiraz"] });
    expect(knownGrapes(one).map(({ key }) => key)).toEqual(["syrah"]);
    expect(words(one)).toEqual({ body: "Full", tannin: "Quite firm", acidity: "Medium", sweetness: "Dry" });
    expect(tasteOf(one)).toMatchObject({ basis: "red wine from Shiraz", flavours: ["blackberry", "black pepper", "olive"] });
  });
  it("takes the middle of a blend, and a taste of each grape", () => {
    const blend = tasteOf(wine({ style: "red", grapes: ["Pinot Noir", "Tannat"] }))!;
    expect(blend.axes.map(({ axis, value }) => [axis, value])).toEqual([["body", 3.5], ["tannin", 3.5], ["acidity", 4], ["sweetness", 1]]);
    expect(blend.flavours).toEqual(["red cherry", "blackberry", "raspberry", "liquorice", "forest floor"]);
  });
  it("says nothing about sweetness where both are common", () => {
    expect(tasteOf(wine({ style: "white", grapes: ["Riesling"] }))).toMatchObject({ variesInSweetness: true });
    expect(words(wine({ style: "white", grapes: ["Riesling"] }))).not.toHaveProperty("sweetness");
  });
  it("gives a white no tannin, and doesn't take the taste of a red for it", () => {
    expect(words(wine({ style: "white", grapes: ["Chardonnay"] }))).not.toHaveProperty("tannin");
    expect(tasteOf(wine({ style: "white", grapes: ["Pinot Noir"] }))).toBeNull();
  });
  it("guesses nothing without a style, or for a red or white without a grape it knows", () => {
    for (const kind of [wine({ grapes: ["Syrah"] }), wine({ style: "red" }), wine({ style: "red", grapes: ["Unknown blend"] })]) expect(tasteOf(kind)).toBeNull();
  });
  it("goes by how it is made for the other styles", () => {
    expect(tasteOf(wine({ style: "sparkling", grapes: ["Pinot Noir"] }))).toMatchObject({ basis: "sparkling wine" });
    expect(words(wine({ style: "dessert" }))).toMatchObject({ sweetness: "Sweet" });
  });
  it("has five words for each axis", () => { for (const { words: all } of Object.values(AXES)) expect(all).toHaveLength(5); });
});

describe("what goes with it", () => {
  it("meets the rules of the pairing guide", () => {
    expect(pairingsFor(wine({ style: "red", grapes: ["Cabernet Sauvignon"] }))).toEqual({
      classics: ["grilled steak", "roast lamb"], dishes: ["Beef", "Lamb", "Game", "Barbecue", "Hard cheese", "Aged cheese"],
    });
    const light = pairingsFor(wine({ style: "white", grapes: ["Sauvignon Blanc"] }))!;
    expect(light.dishes).toEqual(expect.arrayContaining(["Shellfish", "White fish", "Goat cheese"]));
    expect(light.dishes).not.toContain("Beef");
    expect(pairingsFor(wine({ style: "dessert" }))!.dishes).toEqual(expect.arrayContaining(["Blue cheese", "Sweet desserts"]));
  });
  it("offers something for each style alone, and nothing without one", () => {
    for (const style of ["red", "white", "rose", "sparkling", "dessert", "fortified"] as const) expect(pairingsFor(wine({ style }))!.dishes.length, style).toBeGreaterThan(1);
    expect(pairingsFor(wine())).toBeNull();
    expect(servingFor(wine())).toBeNull();
  });
  it("starts from a meal with the style that the guide names first for it", () => {
    const rules = PAIRING_GUIDE.rules, dishes = { Steak: "Beef", Pasta: "Pasta", Chicken: "Poultry", Fish: "Lean Fish", "Spicy food": "Spicy Food", Starters: "Appetizer", "Hard cheese": "Hard Cheese" } as const;
    for (const [words, dish] of Object.entries(dishes)) expect(MEALS.find((meal) => meal.words === words)?.style, words).toBe(rules[dish].style[0]);
  });
  it("serves a light red cooler than a full one", () => {
    const at = (grape: string) => servingFor(wine({ style: "red", grapes: [grape] }))!.celsius;
    expect([at("Gamay"), at("Syrah")]).toEqual([[13, 15], [15, 18]]);
    expect(inFahrenheit([15, 18])).toEqual([59, 64]);
  });
});

describe("where and when", () => {
  it.each([
    ["Rioja Alta", "Spain", "rioja"], ["La Rioja", "Argentina", undefined], ["Saint-Émilion Grand Cru", "France", "bordeaux"], ["Côtes du Rhône", null, "rhone"],
    ["Toscana", "Italia", "tuscany"], ["Vino Nobile di Montepulciano", "Italy", "tuscany"], ["Nowhere", "France", undefined],
  ])("reads %s in %s as %s", (region, country, key) => { expect(regionOf(wine({ region, country }))?.key).toBe(key); });

  it("tells the age of a vintage, and its weather only where there is a note", () => {
    const bordeaux = wine({ region: "Pauillac", country: "France" });
    expect(vintageStory(bordeaux, 2016, 2026)).toEqual({ age: "From the 2016 harvest, about 10 years ago.", weather: VINTAGE_NOTES.bordeaux[2016] });
    expect(vintageStory(bordeaux, 1999, 2026).weather).toBeNull();
    expect(vintageStory(wine({ region: "Gard" }), 2016, 2026).weather).toBeNull();
    expect(vintageStory(bordeaux, 2026, 2026).age).toContain("very young");
    expect(vintageStory(bordeaux, "non_vintage", 2026).weather).toBeNull();
  });
});

it("reads the facts of a page", () => {
  const origin = { ...MEMBER_ORIGIN, confidence: "low" as const };
  expect(kindOf([{ field: "style", value: "red", origin }, { field: "region", value: "Gard", origin }, { field: "grapes", value: ["Syrah"], origin }])).toEqual(wine({ style: "red", region: "Gard", grapes: ["Syrah"] }));
});
