import { describe, expect, it } from "vitest";

import { bottle, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse } from "../demo-conversation.test-helper";

type Identity = ReturnType<typeof identity>;
const wine = (n: number, producerName: string, wineName: string, vintageYear: number, more: Partial<Identity> = {}) => identity(n, { producerName, wineName, vintageYear, ...more });
const OLD = wine(1, "Alpha", "Reserve", 2019), NEW = wine(2, "Alpha", "Reserve", 2020), NEBBIOLO = wine(3, "Beta", "Nebbiolo", 2021);
const at = (locationLabel: string) => ({ locationLabel });
const sealed = (lotN: number, place: number, countedPackages: number) => [{ kind: "sealed", lotId: id(300 + lotN), custodyLocationId: id(400 + place), countedPackages }];
const only = (...lots: ReturnType<typeof lot>[]): FakeData => ({ stock: { lots, bottles: [] } });

const OLD_BOTTLE = { kind: "bottle" as const, id: id(501) };
/** The 2019 is open in the Bar with none sealed; six sealed 2020 are in the Bar too. */
const service = (...more: ReturnType<typeof lot>[]): FakeData => ({ stock: {
  lots: [lot(1, 1, 0, OLD, at("Bar")), lot(2, 1, 6, NEW, at("Bar")), ...more],
  bottles: [bottle(1, 1, 1, "open", 450, OLD, at("Bar"))],
} });
/** The 2019 is open in the Bar, and sealed in the Cellar in one delivery or two. */
const cellared = (...more: ReturnType<typeof lot>[]) => service(lot(4, 2, 5, OLD, at("Cellar")), ...more);

