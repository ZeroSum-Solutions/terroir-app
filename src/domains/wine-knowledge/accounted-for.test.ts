import { describe, expect, it } from "vitest";
import { explainWine, findWines } from "./find-wines";
import { leftOut, named, namesFor, wine } from "./wines.test-helper";

const full = { style: "red", body: "full", sweetness: "dry" } as const;
const texts = (query: string, ...wines: ReturnType<typeof wine>[]) => findWines(wines, query).matches[0]?.reasons.map(r => r.text);

describe("no wine in stock disappears without a word", () => {
  it("names one whose label has the grape another wine records", () => {
    const vino = wine(1, { wineName: "Vino Nobile di Montepulciano" }, { ...full, grapes: ["Sangiovese"] });
    const abruzzo = wine(2, { wineName: "Coast" }, { ...full, grapes: ["Montepulciano"] });
    const search = findWines([vino, abruzzo], "montepulciano for steak");
    expect(named(search, [vino, abruzzo])).toEqual(["Coast"]);
    expect(leftOut(search, [vino, abruzzo])).toEqual({ "Vino Nobile di Montepulciano": "recorded_otherwise" });
  });
  it("names one left out for a refused word on its label", () => {
    const wines = [wine(3, { wineName: "Hill" }, { style: "red", body: "full" }), wine(4, { wineName: "Sweet Hill" }, { style: "red", body: "full" })];
    expect(leftOut(findWines(wines, "steak, no sweet"), wines)).toEqual({ Hill: "facts_not_recorded", "Sweet Hill": "refused_on_label" });
    const fresh = wine(5, { producerName: "Freshwater", wineName: "Estate" }, { style: "white" });
    expect(findWines([fresh], "white, not fresh").leftOut).toMatchObject([{ reason: "refused_on_label", words: ["fresh"] }]);
  });
  it("names one of unknown vintage", () => {
    const wines = [wine(6, { wineName: "Dated" }, { style: "red" }), wine(7, { wineName: "Undated", vintageKind: "unknown", vintageYear: null }, { style: "red" })];
    for (const query of ["2020 red", "2020"]) {
      expect(namesFor(query, wines)).toEqual(["Dated"]);
      expect(leftOut(findWines(wines, query), wines)).toEqual({ Undated: "vintage_unknown" });
    }
    expect(findWines(wines, "2020 white").leftOut).toEqual([]);
  });
  it.each(["dry riesling 1500ml", "dry riesling magnum", "dry riesling 1.5 L"])("shows a magnum with what is against it for %j", query => {
    const magnum = wine(8, { wineName: "Off-Dry Riesling", volumeMl: 1500 }, { sweetness: "off_dry", grapes: ["Riesling"] });
    expect(findWines([magnum], query).matches).toMatchObject([{ kind: "named", cautions: [{ text: "Asked for dry. Recorded as off-dry." }] }]);
  });
  it("reads a half bottle as a size", () => {
    const half = wine(9, { wineName: "Off-Dry Riesling", volumeMl: 375 }, { sweetness: "off_dry", grapes: ["Riesling"] });
    expect(namesFor("dry riesling half bottle", [half])).toEqual(["Off-Dry Riesling"]);
  });
});

describe("a wine is only suggested when what was asked for is recorded", () => {
  it("leaves out a wine whose style is not recorded", () => {
    const dry = wine(10, { wineName: "Lean" }, { sweetness: "dry" });
    for (const query of ["red for steak", "white wine mussels"]) expect(findWines([dry], query)).toMatchObject({ matches: [], leftOut: [{ reason: "facts_not_recorded", fields: ["style"] }] });
  });
  it("leaves out a wine whose grapes are recorded but unclear", () => {
    const gsm = wine(11, { wineName: "Trio" }, { style: "red", grapes: ["GSM"] });
    expect(findWines([gsm], "red not syrah")).toMatchObject({ matches: [], leftOut: [{ reason: "grapes_unclear", fields: ["grapes"] }] });
    expect(findWines([gsm], "trio not syrah").matches).toMatchObject([{ kind: "named", unknown: [], grapesUnclear: true }]);
  });
});

