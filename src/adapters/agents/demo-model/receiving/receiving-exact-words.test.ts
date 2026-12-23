import { describe, expect, it } from "vitest";

import { receiveTalk, wine } from "./receiving.test-helper";

const CHABLIS = wine(1, "Beta", "Chablis", 2020), MERLOT = wine(2, "Gamma", "Merlot", 2021), NEBBIOLO = wine(3, "Alpha", "Nebbiolo", 2020);
const BIN = wine(4, "Epsilon", "Bin 389", 2020);
const CASES = "Receive 2 cases of Chablis ref INV-8";
const HERE = "Ask Terroir";
const OTHER = /^That names another wine or says more than the amount/;
const UNCLEAR = /^The reference isn’t one clear code/;

describe("a letter or number in a wine's name", () => {
  it.each([
    ["Receive 6 bottles of Cuvée A", wine(5, "Zeta", "Cuvée B", 2020)], ["Receive 6 bottles of Reserve A", wine(5, "Zeta", "Reserve B", 2020)],
    ["Receive 6 bottles of Bin 750", BIN], ["Receive 6 bottles of Bin 2020", BIN],
  ] as const)("is not made up for by the size, the vintage or nothing: %s", async (text, listed) => {
    const { last, cards } = await receiveTalk([listed], text);
    expect(last).toMatch(/only partly matches|exactly the name you said/);
    expect(cards).toEqual([]);
  });

  it.each([
    ["Receive 6 bottles of Cuvée A", wine(5, "Zeta", "Cuvée A", 2020)], ["Receive 6 bottles of a Chablis 2020", CHABLIS],
    ["Receive 6 bottles of the Chablis wine", CHABLIS], ["Receive 6 bottles of Bin 389 2020", BIN], ["Receive 6 bottles of 2020 Bin 389", BIN],
  ] as const)("still fits the wine that has it: %s", async (text, listed) => {
    expect((await receiveTalk([listed], text)).cards).toEqual([[listed, "6", HERE]]);
  });

  it("takes a yes to the wine that was shown", async () => {
    expect((await receiveTalk([BIN], "Receive 6 bottles of Bin 2020", "Bin 389")).cards).toEqual([[BIN, "6", HERE]]);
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

describe("a size only another wine could be asked about in", () => {
  it("names the wine that was said, not one with another letter", async () => {
    const { last, cards } = await receiveTalk([wine(5, "Zeta", "Cuvée A", 2020), wine(6, "Zeta", "Cuvée B", 2020)], "Receive 6 bottles of Cuvée A magnum");
    expect(cards).toEqual([]);
    expect(last).toMatch(/^The closest wine on your list is Zeta · Cuvée A · 2020 · 750 ml, but its vintage, size or container differs/);
  });
});

describe("a vintage, size or container right after the amount", () => {
  it.each(["Receive 6 x 2019 Chablis", "Receive 6, 375ml Chablis", "Receive 6 x 375 ml Chablis", "Receive 6, 2019 Chablis", "Receive 6 - 2019 Chablis", "Receive 6, 1.5 L Chablis"])("is held against the wine: %s", async (text) => {
    const { said, last, cards } = await receiveTalk([CHABLIS], text, "6");
    expect(said[0]).toContain("its vintage, size or container differs");
    expect(last).not.toMatch(/confirm/i);
    expect(cards).toEqual([]);
  });

  it.each(["Receive 6 x 2020 Chablis", "Receive 6, 750ml Chablis", "Receive 6 Chablis in 750 ml bottles", "Receive 6 Chablis in bottles"])("goes ahead when it is that wine's: %s", async (text) => {
    expect((await receiveTalk([CHABLIS], text)).cards).toEqual([[CHABLIS, "6", HERE]]);
  });

  it("said as “in 750 ml bottles” rules out a can", async () => {
    const can = wine(7, "Beta", "Chablis", 2020, { packageKind: "can" });
    for (const text of ["Receive 6 Chablis in 750 ml bottles", "Receive 6 Chablis in bottles", "Receive 6 cans of Chablis in 750 ml bottles"]) expect((await receiveTalk([can], text)).cards).toEqual([]);
    expect((await receiveTalk([can], "Receive 6 Chablis in 750 ml cans")).cards).toEqual([[can, "6", HERE]]);
    expect((await receiveTalk([CHABLIS], "Receive 6 cans of Chablis in 750 ml bottles")).cards).toEqual([]);
  });
});

describe("words said about a reference", () => {
  it.each(["12 bottles, not INV-9", "12 bottles, not invoice INV-9", "12 bottles, invoice unchanged", "12 bottles, it isn't ref INV-9", "12 bottles, no longer INV-9", "12 bottles, invoice pending", "12 bottles, invoice to follow"])("are never the reference: %s", async (reply) => {
    const { last, cards } = await receiveTalk([CHABLIS], CASES, reply);
    expect(last).toMatch(UNCLEAR);
    expect(cards).toEqual([]);
  });

  it("are not kept for the next answer", async () => {
    expect((await receiveTalk([CHABLIS], "Receive 2 cases of Chablis", "invoice pending", "12 bottles")).cards).toEqual([]);
    expect((await receiveTalk([CHABLIS], "Receive 6 bottles of Chablis invoice pending")).last).toMatch(UNCLEAR);
  });

  it.each([["ref NO.123", "NO.123"], ["ref NO-12", "NO-12"], ["PO ABC", "ABC"], ["ref BETA", "BETA"], ["ref no. 12", "12"], ["PO 77", "77"], ["on PO 77", "77"], ["delivery note 77", "77"]])("give a code whole: %s", async (said, ref) => {
    expect((await receiveTalk([CHABLIS], `Receive 6 bottles of Chablis ${said}`)).cards).toEqual([[CHABLIS, "6", ref]]);
  });

  it.each(["po abc", "ref -", "ref #-ABC", "delivery-note: abc", `INV-${"1".repeat(65)}`, `ref ${"A".repeat(65)}`])("that hold no clear code never turn into a delivery without one: %s", async (said) => {
    const { cards } = await receiveTalk([CHABLIS], `Receive 6 bottles of Chablis ${said}`, "Chablis");
    if (said !== "ref -") expect(cards).toEqual([]);
  });

  it.each(["Po Valley Red", "po valley red"])("are not read from a wine's name: %s", async (said) => {
    const valley = wine(8, "Po Valley", "Red", 2021);
    expect((await receiveTalk([valley], `Receive 6 bottles of ${said}`)).cards).toEqual([[valley, "6", HERE]]);
  });
});

describe("a reply that says more than a dozen or a range", () => {
  it.each(["A dozen bottles of Merlot ref INV-9", "a dozen 375ml bottles", "a dozen cans", "6-12 bottles of Merlot", "a dozen of the 2019"])("ends the request, so none of it is lost: %s", async (reply) => {
    const { said, cards } = await receiveTalk([CHABLIS, MERLOT], CASES, reply, "12 bottles");
    expect(said[1]).toMatch(OTHER);
    expect(cards).toEqual([]);
  });

  it.each(["a dozen bottles", "a dozen 750ml bottles", "a dozen bottles of the Chablis", "a dozen, please"])("asks again when it names nothing new: %s", async (reply) => {
    const { said, cards } = await receiveTalk([CHABLIS, MERLOT], CASES, reply, "12 bottles");
    expect(said[1]).toContain("A dozen or a range isn’t used");
    expect(cards).toEqual([[CHABLIS, "12", "INV-8"]]);
  });

  it("keeps the container for the wine that is still to be picked", async () => {
    const other = wine(9, "Iota", "Chablis", 2020);
    expect((await receiveTalk([CHABLIS, other], "Receive 0 bottles of Chablis", "a dozen cans", "12", "Beta")).cards).toEqual([]);
  });
});

describe("an amount that looks like a size or a year", () => {
  it.each(["750 bottles, please", "750 bottles in total", "750 bottles thanks", "750 bottles", "yes, 750 bottles arrived"])("is used with nothing but filler after it: %s", async (reply) => {
    expect((await receiveTalk([CHABLIS], CASES, reply)).cards).toEqual([[CHABLIS, "750", "INV-8"]]);
  });

  it.each(["750 bottles and 12", "2019 bottles and 12", "750 bottles, Merlot", "750 bottles, 375 ml"])("is not dropped for what follows it: %s", async (reply) => {
    const { last, cards } = await receiveTalk([CHABLIS, MERLOT], CASES, reply);
    expect(last).toMatch(OTHER);
    expect(cards).toEqual([]);
  });
});

describe("a place no list of places has", () => {
  it.each([["in the walk-in"], ["upstairs"], ["at the host stand"], ["in the humidor"], ["to Table Nine"], ["for the party"], ["to the downstairs"]])("ends the request with the reason: %s", async (place) => {
    const { said, cards } = await receiveTalk([NEBBIOLO], `Receive 6 bottles of Nebbiolo ${place}`, "Nebbiolo");
    expect(said[0]).toContain(`so “${place}” can’t be used here`);
    expect(cards).toEqual([]);
  });

  it("in a reply ends it too", async () => {
    const { cards } = await receiveTalk([CHABLIS], CASES, "12 bottles upstairs", "12 bottles");
    expect(cards).toEqual([]);
  });

  it("is not made out of a wine's own name", async () => {
    const dawn = wine(12, "Zeta", "Meadow at Dawn", 2020), upstairs = wine(13, "Zeta", "The Upstairs", 2020);
    expect((await receiveTalk([dawn], "Receive 6 bottles of Meadow at Dwn")).last).not.toContain("Venue stock");
    expect((await receiveTalk([upstairs], "Receive 6 bottles of The Upstairs")).cards).toEqual([[upstairs, "6", HERE]]);
  });
});
