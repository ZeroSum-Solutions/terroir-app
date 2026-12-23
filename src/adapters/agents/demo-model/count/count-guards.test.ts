import { describe, expect, it } from "vitest";

import { bottle, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse } from "../demo-conversation.test-helper";

type Identity = ReturnType<typeof identity>;
const wine = (n: number, producerName: string, wineName: string, vintageYear: number, more: Partial<Identity> = {}) => identity(n, { producerName, wineName, vintageYear, ...more });
const OLD = wine(1, "Alpha", "Reserve", 2019), NEW = wine(2, "Alpha", "Reserve", 2020), NEBBIOLO = wine(3, "Beta", "Nebbiolo", 2021);
const at = (locationLabel: string) => ({ locationLabel });

const OLD_BOTTLE = { kind: "bottle" as const, id: id(501) };
/** The 2019 is open in the Bar with none sealed; six sealed 2020 are in the Bar too. */
const service = (): FakeData => ({ stock: {
  lots: [lot(1, 1, 0, OLD, at("Bar")), lot(2, 1, 6, NEW, at("Bar"))],
  bottles: [bottle(1, 1, 1, "open", 450, OLD, at("Bar"))],
} });

describe("“this” with a bottle or wine on screen", () => {
  it("never counts the 2020 while the 2019 is on screen", async () => {
    const { last, counts } = await converse(["I counted 4 bottles of this in the bar"], service(), { entity: OLD_BOTTLE });
    expect(counts).toEqual([]);
    expect(last).toContain("Alpha · Reserve · 2019 · 750 ml");
    expect(last).toContain("no count was prepared");
    expect(last).not.toContain("2020");
  });
});

describe("what still counts", () => {
  it("counts \u201cthis\u201d when stock of the wine on screen is in the place said", async () => {
    const { counts } = await converse(["I counted 4 bottles of this in the bar"], service(), { entity: { kind: "package", id: NEW.packageId } });
    expect(counts).toHaveLength(1);
  });
  it("counts single bottles of a wine said by name", async () => {
    const { counts } = await converse(["I counted 24 bottles of Nebbiolo"], { stock: { lots: [lot(3, 1, 24, NEBBIOLO)], bottles: [] } });
    expect(counts).toHaveLength(1);
  });
});

describe("a count in cases, or of open bottles", () => {
  it("never counts 2 of the 6-packs of this as 2 bottles", async () => {
    const { last, counts } = await converse(["I counted 2 of the 6-packs of this in the bar"], service(), { entity: { kind: "package", id: NEW.packageId } });
    expect(counts).toEqual([]);
    expect(last).toContain("single sealed bottles");
  });

  it("never counts 2 cases as 2 bottles", async () => {
    const { last, counts } = await converse(["I counted 2 cases of Nebbiolo"], { stock: { lots: [lot(3, 1, 24, NEBBIOLO)], bottles: [] } });
    expect(counts).toEqual([]);
    expect(last).toContain("single sealed bottles");
  });
});

const PLAIN = { stock: { lots: [lot(3, 1, 24, NEBBIOLO)], bottles: [] } } satisfies FakeData;
const NEBBIOLO_TWO = wine(4, "Beta", "Nebbiolo", 2020);
const PAGE_2020 = { kind: "package" as const, id: NEW.packageId };

