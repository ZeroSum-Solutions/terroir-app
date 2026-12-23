import { describe, expect, it } from "vitest";

import { bottle, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse } from "../demo-conversation.test-helper";

const wine = (n: number, producerName: string, wineName: string, vintageYear: number | null = 2019, volumeMl = 750) =>
  identity(n, { producerName, wineName, vintageYear, vintageKind: vintageYear === null ? "unknown" : "year", volumeMl });
const NEBBIOLO = wine(1, "Alpha", "Nebbiolo"), CHABLIS = wine(2, "Beta", "Chablis", 2021);
const cellar = (): FakeData => ({ stock: { lots: [lot(1, 1, 9, NEBBIOLO, { locationLabel: "Cellar" })], bottles: [] } });
const sole = (identityOf: ReturnType<typeof wine>, count: number, locationLabel: string): FakeData =>
  ({ stock: { lots: [lot(1, 1, count, identityOf, { locationLabel })], bottles: [] } });
const sealed = (n: number, place: number, countedPackages: number) => [{ kind: "sealed", lotId: id(300 + n), custodyLocationId: id(400 + place), countedPackages }];

describe("a message that holds a count and is not one", () => {
  it.each([
    "Don't count 4 bottles of Nebbiolo", "I didn't count 4 bottles of Nebbiolo", "I never counted 4 bottles of Nebbiolo", "Nobody counted 4 bottles of Nebbiolo",
    "Did I count 4 bottles of Nebbiolo?", "Did I count 4 bottles of Nebbiolo", "I counted 4 bottles of Nebbiolo?", "Can you count 4 bottles of Nebbiolo?", "If I counted 4 bottles of Nebbiolo",
    "She counted 4 bottles of Nebbiolo", "I think I counted 4 bottles of Nebbiolo", "The sheet says I counted 4 bottles of Nebbiolo", "Yesterday I counted 4 bottles of Nebbiolo",
  ])("prepares nothing from %j and says how to say it", async (words) => {
    const { counts, last } = await converse([words], cellar());
    expect(counts).toEqual([]);
    expect(last).toMatch(/^That didn’t read as one plain count, so no count was prepared\./);
  });

  it.each(["I counted 4 bottles that aren't Nebbiolo", "I counted 4 bottles, not Nebbiolo", "I counted 4 bottles of Nebbiolo but I'm not sure"])("prepares nothing from the words left over in %j", async (words) => {
    expect((await converse([words], cellar())).counts).toEqual([]);
  });
});

describe("a place said before the count", () => {
  it("is used when the wine is there", async () => {
    expect((await converse(["In the cellar I counted 4 bottles of Nebbiolo"], cellar())).counts).toEqual([sealed(1, 1, 4)]);
  });
});

describe("what was counted in", () => {
  const chablis = (): FakeData => ({ stock: { lots: [lot(2, 2, 24, CHABLIS, { locationLabel: "Bar" })], bottles: [bottle(1, 2, 2, "open", 450, CHABLIS, { locationLabel: "Bar" }), bottle(2, 2, 2, "open", 300, CHABLIS, { locationLabel: "Bar" })] } });

  it.each(["I counted 2 cases of Chablis", "I counted 1 case of Chablis"])("asks how many bottles are in %j", async (words) => {
    const { counts, texts } = await converse([words, "2 cases", "24"], chablis());
    expect(texts[0]).toMatch(/^Give a whole number for sealed bottles, from 0 to 1,000\. Cases hold different numbers, so no count was prepared\./);
    expect(texts[1]).toMatch(/^Give a whole number for sealed bottles/);
    expect(counts).toEqual([sealed(2, 2, 24)]);
  });
  it.each(["I counted 2 open bottles of Chablis", "I counted 2 open Chablis", "I counted 2 bottles of Chablis open", "I counted 2 opened bottles of the 2021 Chablis"])("never counts open bottles as sealed ones: %j", async (words) => {
    const { counts, last } = await converse([words], chablis());
    expect(counts).toEqual([]);
    expect(last).toMatch(/^An open bottle is counted by what’s left in it, so no count was prepared\./);
  });
  it.each(["I counted 4 bottles of Open Road Syrah"])("still counts a wine called Open Road from %j", async (words) => {
    expect((await converse([words], sole(wine(1, "Open Road", "Syrah"), 9, "Bar"))).counts).toEqual([sealed(1, 1, 4)]);
  });
  it.each(["I counted 4 bottles of Can Blau"])("reads a container’s word in a name as the name: %j", async (words) => {
    const data = { stock: { lots: [lot(1, 1, 9, wine(1, "Can Blau", "Blau")), lot(1, 1, 9, wine(1, "Case Basse", "Brunello"))].slice(words.includes("Case") ? 1 : 0).slice(0, 1), bottles: [] } };
    expect((await converse([words], data)).counts).toEqual([sealed(1, 1, 4)]);
  });
});

describe("whole names, each held to its own part of the label", () => {
  it.each([["Rosé", wine(1, "Delta", "Prosecco")]])("does not count another wine for %j", async (name, held) => {
    const { counts, last } = await converse([`I counted 2 bottles of ${name}`], sole(held, 9, "Bar"));
    expect(counts).toEqual([]);
    expect(last).toMatch(/^No sealed stock here matches that/);
  });
  it("asks which one when the year is one wine’s vintage and in the other’s name", async () => {
    const data = { stock: { lots: [lot(1, 1, 9, wine(1, "Alpha", "Nebbiolo 2019", 2020)), lot(2, 1, 5, wine(2, "Alpha", "Nebbiolo", 2019))], bottles: [] } };
    expect((await converse(["I counted 4 bottles of Nebbiolo 2019"], data)).last).toMatch(/^More than one matches\./);
  });
});

describe("stock that can’t be told apart, or wasn’t all read", () => {
  it("does not offer two places that read the same as a choice", async () => {
    const data = { stock: { lots: [lot(1, 1, 4, NEBBIOLO, { locationLabel: "Bin 1" }), lot(1, 2, 4, NEBBIOLO, { locationLabel: "Bin 1" })], bottles: [] } };
    const { counts, last } = await converse(["I counted 3 bottles of Nebbiolo"], data);
    expect(counts).toEqual([]);
    expect(last).toMatch(/^Two places here are called Bin 1, and both hold bottles from this delivery, so no count was prepared/);
  });
  it("says stock was not all read before it says a wine isn’t there", async () => {
    const data = { stock: { lots: [1, 2, 3].map((n) => lot(n, n, 4, wine(n, "Alpha", `Wine ${n}`))), bottles: [] } };
    const { counts, last } = await converse(["I counted 4 bottles of Zinfandel"], data, { maxRows: 2 });
    expect(counts).toEqual([]);
    expect(last).toContain("Not all stock could be read, so the wine may be in the part that wasn’t. No count was prepared. Record this one on the Count page.");
  });
});
