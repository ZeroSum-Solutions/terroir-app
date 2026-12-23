import { describe, expect, it } from "vitest";

import { bottle, catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse } from "../demo-conversation.test-helper";

type Identity = ReturnType<typeof identity>;
const wine = (n: number, producerName: string, wineName: string, vintageYear: number, more: Partial<Identity> = {}) => identity(n, { producerName, wineName, vintageYear, ...more });
const OLD = wine(1, "Alpha", "Nebbiolo", 2019), NEW = wine(2, "Alpha", "Nebbiolo", 2020), CHABLIS = wine(3, "Beta", "Chablis", 2021);
const at = (locationLabel: string) => ({ locationLabel });
const entry = (item: Identity, packageKind = "bottle") => ({ ...catalogEntry(Number(item.packageId.slice(-3)) - 200, item), packageKind });
const list = (...wines: Identity[]): FakeData => ({ catalog: wines.map((item) => entry(item)) });
/** One lot each, in the places given. */
const lots = (...held: [Identity, string][]): FakeData => ({ stock: { lots: held.map(([item, place], n) => lot(n + 1, n + 1, 5, item, at(place))), bottles: [] } });
const opened = (...held: Identity[]): FakeData => ({ stock: { lots: held.map((item, n) => lot(n + 1, n + 1, 5, item)), bottles: held.map((item, n) => bottle(n + 1, n + 1, n + 1, "open", 450, item)) } });
const sealed = (n: number, countedPackages: number) => ({ kind: "sealed", lotId: id(300 + n), custodyLocationId: id(400 + n), countedPackages });
const got = (item: Identity, amount: string, ref = "Ask Terroir") => [item.packageId, amount, ref];

const COUNT = "I counted 4 bottles of Nebbiolo";

describe("a delivery said while a count is open", () => {
  it.each([["I counted 4.5 bottles of Chablis", "I received 12 bottles"], [COUNT, "just received 6 bottles of the 2019"], [COUNT, "6 bottles of the 2019 arrived"], [COUNT, "we got 6 bottles of the 2019"]])(
    "%j then %j never becomes a count", async (first, second) => {
      const { counts, receives } = await converse([first, second], { ...lots([OLD, "Cellar"], [NEW, "Bar"], [CHABLIS, "Bin A"]), ...list(OLD, NEW, CHABLIS) });
      expect([...counts, ...receives]).toEqual([]);
    });

  it("asks which wine arrived when none is named", async () => {
    for (const words of ["I received 12 bottles", "just received 6 bottles of the 2019", "Receive 2 bottles of this"]) {
      const { last, reads } = await converse([words], list(OLD, NEW));
      expect(last, words).toContain("Say which wine arrived");
      expect(reads, words).toEqual([[]]);
    }
  });
});

describe("a new count while one is open", () => {
  it("counts a wine called Bin 389, and not a place", async () => {
    const data = lots([OLD, "Cellar"], [NEW, "Bar"], [wine(4, "Gamma", "Bin 389", 2018), "Cellar"]);
    expect((await converse([COUNT, "I counted 3 bottles of Bin 389"], data)).counts).toEqual([[sealed(3, 3)]]);
  });
});

describe("a place that was said", () => {
  it("is not confirmed by yes and no at once", async () => {
    expect((await converse([`${COUNT} in the bar`, "yes no"], lots([OLD, "Barrel Room"]))).counts).toEqual([]);
  });
});

describe("what is left in an open bottle", () => {
  it("takes any question mark for a question", async () => {
    const { last, counts } = await converse([COUNT, "2019 open? Thanks"], opened(OLD, NEW));
    expect(last).not.toContain("Which one did you count?");
    expect(counts).toEqual([]);
  });
});

describe("an answer about the amount", () => {
  it.each([["12 bottles please", "12"], ["12, thanks", "12"]])("takes %j", async (words, amount) => {
    expect((await converse(["Receive 2 cases of Chablis", words], list(CHABLIS))).receives).toEqual([got(CHABLIS, amount)]);
  });
});

describe("a name outside a-z", () => {
  const KOSHU = wine(5, "東京", "甲州", 2021);
  it("is not counted as another wine", async () => {
    expect((await converse(["I counted 4 bottles of 甲州"], lots([CHABLIS, "Bar"]))).counts).toEqual([]);
    expect((await converse(["I counted 4 bottles of 甲州"], lots([CHABLIS, "Bar"], [KOSHU, "Bar"]))).counts).toEqual([[sealed(2, 4)]]);
  });
});