describe("a dish word that covers several rules", () => {
  it("judges red meat as beef, lamb and game", () => {
    const white = wine(12, { wineName: "Chalk" }, { style: "white", body: "medium", sweetness: "dry" });
    const pink = wine(13, { wineName: "Dawn" }, { style: "rose", body: "medium", sweetness: "dry" });
    expect(leftOut(findWines([white, pink], "red meat"), [white, pink])).toEqual({ Chalk: "does_not_suit", Dawn: "does_not_suit" });
    expect(explainWine(white, "red meat").match.cautions.map(c => c.text)).toEqual(["For red meat the guide prefers red. This wine is recorded as white."]);
    expect(texts("red meat", wine(14, {}, full))).toEqual(["Red suits beef, lamb and game.", "Full body suits beef, lamb and game.", "Dry suits beef, lamb and game."]);
    expect(texts("red meat", wine(15, {}, { ...full, body: "medium" }))?.[0]).toBe("Red suits lamb and game.");
    expect(texts("meat", white)?.[0]).toBe("White suits pork and veal.");
  });
  it("names the cheese each wine suits", () => {
    const white = wine(16, {}, { style: "white", body: "medium", sweetness: "dry" }), port = wine(17, {}, { style: "fortified", body: "full", sweetness: "sweet" });
    expect(texts("cheese", white)).toEqual(["White suits soft cheese.", "Medium body suits soft cheese.", "Dry suits soft cheese."]);
    expect(texts("cheese", port)).toEqual(["Fortified suits aged cheese.", "Full body suits aged cheese."]);
    expect(texts("white with cheese", white)).toEqual(["Recorded as white.", "Medium body suits soft cheese.", "Dry suits soft cheese."]);
  });
});

describe("the nearest wines", () => {
  const hill = wine(18, { wineName: "Hill" });
  it("claims only the words that matched and only what is missing", () => {
    expect(findWines([hill], "Hill 1.5L").nearest).toMatchObject({ missing: ["1500 ml"], matches: [{ matchedName: ["hill"] }] });
    expect(findWines([hill], "Hill 2019 750ml").nearest).toMatchObject({ missing: ["2019"], matches: [{ matchedName: ["hill", "750 ml"] }] });
  });
  it("says when the vintage and the size exist, but not together", () => {
    const other = wine(19, { wineName: "Hill", vintageYear: 2019, volumeMl: 1500 });
    expect(findWines([hill, other], "Hill 2019 750ml").nearest?.missing).toEqual(["2019 in 750 ml"]);
  });
});

describe("explaining a chosen wine", () => {
  it("holds a wrong vintage and size against it", () => {
    const { match } = explainWine(wine(20, {}, full), "2019 magnum dry");
    expect(match.reasons.map(r => r.text)).toEqual(["Recorded as dry."]);
    expect(match.cautions).toEqual([
      { basis: "label", text: "Asked for 2019. This wine is 2020.", assertionIds: [], sources: [] },
      { basis: "label", text: "Asked for 1500 ml. This bottle is 750 ml.", assertionIds: [], sources: [] },
    ]);
    expect(explainWine(wine(20, {}, full), "2020 or 2019, 750ml").match).toMatchObject({ cautions: [], matchedName: [] });
    expect(explainWine(wine(20, {}, full), "not 2020").match.cautions[0].text).toBe("Asked to avoid 2020. This wine is 2020.");
  });
  it("reads a grape only another wine in stock records", () => {
    const syrah = wine(21, {}, { ...full, grapes: ["Syrah"] }), rare = wine(22, {}, { grapes: ["Obscuro"] });
    expect(explainWine(syrah, "aligoté for steak").match.cautions[0].text).toBe("Asked for aligote. Recorded grapes are Syrah.");
    expect(explainWine(syrah, "obscuro for steak", [rare, syrah]).match.cautions[0].text).toBe("Asked for obscuro. Recorded grapes are Syrah.");
    expect(explainWine(syrah, "obscuro for steak")).toMatchObject({ notUsed: ["obscuro"], match: { cautions: [] } });
  });
});
