import { describe, expect, it } from "vitest";

import { id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import type { StockedWine } from "@/domains/agents/tools";
import { converse } from "../demo-conversation.test-helper";

const wine = (n: number, producerName: string, wineName: string, more: { vintageYear?: number; volumeMl?: number; packageKind?: string } = {}): StockedWine => {
  const { packageKind, ...held } = more;
  return { ...identity(n, { producerName, wineName, vintageYear: 2019, ...held }), ...(packageKind ? { packageKind } : {}) };
};
/** Each wine in its own delivery, at a place of its own. */
const stock = (...held: [StockedWine, string][]): FakeData => ({ stock: { lots: held.map(([item, locationLabel], at) => lot(at + 1, at + 1, 9, item, { locationLabel })), bottles: [] } });
const sealed = (n: number, countedPackages = 4) => [{ kind: "sealed", lotId: id(300 + n), custodyLocationId: id(400 + n), countedPackages }];
const count = async (words: string, data: FakeData) => (await converse([words], data)).counts;

describe("“magnum” said as a size", () => {
  const small = wine(1, "Alpha", "Magnum Red"), big = wine(2, "Beta", "Red", { volumeMl: 1500 });
  const both = () => stock([small, "Cellar"], [big, "Bar"]);
  it.each(["I counted 4 magnums of Red", "I counted 4 magnum bottles of Red", "I counted 4 magnum of Red"])("goes past a 750 ml wine called Magnum: %j", async (words) => {
    expect(await count(words, both())).toEqual([sealed(2)]);
  });
  it.each(["I counted 4 magnums"])("finds nothing when only the 750 ml wine is here: %j", async (words) => {
    const { counts, last } = await converse([words], stock([small, "Cellar"]));
    expect(counts).toEqual([]); expect(last).toMatch(/^No sealed stock here matches that/);
  });
});

describe("“open” in another wine’s name", () => {
  const road = wine(1, "Open Road", "Chablis"), other = wine(2, "Alpha", "Open Chablis");
  const data = () => stock([road, "Bar"], [other, "Cellar"]);
  it("still counts the wine that has the name", async () => {
    expect(await count("I counted 2 bottles of Open Chablis in the cellar", data())).toEqual([sealed(2, 2)]);
    expect(await count("I counted 2 bottles of Open Road Chablis", data())).toEqual([sealed(1, 2)]);
  });
});

describe("“left” at the end of a wine", () => {
  it.each(["I counted 4 bottles of Red Left 750 ml", "I counted 4 bottles of Red Left", "I counted 4 bottles of Red Left in the bar"])("is the name when a wine here has it: %j", async (words) => {
    expect(await count(words, stock([wine(1, "Alpha", "Red"), "Bar"], [wine(2, "Alpha", "Red Left"), "Bar"]))).toEqual([sealed(2)]);
  });
});

describe("a single letter that stands apart from its word", () => {
  it.each(["I counted 4 bottles of D'Arden's", "I counted 4 bottles of D’Arden", "I counted 4 bottles of D'Arden's Shiraz"])("is not the “s” that says whose it is: %j", async (words) => {
    expect(await count(words, stock([wine(1, "d’Arden", "Shiraz"), "Bar"]))).toEqual([sealed(1)]);
  });
});

describe("a place called Bin I", () => {
  const data = () => stock([wine(1, "Alpha", "Nebbiolo"), "Bin I"], [wine(1, "Alpha", "Nebbiolo"), "Bin 2"]);
  it.each(["At Bin I I counted 4 bottles of Nebbiolo", "At Bin I, I counted 4 bottles of Nebbiolo", "In Bin I we've just counted 4 bottles of Nebbiolo", "At Bin I, counted 4 bottles of Nebbiolo"])("is read when it is said first: %j", async (words) => {
    expect(await count(words, data())).toEqual([sealed(1)]);
  });
  it.each(["At Bin I I never counted 4 bottles of Nebbiolo", "At Bin 2 I think I counted 4 bottles of Nebbiolo", "At Bin 2 I said we counted 4 bottles of Nebbiolo"])("never hides what else was said: %j", async (words) => {
    expect(await count(words, data())).toEqual([]);
  });
});