describe("every way of saying a case, a pack or a size is refused", () => {
  it.each([
    "I counted 2 sealed cases of Nebbiolo", "I counted 2 Nebbiolo cases", "I counted 2 full cases of Nebbiolo", "I counted 2 dozen of Nebbiolo",
    "I counted 2 x 12 of Nebbiolo", "I counted 6-pack of Nebbiolo", "I counted 2 twelve-packs of Nebbiolo", "I counted 2 magnums of Nebbiolo",
    "I counted 2 half bottles of Nebbiolo", "I counted 2\ncases of Nebbiolo", "I counted 2 boxes of Nebbiolo", "I counted 2 bottles of Nebbiolo, a case each",
  ])("never counts %j as bottles", async (message) => {
    const { last, counts } = await converse([message], PLAIN);
    expect(counts).toEqual([]);
    expect(last).toContain("single sealed bottles");
  });

  it("never counts 2 sealed cases of this on the page as 2 bottles", async () => {
    const { counts } = await converse(["I counted 2 sealed cases of this in the bar"], service(), { entity: PAGE_2020 });
    expect(counts).toEqual([]);
  });

  it("refuses before any stock is read", async () => {
    const { reads } = await converse(["I counted 2 cases of Nebbiolo"], PLAIN);
    expect(reads).toEqual([[]]);
  });

  it("does not count open bottles as sealed ones", async () => {
    const { last, counts } = await converse(["I counted 2 open bottles of Alpha"], service());
    expect(counts).toEqual([]);
    expect(last).toContain("ml");
  });

  it("still counts bottles of a wine whose name starts with a pack word", async () => {
    const data = { stock: { lots: [lot(5, 1, 12, wine(5, "Beta", "Case Study Nebbiolo", 2021))], bottles: [] } };
    const { counts } = await converse(["I counted 4 bottles of Case Study Nebbiolo"], data);
    expect(counts).toHaveLength(1);
  });
});

describe("\u201cthis\u201d is only the wine on screen", () => {
  it("refuses 'this' with nothing on screen, even with one wine in stock", async () => {
    const { last, counts } = await converse(["I counted 4 bottles of this in the bar"], service());
    expect(counts).toEqual([]);
    expect(last).toContain("no count was prepared");
  });

  it.each(["I counted 4 of it left in the bar", "I counted 4 bottles of that in the bar", "I counted 4 bottles of it in the bar"])("never counts the 2020 for %j with the 2019 on screen", async (message) => {
    const { last, counts } = await converse([message], service(), { entity: OLD_BOTTLE });
    expect(counts).toEqual([]);
    expect(last).not.toContain("2020");
  });

  it("keeps a vintage said before 'of this wine'", async () => {
    const stock = { stock: { lots: [lot(1, 1, 0, OLD, at("Bar")), lot(2, 1, 6, NEW, at("Bar"))], bottles: [] } };
    const counted = await converse(["I counted 4 bottles of the 2020 release of this wine in the bar"], stock, { entity: PAGE_2020 });
    expect(counted.counts).toHaveLength(1);
    const refused = await converse(["I counted 4 bottles of the 2020 release of this wine in the bar"], stock, { entity: { kind: "package", id: OLD.packageId } });
    expect(refused.counts).toEqual([]);
  });

  it("never counts the 2020 when a bad amount is corrected on the next turn", async () => {
    const { counts, texts } = await converse(["I counted 4.5 bottles of this in the bar", "4"], service(), { entity: OLD_BOTTLE });
    expect(counts).toEqual([]);
    expect(texts[0]).not.toContain("2020");
  });

  it("counts the release said before 'of this wine' when the wine on screen has two", async () => {
    const both = { stock: { lots: [lot(1, 1, 3, OLD, at("Bar")), lot(2, 1, 6, { ...NEW, wineId: OLD.wineId }, at("Bar"))], bottles: [] } };
    const { counts } = await converse(["I counted 4 bottles of the 2020 release of this wine in the bar"], both, { entity: { kind: "wine", id: OLD.wineId } });
    expect(counts).toEqual([[expect.objectContaining({ kind: "sealed", lotId: id(302), countedPackages: 4 })]]);
  });

  it("asks which release when the wine on screen has two", async () => {
    const both = { stock: { lots: [lot(1, 1, 3, OLD, at("Bar")), lot(2, 1, 6, { ...NEW, wineId: OLD.wineId }, at("Bar"))], bottles: [] } };
    const { last, counts } = await converse(["I counted 4 bottles of this in the bar"], both, { entity: { kind: "wine", id: OLD.wineId } });
    expect(counts).toEqual([]);
    expect(last).toContain("Which one");
  });
});

