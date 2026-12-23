import { describe, expect, it } from "vitest";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { findWines, type WineSearch } from "./find-wines";
import { PAIRING_GUIDE } from "./pairing-guide";

type Facts = AdviceCandidate["evidence"][number]["facts"];
let assertion = 0;
const uuid = (n: number, group = "4") => `00000000-0000-${group}000-8000-${String(n).padStart(12, "0")}`;
/** Each argument after the label is one source's facts. */
function wine(n: number, label: Partial<AdviceCandidate>, ...facts: Partial<Facts>[]): AdviceCandidate {
  const packageId = uuid(n);
  return {
    packageId, producerName: "Domaine Test", wineName: `Wine ${n}`, vintageKind: "year", vintageYear: 2020, volumeMl: 750,
    sealedPackages: 6, openBottles: 0, ...label,
    evidence: facts.map((f, i) => ({
      assertionId: uuid(++assertion, "5"), packageId, sourceKind: "owner_tasting", sourceRef: `Menu page ${n}.${i + 1}`, observedAt: `2026-11-0${i + 1}T00:00:00.000Z`, recordedAt: `2026-11-0${i + 1}T00:00:00.000Z`,
      facts: { grapes: [], style: null, sweetness: null, body: null, ...f },
    })),
  };
}
const fullRed = wine(1, { producerName: "Alder", wineName: "Slope" }, { style: "red", body: "full", sweetness: "dry", grapes: ["Syrah"] });
const lightWhite = wine(2, { producerName: "Birch", wineName: "Bank" }, { style: "white", body: "light", sweetness: "dry", grapes: ["Aligoté"] });
const offDry = wine(3, { producerName: "Cedar", wineName: "Terrace" }, { style: "white", body: "light", sweetness: "off_dry", grapes: ["Riesling"] });
const sweet = wine(4, { producerName: "Dogwood", wineName: "Late" }, { style: "white", body: "full", sweetness: "sweet" });
const noFacts = wine(5, { producerName: "Fred", wineName: "Château d’Orée" });
const cellar = [fullRed, lightWhite, offDry, sweet, noFacts];
const ids = (search: WineSearch) => search.matches.map(m => m.packageId);
const find = (query: string, wines = cellar) => findWines(wines, query);

describe("reading the request", () => {
  it("keeps dry and off-dry apart", () => {
    expect(ids(find("dry"))).toEqual([fullRed, lightWhite].map(w => w.packageId));
    expect(ids(find("off-dry"))).toEqual([offDry.packageId]);
  });
  it("matches whole words, so red is not found in Fred", () => {
    expect(ids(find("red"))).toEqual([fullRed.packageId]);
  });
  it("excludes what was ruled out, and carries it through or", () => {
    expect(ids(find("not sweet"))).toEqual([fullRed, lightWhite, offDry].map(w => w.packageId));
    expect(ids(find("not sweet or red"))).toEqual([lightWhite, offDry].map(w => w.packageId));
  });
  it("reads a grape before the colour inside its name", () => {
    expect(find("sauvignon blanc").matches).toEqual([]);
    expect(ids(find("syrah"))).toEqual([fullRed.packageId]);
    expect(ids(find("aligote"))).toEqual([lightWhite.packageId]);
  });
  it("combines a style with a body, and treats two styles as either", () => {
    expect(ids(find("light white"))).toEqual([lightWhite, offDry].map(w => w.packageId));
    expect(ids(find("red or white, dry"))).toEqual([fullRed, lightWhite].map(w => w.packageId));
  });
  it("says which words it could not use", () => {
    const search = find("volcanic red");
    expect(ids(search)).toEqual([fullRed.packageId]);
    expect(search.notUsed).toEqual(["volcanic"]);
    expect(search.understood).toEqual(["red"]);
    expect(find("red without oak")).toMatchObject({ notUsed: ["not oak"], understood: ["red"] });
    expect(find("without oak").matches).toEqual([]);
  });
});

