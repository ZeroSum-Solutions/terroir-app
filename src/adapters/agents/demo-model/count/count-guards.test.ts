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
