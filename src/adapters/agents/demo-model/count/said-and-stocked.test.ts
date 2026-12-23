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
  it.each(["I counted 4 bottles of Chablis 750 ml", "I counted 4 bottles of Chablis in the bar, 750 ml"])("never makes it what is left in a bottle: %j", async (words) => {
    expect((await converse([words], data())).counts).toEqual([sealed(1)]);
  });
  it("is not taken from a number that belongs to a name", async () => {
    expect((await converse(["I counted 4 bottles of Bin 750"], stock([wine(1, "Gamma", "Bin 389"), "Bar"]))).counts).toEqual([]);
  });
});

describe("a place read against the places here", () => {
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
  const big = wine(2, "Beta", "Red", { volumeMl: 1500 });
  it.each(["Magnum Red", "Magnum Opus", "Magnum Shiraz"])("counts a 750 ml wine called %s", async (name) => {
    expect((await converse([`I counted 4 bottles of ${name}`], stock([wine(1, "Alpha", name), "Bar"]))).counts).toEqual([sealed(1)]);
  });
  it.each(["I counted 4 magnums of Red", "I counted 4 magnum bottles of Red", "I counted 4 bottles of Red magnum"])("reads a size when no name holds it: %j", async (words) => {
    expect((await converse([words], stock([wine(1, "Alpha", "Red"), "Bar"], [big, "Cellar"]))).counts).toEqual([sealed(2)]);
  });
  it("asks when a container’s word fits a name and a can", async () => {
    const { counts, last } = await converse(["I counted 1 can Blau"], stock([wine(1, "Can Blau", "Red"), "Bar"], [wine(2, "Alpha", "Blau", { packageKind: "can" }), "Bar"]));
    expect(counts).toEqual([]); expect(last).toMatch(/^More than one matches/);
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

describe("the amount after a count in cases", () => {
  it("is never the listed bottle size", async () => {
    const { counts, texts } = await converse(["I counted 2 cases of Chablis", "750", "24"], stock([CHABLIS, "Bar"]));
    expect(texts[1]).toMatch(/^Give a whole number for sealed bottles/); expect(counts).toEqual([sealed(1, 24)]);
  });
});