describe("“this” with a bottle or wine on screen", () => {
  it("never counts the 2020 while the 2019 is on screen", async () => {
    const { last, counts } = await converse(["I counted 4 bottles of this in the bar"], service(), { entity: OLD_BOTTLE });
    expect(counts).toEqual([]);
    expect(last).toContain("Alpha · Reserve · 2019 · 750 ml");
    expect(last).toContain("no count was prepared");
    expect(last).not.toContain("2020");
  });

  it("says that place has none of it, and prepares nothing for a yes, a vintage or a number said next", async () => {
    for (const next of ["yes", "the 2020", "24", "4 bottles"]) {
      const { texts, counts } = await converse(["I counted 4 bottles of this in the garage", next], cellared(), { entity: OLD_BOTTLE });
      expect(texts[0]).toBe("On screen is Alpha · Reserve · 2019 · 750 ml. No sealed stock of it is at a place called “garage”, so no count was prepared. To count another wine, say its name.");
      expect(counts, next).toEqual([]);
    }
  });

  it("counts the wine on screen at the place that was said", async () => {
    const said = ["I counted 4 bottles of this in the cellar"];
    expect((await converse(said, cellared(), { entity: OLD_BOTTLE })).counts).toEqual([sealed(4, 2, 4)]);
    expect((await converse(said, cellared(lot(5, 2, 9, NEW, at("Cellar"))), { entity: { kind: "package", id: OLD.packageId } })).counts).toEqual([sealed(4, 2, 4)]);
    expect((await converse(said, cellared(lot(5, 2, 9, NEW, at("Cellar"))), { entity: { kind: "wine", id: OLD.wineId } })).counts).toEqual([sealed(4, 2, 4)]);
    const none = await converse(["I counted 4 bottles of this in the bar"], only(lot(4, 2, 5, OLD, at("Cellar")), lot(2, 1, 6, NEW, at("Bar"))), { entity: { kind: "wine", id: OLD.wineId } });
    expect(none.counts).toEqual([]);
    expect(none.last).toContain("On screen is Alpha · Reserve · 2019");
  });

  it("still counts it without a place, sealed or in ml", async () => {
    const data: FakeData = { stock: { lots: [lot(1, 1, 3, OLD, at("Bar")), lot(2, 1, 6, NEW, at("Bar"))], bottles: [bottle(1, 1, 1, "open", 450, OLD, at("Bar")), bottle(2, 2, 1, "open", 300, NEW, at("Bar"))] } };
    expect((await converse(["I counted 4 bottles of this"], data, { entity: OLD_BOTTLE })).counts).toEqual([sealed(1, 1, 4)]);
    for (const said of ["I counted 380 ml in this bottle", "I counted 380 ml of this in the bar"]) {
      expect((await converse([said], data, { entity: OLD_BOTTLE })).counts, said).toEqual([[{ kind: "bottle", bottleId: id(501), countedRemainingMl: 380 }]]);
    }
  });

  it("counts it where it is sealed when no place was said and the bottle's own place has none", async () => {
    expect((await converse(["I counted 4 bottles of this"], cellared(), { entity: OLD_BOTTLE })).counts).toEqual([sealed(4, 2, 4)]);
    expect((await converse(["I counted 4 bottles of this"], service(), { entity: OLD_BOTTLE })).last).toContain("No sealed stock of it is on record");
  });

  it("asks which delivery when the wine on screen has two there", async () => {
    const data = cellared(lot(5, 2, 7, OLD, at("Cellar")), lot(6, 2, 7, NEW, at("Cellar")));
    const { texts, counts } = await converse(["I counted 4 bottles of this in the cellar", id(305).slice(-6)], data, { entity: OLD_BOTTLE });
    expect(texts[0]).toContain("Which one did you count?");
    expect(texts[0]).not.toContain("2020");
    expect(counts).toEqual([sealed(5, 2, 4)]);
  });

  it("doesn't swap in another wine when the one on screen isn't in what was read", async () => {
    for (const said of ["I counted 4 bottles of this in the bar", "I counted 4 bottles of this"]) {
      const { last, counts } = await converse([said], service(), { entity: { kind: "bottle", id: id(599) } });
      expect(counts, said).toEqual([]);
      expect(last).toContain("on screen wasn’t found in stock");
    }
  });

  it("doesn't count it under another wine's name", async () => {
    const { last, counts } = await converse(["I counted 4 bottles of this Nebbiolo"], only(lot(1, 1, 3, OLD), lot(3, 1, 6, NEBBIOLO)), { entity: { kind: "wine", id: OLD.wineId } });
    expect(counts).toEqual([]);
    expect(last).toContain("The other words you said don’t match it");
  });

  it("asks which wine when nothing is on screen", async () => {
    const said = "I counted 4 bottles of this in the bar";
    const two = await converse([said, "the 2020"], only(lot(1, 1, 3, OLD, at("Bar")), lot(2, 1, 6, NEW, at("Bar"))));
    expect(two.texts[0]).toContain("Which one did you count?");
    expect(two.counts).toEqual([sealed(2, 1, 4)]);
    for (const entity of [undefined, { kind: "delivery" as const, id: id(700) }]) {
      const one = await converse([said], only(lot(2, 1, 6, NEW, at("Bar"))), { entity });
      expect(one.counts).toEqual([]);
      expect(one.last).toContain("No wine is open on this page. Is it the one you counted?");
    }
    expect((await converse([said, "yes"], only(lot(2, 1, 6, NEW, at("Bar"))))).counts).toEqual([sealed(2, 1, 4)]);
  });
});