describe("finding by name", () => {
  it("finds a wine with no facts by name but never suggests it", () => {
    for (const query of ["steak", "red", "dry", "not sweet"]) expect(ids(find(query))).not.toContain(noFacts.packageId);
    for (const query of ["Fred", "chateau", "oree", "doree", "Château d'Orée"]) {
      expect(find(query).matches).toEqual([expect.objectContaining({ packageId: noFacts.packageId, kind: "named", reasons: [] })]);
    }
  });
  it("names it among the wines left out", () => {
    expect(find("steak").leftOut).toContainEqual({ packageId: noFacts.packageId, reason: "facts_not_recorded", fields: ["style", "body", "sweetness"] });
  });
  it("allows one wrong letter in a long word, and none in a number", () => {
    expect(ids(find("dogwod"))).toEqual([sweet.packageId]);
    expect(ids(find("ceadr"))).toEqual([offDry.packageId]);
    expect(find("2021").matches).toEqual([]);
    expect(find("frad").matches).toEqual([]);
  });
  it("matches vintage and size", () => {
    const magnum = wine(6, { volumeMl: 1500, vintageKind: "non_vintage", vintageYear: null });
    const wines = [...cellar, magnum];
    for (const query of ["1.5L", "magnum", "1500 ml", "nv", "non-vintage"]) expect(ids(find(query, wines))).toEqual([magnum.packageId]);
    expect(ids(find("fred 750ml", wines))).toEqual([noFacts.packageId]);
  });
  it("never searches package ids", () => {
    expect(find(fullRed.packageId).matches).toEqual([]);
    expect(find("00000000").matches).toEqual([]);
  });
  it("does not turn a wine that isn't here into its neighbours", () => {
    const search = find("Château Nowhere");
    expect(search.matches).toEqual([]);
    expect(search.notUsed).toEqual(["nowhere"]);
  });
  it("puts an exact label first even when the facts say otherwise", () => {
    const redHill = wine(7, { producerName: "Red Hill", wineName: "Estate" }, { style: "white" });
    const search = find("red hill", [fullRed, redHill]);
    expect(search.matches[0]).toMatchObject({ packageId: redHill.packageId, matchedName: ["red hill"] });
  });
  it("finds a name written in another alphabet as typed", () => {
    const greek = wine(8, { producerName: "Κτήμα", wineName: "Άλφα" });
    expect(ids(find("κτήμα", [...cellar, greek]))).toEqual([greek.packageId]);
  });
  it("ignores wines that are out of stock", () => {
    expect(find("syrah", [{ ...fullRed, sealedPackages: 0 }]).matches).toEqual([]);
    expect(ids(find("syrah", [{ ...fullRed, sealedPackages: 0, openBottles: 1 }]))).toEqual([fullRed.packageId]);
  });
});

