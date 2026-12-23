import { describe, expect, it } from "vitest";

import { receiveTalk, wine } from "./receiving.test-helper";

const CHABLIS = wine(1, "Beta", "Chablis", 2020);
const BIN = wine(4, "Epsilon", "Bin 389", 2020);
const CASES = "Receive 2 cases of Chablis ref INV-8";
const HERE = "Ask Terroir";
const UNCLEAR = /^The reference isn’t one clear code/;

describe("a letter or number in a wine's name", () => {
  it.each([
    ["Receive 6 bottles of Cuvée A", wine(5, "Zeta", "Cuvée A", 2020)], ["Receive 6 bottles of a Chablis 2020", CHABLIS],
    ["Receive 6 bottles of the Chablis wine", CHABLIS], ["Receive 6 bottles of Bin 389 2020", BIN], ["Receive 6 bottles of 2020 Bin 389", BIN],
  ] as const)("still fits the wine that has it: %s", async (text, listed) => {
    expect((await receiveTalk([listed], text)).cards).toEqual([[listed, "6", HERE]]);
  });

  it("is asked about when it is joined to the name", async () => {
    const crimes = wine(6, "Delta", "19Crimes", 2021);
    for (const first of ["Receive 2 cases of 19Crimes", "Receive 0 bottles of 19Crimes"]) {
      const { last, cards } = await receiveTalk([crimes], first, "19");
      expect(last).toContain("say “19 bottles”");
      expect(cards).toEqual([]);
    }
    expect((await receiveTalk([crimes], "Receive 19 Crimes")).cards).toEqual([]);
    expect((await receiveTalk([crimes], "Receive 2 cases of 19Crimes", "19 bottles")).cards).toEqual([[crimes, "19", HERE]]);
  });
});

describe("words said about a reference", () => {
  it("are not kept for the next answer", async () => {
    expect((await receiveTalk([CHABLIS], "Receive 2 cases of Chablis", "invoice pending", "12 bottles")).cards).toEqual([]);
    expect((await receiveTalk([CHABLIS], "Receive 6 bottles of Chablis invoice pending")).last).toMatch(UNCLEAR);
  });

  it.each([["ref NO.123", "NO.123"], ["ref NO-12", "NO-12"], ["PO ABC", "ABC"], ["ref BETA", "BETA"], ["ref no. 12", "12"], ["PO 77", "77"], ["on PO 77", "77"], ["delivery note 77", "77"]])("give a code whole: %s", async (said, ref) => {
    expect((await receiveTalk([CHABLIS], `Receive 6 bottles of Chablis ${said}`)).cards).toEqual([[CHABLIS, "6", ref]]);
  });

  it.each(["po abc", "ref -", "ref #-ABC", "delivery-note: abc", `INV-${"1".repeat(65)}`, `ref ${"A".repeat(65)}`])("that hold no clear code never turn into a delivery without one: %s", async (said) => {
    const { cards } = await receiveTalk([CHABLIS], `Receive 6 bottles of Chablis ${said}`, "1");
    expect(cards).toEqual([]);
  });

  it.each(["Po Valley Red", "po valley red"])("are not read from a wine's name: %s", async (said) => {
    const valley = wine(8, "Po Valley", "Red", 2021);
    expect((await receiveTalk([valley], `Receive 6 bottles of ${said}`)).cards).toEqual([[valley, "6", HERE]]);
  });
});

describe("a reply that says more than a dozen or a range", () => {
  it("keeps the container for the wine that is still to be picked", async () => {
    const other = wine(9, "Iota", "Chablis", 2020);
    expect((await receiveTalk([CHABLIS, other], "Receive 0 bottles of Chablis", "a dozen cans", "12", "1")).cards).toEqual([]);
  });
});

describe("an amount that looks like a size or a year", () => {
  it.each(["750 bottles, please", "750 bottles thanks", "750 bottles"])("is used with nothing but filler after it: %s", async (reply) => {
    expect((await receiveTalk([CHABLIS], CASES, reply)).cards).toEqual([[CHABLIS, "750", "INV-8"]]);
  });
});

describe("a place no list of places has", () => {
  it("in a reply ends it too", async () => {
    const { cards } = await receiveTalk([CHABLIS], CASES, "12 bottles upstairs", "12 bottles");
    expect(cards).toEqual([]);
  });
});