describe("a count in cases, or of open bottles", () => {
  const nebbiolo = only(lot(3, 1, 24, NEBBIOLO), lot(1, 1, 5, OLD));

  it("never counts 2 cases as 2 bottles", async () => {
    const { last, counts } = await converse(["I counted 2 cases of Nebbiolo"], only(lot(3, 1, 24, NEBBIOLO)));
    expect(counts).toEqual([]);
    expect(last).toContain("single sealed bottles");
    expect(last).toContain("Beta · Nebbiolo · 2021");
  });

  it.each(["case", "cases", "box", "boxes", "crate", "crates", "carton", "cartons", "pack", "packs", "keg", "kegs", "can", "cans", "open bottles", "opened bottles", "sealed cases", "6-packs", "open"])("asks for single bottles after “%s”", async (unit) => {
    for (const said of [`I counted 2 ${unit} of Nebbiolo`, `I counted 2 ${unit} Nebbiolo`, `Counted 2 ${unit} of Nebbiolo in Rack 1`]) {
      const { last, counts } = await converse([said], nebbiolo);
      expect(counts, said).toEqual([]);
      expect(last, said).toContain("Give a whole number for single sealed bottles");
    }
  });

  it.each([
    "I counted 24 bottles (2 cases) of Nebbiolo", "I counted 2 cases and 3 bottles of Nebbiolo", "I counted 2 full cases of Nebbiolo", "I counted 2 Nebbiolo cases",
    "I counted 3 of the open Nebbiolo bottles", "I counted 3 bottles of Nebbiolo that are open", "I counted 2 of the cases of Nebbiolo", "I counted 12 bottles in 1 case of Nebbiolo",
  ])("prepares nothing for “%s”", async (said) => {
    expect((await converse([said], only(lot(3, 1, 24, NEBBIOLO)))).counts).toEqual([]);
  });

  it("takes the number of bottles said next", async () => {
    for (const next of ["24", "24 bottles", "it was 24 bottles"]) {
      expect((await converse(["I counted 2 cases of Nebbiolo", next], nebbiolo)).counts, next).toEqual([sealed(3, 1, 24)]);
    }
  });

  it("asks again when the next answer is no number of bottles either", async () => {
    for (const next of ["2 cases", "3 cans", "2 crates", "6 open bottles", "I counted 2 cases", "yes", "the 2021"]) {
      expect((await converse(["I counted 2 cases of Nebbiolo", next], nebbiolo)).counts, next).toEqual([]);
    }
  });

  it("never takes cases in answer to another question", async () => {
    const data = only(lot(1, 1, 5, OLD), lot(2, 1, 6, NEW));
    for (const next of ["2 cases of the 2020", "the 2020, 2 cases", "I counted 2 cases of the 2020", "2 crates of the 2020", "I counted 2 crates of the 2020", "2 boxes of the 2020", "I counted 3 open bottles of the 2020", "3 open bottles of the 2020", "I counted 2 cases of Reserve"]) {
      expect((await converse(["I counted 4 bottles of Reserve", next], data)).counts, next).toEqual([]);
    }
  });

  it("never takes a number of cans or cases for bottles later on", async () => {
    const data = only(lot(1, 1, 5, OLD), lot(2, 1, 6, NEW));
    for (const unit of ["cans", "kegs", "boxes", "cases", "crates"]) {
      for (const said of [`2 ${unit}`, `2 ${unit} of the 2020`, `no, it was 2 ${unit}`, `yes, 2 ${unit}`]) {
        for (const first of ["I counted 4 bottles of Reserve", "I counted 9999 bottles of Reserve"]) {
          const { counts } = await converse([first, said, "the 2020", "yes"], data);
          expect(counts.flat().filter((item) => "countedPackages" in item && item.countedPackages === 2), `${first} / ${said}`).toEqual([]);
        }
      }
    }
  });

  it("asks which of two vintages once the bottles are known", async () => {
    const { texts, counts } = await converse(["I counted 2 cases of Reserve", "24", "the 2020"], only(lot(1, 1, 5, OLD), lot(2, 1, 6, NEW)));
    expect(texts[1]).toContain("Which one did you count?");
    expect(counts).toEqual([sealed(2, 1, 24)]);
  });

  it("asks about cases of the wine on screen, and keeps to it", async () => {
    const { texts, counts } = await converse(["I counted 2 cases of this in the cellar", "24"], cellared(lot(5, 2, 9, NEW, at("Cellar"))), { entity: OLD_BOTTLE });
    expect(texts[0]).toContain("single sealed bottles");
    expect(counts).toEqual([sealed(4, 2, 24)]);
  });
});