describe("the same wine in two vintages, one of them without a vintage", () => {
  it("asks which when a wine said by name has two vintages", async () => {
    const data = { stock: { lots: [lot(3, 1, 6, NEBBIOLO), lot(4, 1, 6, NEBBIOLO_TWO)], bottles: [] } };
    const { counts, last } = await converse(["I counted 4 bottles of Nebbiolo"], data);
    expect(counts).toEqual([]);
    expect(last).toContain("Which one");
  });
});

describe("numbers and words that are not a count of single bottles", () => {
  it.each([
    "I counted 2 bottle cases of Nebbiolo", "I counted 2 packages of Nebbiolo", "I counted 2 \u00d7 12 bottles of Nebbiolo", "I counted 2,5 bottles of Nebbiolo", "I counted 1,000 bottles of Nebbiolo",
    "I counted 750-ml bottles of Nebbiolo", "I counted 750 ml bottles of Nebbiolo", "I counted 2 of the open bottles of Nebbiolo", "I counted 2 Nebbiolo bottles open", "Open bottles: I counted 2 of Nebbiolo",
  ])("prepares nothing for %j", async (message) => {
    const data = { stock: { lots: [lot(3, 1, 24, NEBBIOLO, at("Rack 12")), lot(4, 1, 24, NEBBIOLO, at("Rack 5"))], bottles: [bottle(3, 3, 1, "open", 450, NEBBIOLO, at("Bar"))] } };
    const { counts, last } = await converse([message], data);
    expect(counts).toEqual([]);
    expect(last).toContain("no count was prepared");
  });

  it.each(["I counted 4 bottles of the 2020 release of this wine in the bar", "I counted 4 bottles of this 750 in the bar", "I counted 4 bottles of this NV in the bar"])("needs a wine on screen for %j", async (message) => {
    const { counts, last } = await converse([message], service());
    expect(counts).toEqual([]);
    expect(last).toContain("none is open");
  });

  it.each(["I counted 3 bottles of Vintage Port", "I counted 3 bottles of this Vintage Port", "I counted 3 bottles of this 2019 Vintage Port", "I counted 4 bottles of the 2020 vintage", "I counted 4 bottles of the 2020 release"])("needs the wine's own name for %j", async (message) => {
    const data = { stock: { lots: [lot(5, 1, 12, wine(5, "Quinta", "Tawny Port", 2019)), lot(6, 1, 12, wine(6, "Beta", "Nebbiolo", 2020))], bottles: [] } };
    expect((await converse([message], data)).counts).toEqual([]);
  });

  it.each(["I counted 375-ml sealed bottles of Nebbiolo", "I counted 375 ml sealed bottles of Nebbiolo", "I counted 375-ml Nebbiolo", "I counted 375 - ml Nebbiolo bottle", "I counted 375- ml Nebbiolo", "I counted 375 ml Nebbiolo bottles"])("never writes a bottle size into the open bottle for %j", async (message) => {
    const data = { stock: { lots: [lot(3, 1, 0, NEBBIOLO)], bottles: [bottle(3, 3, 1, "open", 450, NEBBIOLO, at("Bar"))] } };
    expect((await converse([message], data)).counts).toEqual([]);
  });

  it("still counts the ml left in one open bottle", async () => {
    const data = { stock: { lots: [lot(3, 1, 0, NEBBIOLO)], bottles: [bottle(3, 3, 1, "open", 450, NEBBIOLO, at("Bar"))] } };
    expect((await converse(["I counted 375 ml of Nebbiolo"], data)).counts).toHaveLength(1);
  });

  it("refuses magnums in answer to a question too", async () => {
    const data = { stock: { lots: [lot(3, 1, 6, NEBBIOLO), lot(4, 1, 6, wine(6, "Beta", "Nebbiolo", 2021, { volumeMl: 1500 }))], bottles: [] } };
    const { counts, texts } = await converse(["I counted 4 bottles of Nebbiolo", "I counted 2 magnums of this"], data);
    expect(texts[0]).toContain("Which one");
    expect(counts).toEqual([]);
  });
});
