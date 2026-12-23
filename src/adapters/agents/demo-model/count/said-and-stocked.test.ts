import { describe, expect, it } from "vitest";

import { bottle, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import type { StockedWine } from "@/domains/agents/tools";
import { converse } from "../demo-conversation.test-helper";

const wine = (n: number, producerName: string, wineName: string, more: { vintageYear?: number; volumeMl?: number; packageKind?: string } = {}): StockedWine => {
  const { packageKind, ...held } = more;
  return { ...identity(n, { producerName, wineName, vintageYear: 2019, ...held }), ...(packageKind ? { packageKind } : {}) };
};
/** Each wine in its own delivery, at a place of its own. */
const stock = (...held: [StockedWine, string][]): FakeData => ({ stock: { lots: held.map(([item, locationLabel], at) => lot(at + 1, at + 1, 9, item, { locationLabel })), bottles: [] } });
const sealed = (n: number, countedPackages = 4) => [{ kind: "sealed", lotId: id(300 + n), custodyLocationId: id(400 + n), countedPackages }];
const NEBBIOLO = wine(1, "Alpha", "Nebbiolo"), CHABLIS = wine(2, "Beta", "Chablis", { vintageYear: 2021 });
const can = (n: number) => wine(n, "Alpha", "Spritz", { volumeMl: 250, packageKind: "can" });

describe("a bottle size at the end of a count", () => {
  const data = (): FakeData => ({ stock: { lots: [lot(1, 1, 6, CHABLIS, { locationLabel: "Bar" })], bottles: [bottle(1, 1, 1, "open", 450, CHABLIS, { locationLabel: "Bar" })] } });
  it.each(["I counted 4 Chablis 750 ml", "I counted 4 Chablis, 750 ml", "I counted 4 Beta Chablis 2021 750 ml", "I counted 4 Chablis bottles 750 ml", "I counted 4 bottles of Chablis 750 ml", "I counted 4 Chablis 750ml", "I counted 4 Chablis in the bar 750 ml", "I counted 4 bottles of Chablis in the bar, 750 ml"])("never makes it what is left in a bottle: %j", async (words) => {
    expect((await converse([words], data())).counts).toEqual([sealed(1)]);
  });
  it("is not taken from a number that belongs to a name", async () => {
    expect((await converse(["I counted 4 bottles of Bin 750"], stock([wine(1, "Gamma", "Bin 389"), "Bar"]))).counts).toEqual([]);
  });
  it.each(["I counted 4 Chablis 750", "I counted 4 bottles of Chablis 750"])("asks before a bare number after a name is taken for its size: %j", async (words) => {
    const { counts, last } = await converse([words], data());
    expect(counts).toEqual([]); expect(last).toMatch(/^That number isn’t in its name, but it is its bottle size\. Is it the one you counted\?/);
    expect((await converse([words, "yes"], data())).counts).toEqual([sealed(1)]);
  });
  it("still asks once the place is settled", async () => {
    const twice = stock([CHABLIS, "Cellar"], [CHABLIS, "Bar"]);
    const { counts, last } = await converse(["I counted 4 Chablis 750", "the bar"], twice);
    expect(counts).toEqual([]); expect(last).toMatch(/^That number isn’t in its name/);
    expect((await converse(["I counted 4 Chablis 750", "the bar", "yes"], twice)).counts).toEqual([sealed(2)]);
  });
});

describe("a doubt from the first message", () => {
  const twice = (item: StockedWine) => stock([item, "Cellar"], [item, "Bar"]);
  it.each([
    ["I counted 2 boxes of Nebbiolo", NEBBIOLO, 2, /^This one differs/], ["I counted 2 cans of Nebbiolo", NEBBIOLO, 2, /^This one differs/],
    ["I counted 4 kegs of Spritz", can(1), 4, /^This one differs/], ["I counted 4 bottles of Spritz", can(1), 4, /^This one differs/],
    ["I counted 4 bottles of Nebbiolo 2019", wine(1, "Alpha", "Nebbiolo 2019", { vintageYear: 2020 }), 4, /^That year is in its name/],
    ["I counted 4 bottles of Neb", NEBBIOLO, 4, /^This is only part of a name/],
  ] as const)("is not settled by a place: %j", async (words, item, amount, why) => {
    const { counts, texts } = await converse([words, "the bar", "yes"], twice(item));
    expect(texts[0]).toMatch(/^More than one matches/);
    expect(texts[1]).toMatch(why);
    expect(counts).toEqual([sealed(2, amount)]);
    expect((await converse([words, "the bar"], twice(item))).counts).toEqual([]);
  });
  it("is settled by an answer about that very thing", async () => {
    expect((await converse(["I counted 4 bottles of Spritz", "the cans in the bar"], twice(can(1)))).counts).toEqual([sealed(2)]);
    expect((await converse(["I counted 4 bottles of Neb", "Nebbiolo in the bar"], twice(NEBBIOLO))).counts).toEqual([sealed(2)]);
    expect((await converse(["I counted 4 bottles of Neb", "000302"], twice(NEBBIOLO))).counts).toEqual([sealed(2)]);
  });
});

describe("a place read against the places here", () => {
  it("keeps “left” when it is part of the place", async () => {
    const one = stock([NEBBIOLO, "Bar Right"]), both = stock([NEBBIOLO, "Bar Right"], [NEBBIOLO, "Bar Left"]);
    const { counts, last } = await converse(["I counted 4 bottles of Nebbiolo in Bar Left"], one);
    expect(counts).toEqual([]); expect(last).toMatch(/^No place here has exactly the name you said\./);
    expect((await converse(["I counted 4 bottles of Nebbiolo in Bar Left"], both)).counts).toEqual([sealed(2)]);
    expect((await converse(["I counted 4 bottles of Nebbiolo in Bar Left today"], both)).counts).toEqual([sealed(2)]);
  });
  it("shows the wine for a yes when “left” is no part of a place", async () => {
    const { counts, texts } = await converse(["I counted 4 bottles of Nebbiolo in the cellar left", "yes"], stock([NEBBIOLO, "Cellar"]));
    expect(texts[0]).toMatch(/^No place here has exactly the name you said\./); expect(counts).toEqual([sealed(1)]);
  });
  it.each(["I counted 4 bottles of Nebbiolo in Bin 1, Rack 2", "At Bin 1, Rack 2 I counted 4 bottles of Nebbiolo", "At Bin 1, Rack 2, counted 4 bottles of Nebbiolo"])("takes a comma in a place: %j", async (words) => {
    expect((await converse([words], stock([NEBBIOLO, "Bin 1, Rack 2"]))).counts).toEqual([sealed(1)]);
    expect((await converse([words], stock([NEBBIOLO, "Bin 2, Rack 1"]))).counts).toEqual([]);
  });
  it("needs no “I” after a place", async () => {
    expect((await converse(["At the bar, counted 4 bottles of Nebbiolo"], stock([NEBBIOLO, "Bar"]))).counts).toEqual([sealed(1)]);
  });
  it.each(["At the bar, she counted 4 bottles of Nebbiolo", "At the bar I never counted 4 bottles of Nebbiolo", "I counted 4 bottles of Nebbiolo in the bar, and 3 of Chablis"])("still prepares nothing from %j", async (words) => {
    expect((await converse([words], stock([NEBBIOLO, "Bar"], [CHABLIS, "Bar"]))).counts).toEqual([]);
  });
  it("reads a can in a place with a comma as a can", async () => {
    expect((await converse(["I counted 4 cans of Spritz"], stock([can(1), "Room A, Bin 1"]))).counts).toEqual([sealed(1)]);
    expect((await converse(["I counted 4 bottles of Spritz"], stock([can(1), "Room A, Bin 1"]))).counts).toEqual([]);
  });
});

describe("a word that can be a name or say something about the bottle", () => {
  const red = wine(1, "Alpha", "Magnum Red"), big = wine(2, "Beta", "Red", { volumeMl: 1500 });
  it("asks when Magnum fits a name and a size", async () => {
    const { counts, texts } = await converse(["I counted 4 bottles of Magnum Red", "the Alpha"], stock([red, "Bar"], [big, "Cellar"]));
    expect(texts[0]).toMatch(/^More than one matches/); expect(counts).toEqual([sealed(1)]);
    const again = await converse(["I counted 4 bottles of Red", "the magnum"], stock([red, "Bar"], [big, "Cellar"]));
    expect(again.counts).toEqual([]); expect(again.last).toMatch(/^More than one matches/);
  });
  it.each(["Magnum Red", "Magnum Opus", "Magnum Shiraz"])("counts a 750 ml wine called %s", async (name) => {
    expect((await converse([`I counted 4 bottles of ${name}`], stock([wine(1, "Alpha", name), "Bar"]))).counts).toEqual([sealed(1)]);
  });
  it.each(["I counted 4 magnums of Red", "I counted 4 magnum bottles of Red", "I counted 4 bottles of Red magnum"])("reads a size when no name holds it: %j", async (words) => {
    expect((await converse([words], stock([wine(1, "Alpha", "Red"), "Bar"], [big, "Cellar"]))).counts).toEqual([sealed(2)]);
  });
  it("reads a container’s word as a name only when stock has that name", async () => {
    expect((await converse(["I counted 4 Chablis in the Tin Can"], stock([CHABLIS, "Tin Can"]))).counts).toEqual([sealed(1)]);
    expect((await converse(["I counted 1 Can Blau"], stock([wine(1, "Can Blau", "Blau"), "Bar"]))).counts).toEqual([sealed(1, 1)]);
    expect((await converse(["I counted 1 Case Basse"], stock([wine(1, "Case Basse", "Brunello"), "Bar"]))).counts).toEqual([sealed(1, 1)]);
    expect((await converse(["I counted 4 Tin Can"], stock([wine(1, "Tin Can", "Red"), "Bar"]))).counts).toEqual([sealed(1)]);
    expect((await converse(["I counted 1 can Spritz"], stock([can(1), "Bar"]))).counts).toEqual([sealed(1, 1)]);
    expect((await converse(["I counted 1 case Chablis"], stock([CHABLIS, "Bar"]))).last).toMatch(/^Give a whole number/);
  });
  it("asks when a container’s word fits a name and a can", async () => {
    const { counts, last } = await converse(["I counted 1 can Blau"], stock([wine(1, "Can Blau", "Red"), "Bar"], [wine(2, "Alpha", "Blau", { packageKind: "can" }), "Bar"]));
    expect(counts).toEqual([]); expect(last).toMatch(/^More than one matches/);
  });
  it("reads “open” as the bottle’s state unless the name’s next word follows", async () => {
    const chablis = wine(1, "Open Road", "Chablis");
    const data: FakeData = { stock: { lots: [lot(1, 1, 9, chablis, { locationLabel: "Bar" })], bottles: [bottle(1, 1, 1, "open", 450, chablis, { locationLabel: "Bar" }), bottle(2, 1, 1, "open", 300, chablis, { locationLabel: "Bar" })] } };
    const { counts, last } = await converse(["I counted 2 open Chablis"], data);
    expect(counts).toEqual([]); expect(last).toMatch(/^An open bottle is counted by what’s left in it/);
    expect((await converse(["I counted 2 Open Road Chablis"], data)).counts).toEqual([sealed(1, 2)]);
  });
});

describe("a single letter", () => {
  const poured = (name: string): FakeData => ({ stock: { lots: [lot(1, 1, 1, wine(1, "Alpha", name), { locationLabel: "Bar" })], bottles: [bottle(1, 1, 1, "open", 450, wine(1, "Alpha", name), { locationLabel: "Bar" })] } });
  it("stays with the word it was said with", async () => {
    expect((await converse(["I counted 300 ml of A Cuvée"], poured("B Cuvée"))).counts).toEqual([]);
    expect((await converse(["I counted 3 bottles of Cuvée A"], stock([wine(1, "A Mano", "Cuvée B"), "Bar"]))).counts).toEqual([]);
    expect((await converse(["I counted 4 bottles of Cuvée A"], stock([wine(1, "A Mano", "Cuvée A"), "Bar"]))).counts).toEqual([sealed(1)]);
  });
  it("is only an article where no name has one", async () => {
    expect((await converse(["I counted 300 ml of a Chablis"], poured("Chablis"))).counts).toHaveLength(1);
    expect((await converse(["I counted 300 ml of A Cuvée"], poured("A Cuvée"))).counts).toHaveLength(1);
  });
});

describe("what is left in the bottle, said last", () => {
  const data = (): FakeData => ({ stock: { lots: [lot(1, 1, 6, CHABLIS, { locationLabel: "Bar" })], bottles: [bottle(1, 1, 1, "open", 450, CHABLIS, { locationLabel: "Bar" })] } });
  it.each(["left in the bottle", "in the bottle", "remaining in the bottle", "left in the open bottle", "in the bottle at the bar", "in the bar left in the bottle"])("reads “of Chablis %s”", async (ending) => {
    expect((await converse([`I counted 300 ml of Chablis ${ending}`], data())).counts).toEqual([[{ kind: "bottle", bottleId: id(501), countedRemainingMl: 300 }]]);
  });
});

describe("“no” before a count", () => {
  it("is a correction only with a comma", async () => {
    const { counts, last } = await converse(["No count 4 bottles of Nebbiolo"], stock([NEBBIOLO, "Bar"]));
    expect(counts).toEqual([]); expect(last).toMatch(/^That didn’t read as one plain count/);
    expect((await converse(["No, count 4 bottles of Nebbiolo"], stock([NEBBIOLO, "Bar"]))).counts).toEqual([sealed(1)]);
  });
});

describe("the amount after a count in cases", () => {
  it("is never the listed bottle size", async () => {
    const { counts, texts } = await converse(["I counted 2 cases of Chablis", "750", "24"], stock([CHABLIS, "Bar"]));
    expect(texts[1]).toMatch(/^Give a whole number for sealed bottles/); expect(counts).toEqual([sealed(1, 24)]);
  });
  it("is in the container the question asked for", async () => {
    const data = stock([can(1), "Cellar"], [can(1), "Bar"]);
    expect((await converse(["I counted 2 cases of Spritz", "24 cans", "the bar"], data)).counts).toEqual([sealed(2, 24)]);
    expect((await converse(["I counted 2 cases of Spritz", "24 bottles"], data)).last).toMatch(/^Give a whole number for sealed cans/);
  });
  it("picks between bottles and cans when both were listed", async () => {
    const data = stock([can(1), "Bar"], [wine(2, "Alpha", "Spritz"), "Bar"]);
    expect((await converse(["I counted 2 cases of Spritz", "24 cans"], data)).counts).toEqual([sealed(1, 24)]);
    expect((await converse(["I counted 2 cases of Spritz", "24 bottles"], data)).counts).toEqual([sealed(2, 24)]);
  });
});