describe("a wine with such a word in its name", () => {
  const CASE = wine(4, "Case Basse", "Brunello", 2016), BASSE = wine(5, "Basse", "Brunello", 2016), ROAD = wine(6, "Open Road", "Syrah", 2020), CAN = wine(7, "Can Blau", "Montsant", 2020), BOX = wine(8, "Black Box", "Merlot", 2020);
  const cellar = only(lot(4, 1, 5, CASE), lot(5, 1, 5, BASSE), lot(6, 1, 5, ROAD), lot(7, 1, 5, CAN), lot(8, 1, 5, BOX));

  it.each([["Case Basse", 4], ["Open Road", 6], ["Can Blau", 7], ["Black Box", 8]] as const)("counts bottles of %s, and never cases of it", async (name, lotN) => {
    expect((await converse([`I counted 4 bottles of ${name}`], cellar)).counts).toEqual([sealed(lotN, 1, 4)]);
    const cases = await converse([`I counted 2 cases of ${name}`, "24"], cellar);
    expect(cases.texts[0]).toContain("single sealed bottles");
    expect(cases.counts).toEqual([sealed(lotN, 1, 24)]);
  });

  it("takes such a name said while another count is open as a new count", async () => {
    expect((await converse(["I counted 2 cases of Syrah", "I counted 4 bottles of Case"], cellar)).counts).toEqual([sealed(4, 1, 4)]);
  });

  it("asks when the word could be the unit", async () => {
    const { last, counts } = await converse(["I counted 4 Open Road"], cellar);
    expect(counts).toEqual([]);
    expect(last).toContain("single sealed bottles");
  });

  it("never settles on a wine without that word", async () => {
    for (const said of ["I counted 4 bottles of Case Basse", "I counted 4 bottles of Case", "I counted 4 bottles of open Basse"]) {
      const { texts, counts } = await converse([said, "4"], only(lot(5, 1, 5, BASSE)));
      expect(texts[0], said).toContain("single sealed bottles");
      expect(texts[0], said).not.toContain("Brunello");
      expect(texts[1], said).toContain("Is it the one you counted?");
      expect(counts, said).toEqual([]);
    }
    const onPage = await converse(["I counted 4 bottles of Case"], cellar, { entity: { kind: "wine", id: BASSE.wineId } });
    expect(onPage.counts).toEqual([sealed(4, 1, 4)]);
  });

  it("asks when the word is there twice, once as the unit", async () => {
    for (const said of ["I counted 2 of the case of Case Basse", "I counted 2 of the open Open Road"]) {
      const { last, counts } = await converse([said], cellar);
      expect(counts, said).toEqual([]);
      expect(last, said).toContain("single sealed bottles");
    }
  });

  it("still counts what is left in ml", async () => {
    const data: FakeData = { stock: { lots: [lot(4, 1, 1, CASE), lot(5, 1, 1, BASSE)], bottles: [bottle(4, 4, 1, "open", 450, CASE), bottle(5, 5, 1, "open", 450, BASSE)] } };
    expect((await converse(["I counted 380 ml of Case Basse"], data)).counts).toEqual([[{ kind: "bottle", bottleId: id(504), countedRemainingMl: 380 }]]);
    const single: FakeData = { stock: { lots: [lot(3, 1, 1, NEBBIOLO)], bottles: [bottle(3, 3, 1, "open", 450, NEBBIOLO)] } };
    for (const said of ["I counted 380 ml of the open Nebbiolo", "I counted 380 ml of open Nebbiolo", "I counted 380 ml of the open bottle"]) {
      expect((await converse([said], single)).counts, said).toEqual([[{ kind: "bottle", bottleId: id(503), countedRemainingMl: 380 }]]);
    }
    expect((await converse(["I counted 380 ml of Case"], single)).counts).toEqual([]);
  });
});
