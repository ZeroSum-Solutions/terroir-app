import { describe, expect, it } from "vitest";

import { id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import type { StockedWine } from "@/domains/agents/tools";
import { converse } from "../demo-conversation.test-helper";

const spritz = (n: number, volumeMl: number, packageKind?: string): StockedWine =>
  ({ ...identity(n, { producerName: "Alpha", wineName: "Spritz", vintageKind: "non_vintage", vintageYear: null, volumeMl }), ...(packageKind ? { packageKind } : {}) });
const stock = (...held: [StockedWine, number][]): FakeData => ({ stock: { lots: held.map(([wine, count], at) => lot(at + 1, 1, count, wine, { locationLabel: "Bar" })), bottles: [] } });
const sealed = (n: number, countedPackages: number) => [{ kind: "sealed", lotId: id(300 + n), custodyLocationId: id(401), countedPackages }];

describe("the container a count names", () => {
  it("does not count bottles against cans", async () => {
    const { counts, last } = await converse(["I counted 3 bottles of Spritz"], stock([spritz(1, 250, "can"), 6]));
    expect(counts).toEqual([]);
    expect(last).toContain("Alpha · Spritz · NV · 250 ml (can), Bar (sealed, delivery 000301)");
  });
  it("counts cans when cans were said", async () => {
    expect((await converse(["I counted 3 cans of Spritz"], stock([spritz(1, 250, "can"), 6], [spritz(2, 750), 5]))).counts).toEqual([sealed(1, 3)]);
  });
  it("counts bottles when bottles were said and both are here", async () => {
    expect((await converse(["I counted 3 bottles of Spritz"], stock([spritz(1, 250, "can"), 6], [spritz(2, 750), 5]))).counts).toEqual([sealed(2, 3)]);
  });
  it("does not count kegs against bottles", async () => {
    expect((await converse(["I counted 2 kegs of Spritz"], stock([spritz(1, 750), 6]))).counts).toEqual([]);
  });
  it("names the container in a stock answer", async () => {
    expect((await converse(["How much Spritz is left?"], stock([spritz(1, 250, "can"), 6]))).last).toContain("250 ml (can)");
  });
});

describe("a delivery that was never set up", () => {
  const data = (): FakeData => ({ stock: { lots: [lot(1, 1, 6, spritz(1, 750), { locationLabel: "Bar", needsSetup: true })], bottles: [] } });
  it("says where to set it up, and prepares no count that would be refused", async () => {
    const { counts, last } = await converse(["I counted 5 bottles of Spritz"], data());
    expect(counts).toEqual([]);
    expect(last).toContain("On the Service page, open “Set up received bottles”, then count it again.");
  });
});