describe("pairing from recorded facts", () => {
  it("ranks a full red for steak with cited facts, above a light white", () => {
    const search = find("steak");
    expect(ids(search)[0]).toBe(fullRed.packageId);
    expect(ids(search)).not.toContain(lightWhite.packageId);
    expect(search.usesGuide).toBe(true);
    const [best] = search.matches;
    expect(best.reasons.map(r => r.text)).toEqual(["Red suits steak.", "Full body suits steak.", "Dry suits steak."]);
    for (const reason of best.reasons) {
      expect(reason).toMatchObject({ basis: "pairing_guide", assertionIds: [fullRed.evidence[0].assertionId] });
      expect(reason.sources[0]).toMatchObject({ sourceKind: "owner_tasting", sourceRef: "Menu page 1.1", observedAt: "2026-11-01T00:00:00.000Z" });
    }
  });
  it("does not suggest the wrong style for a dish because body and dryness fit", () => {
    const fullDryWhite = wine(14, {}, { style: "white", body: "full", sweetness: "dry" });
    expect(ids(find("steak", [fullDryWhite]))).toEqual([]);
    expect(ids(find("salmon", [fullDryWhite, fullRed]))).toEqual([fullDryWhite.packageId]);
    const [asked] = find("syrah with salmon").matches;
    expect(asked).toMatchObject({ packageId: fullRed.packageId, cautions: [{ assertionIds: [fullRed.evidence[0].assertionId] }] });
  });
  it("lets the request override the guide", () => {
    const search = find("white with steak");
    expect(ids(search)).not.toContain(fullRed.packageId);
    expect(search.matches[0].reasons[0]).toMatchObject({ basis: "recorded", text: "Recorded as white." });
  });
  it("shows what the guide holds against a wine and what is not recorded", () => {
    const partial = wine(9, {}, { style: "red", body: "light", grapes: ["Gamay"] }, { style: "red" });
    const [match] = find("gamay with steak", [partial]).matches;
    expect(match.cautions[0].text).toContain("the guide prefers full body");
    expect(match.unknown).toEqual(["sweetness"]);
  });
  it("discloses conflicting facts and does not use them as support", () => {
    const disputed = wine(10, {}, { style: "red", body: "full", sweetness: "dry" }, { body: "light" });
    const [match] = find("steak", [disputed]).matches;
    expect(match.disagreements).toEqual([expect.objectContaining({ field: "body", text: "Sources disagree about body: light body or full body." })]);
    expect(match.disagreements[0].assertionIds).toHaveLength(2);
    expect(match.reasons.map(r => r.text)).toEqual(["Red suits steak.", "Dry suits steak."]);
    const onlyBody = find("full bodied", [disputed]);
    expect(onlyBody.matches).toEqual([]);
    expect(onlyBody.leftOut).toEqual([{ packageId: disputed.packageId, reason: "sources_disagree", fields: ["body"] }]);
  });
  it("leaves out a wine when one source says it has the grape that was ruled out", () => {
    const disputed = wine(11, {}, { style: "red", grapes: ["Merlot"] }, { grapes: ["Syrah"] });
    const search = find("red, no merlot", [disputed, fullRed]);
    expect(ids(search)).toEqual([fullRed.packageId]);
    expect(search.leftOut).toEqual([{ packageId: disputed.packageId, reason: "sources_disagree", fields: ["grapes"] }]);
  });
  it("keeps two vintages apart and never shares their facts", () => {
    const label = { producerName: "Elm", wineName: "Ridge" };
    const older = wine(12, { ...label, vintageYear: 2015 }, { style: "red", body: "full" });
    const newer = wine(13, { ...label, vintageYear: 2019 });
    expect(ids(find("elm ridge", [older, newer])).sort()).toEqual([older.packageId, newer.packageId]);
    expect(ids(find("steak", [older, newer]))).toEqual([older.packageId]);
    expect(ids(find("elm ridge 2019", [older, newer]))).toEqual([newer.packageId]);
  });
  it("ignores evidence that belongs to another package", () => {
    const borrowed = { ...noFacts, evidence: fullRed.evidence };
    expect(find("steak", [borrowed]).matches).toEqual([]);
  });
  it("cites only assertions of the wine it returns, for every kind of dish", () => {
    const phrases = ["steak", "lamb", "venison", "chicken", "pork", "oysters", "salmon", "pasta", "mushrooms", "spicy", "blue cheese", "dessert", "dry", "not red"];
    const byId = new Map(cellar.map(w => [w.packageId, new Set(w.evidence.map(e => e.assertionId))]));
    let cited = 0;
    for (const phrase of phrases) for (const match of find(phrase).matches) for (const item of [...match.reasons, ...match.cautions, ...match.disagreements]) {
      expect(item.assertionIds.length).toBeGreaterThan(0);
      for (const id of item.assertionIds) { cited++; expect(byId.get(match.packageId)!.has(id)).toBe(true); }
    }
    expect(cited).toBeGreaterThan(20);
  });
  it("keeps the guide labelled, versioned and complete", async () => {
    const { PAIRING_PHRASES } = await import("@/lib/wine-intelligence/assistant-lexicon");
    expect(PAIRING_GUIDE).toMatchObject({ label: "Terroir pairing guide", version: 1 });
    for (const group of new Set(PAIRING_PHRASES.flatMap(p => p.values))) expect(PAIRING_GUIDE.rules).toHaveProperty([group]);
  });
});
