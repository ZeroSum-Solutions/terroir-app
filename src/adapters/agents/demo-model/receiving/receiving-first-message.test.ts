import { describe, expect, it } from "vitest";

import { receiveTalk, wine } from "./receiving.test-helper";

const NEBBIOLO = wine(1, "Alpha", "Nebbiolo", 2020), CHABLIS = wine(2, "Beta", "Chablis", 2021);
const HOW_MANY = /^Say how many arrived as a whole number/;
const HERE = "Ask Terroir";

describe("a number that may be part of another wine's name or size", () => {
  const CRIMES = wine(4, "Delta", "19 Crimes Red", 2019), OTHER = wine(5, "Delta", "Crimes Red", 2020);
  const SMALL = wine(6, "Beta", "Chablis", 2020), MAGNUM = wine(7, "Beta", "Chablis", 2019, { volumeMl: 1500 });

  it.each([
    ["Receive 19 Crimes Red 2020", [CRIMES, OTHER]],
    ["Receive 750 Chablis 2019", [SMALL, MAGNUM]],
  ] as const)("is asked about, also when the vintage rules that wine out: %s", async (text, wines) => {
    const { last, cards } = await receiveTalk(wines, text);
    expect(last).toMatch(HOW_MANY);
    expect(cards).toEqual([]);
  });
});

describe("words that name no wine", () => {
  it.each(["Receive 6 bottles of --", "Receive 6 bottles of 🍷", "Receive 6 bottles of the wine"])("never pick the only one listed: %s", async (text) => {
    const { last, cards } = await receiveTalk([NEBBIOLO], text);
    expect(last).toMatch(/^Say which wine arrived/);
    expect(cards).toEqual([]);
  });
});

describe("an amount", () => {
  it("leaves one wine with “and” in its name alone", async () => {
    const pair = wine(9, "Theta", "Chalk and Cheese", 2021);
    expect((await receiveTalk([pair], "Receive 6 bottles of Chalk and Cheese")).cards).toEqual([[pair, "6", HERE]]);
  });
});

describe("a reference", () => {
  it.each([
    ["invoice number 42", "42"], ["invoice no. 42", "42"], ["ref INV 42", "INV 42"], ["ref BETA", "BETA"], ["delivery DEL-9", "DEL-9"],
    ["ref INV-9.", "INV-9"], ["PO-9", "PO-9"], ["ref: AB/12-3", "AB/12-3"], ["purchase order 77", "77"],
  ])("is read whole: %s", async (said, ref) => {
    expect((await receiveTalk([CHABLIS], `Receive 6 bottles of Chablis, ${said}`)).cards).toEqual([[CHABLIS, "6", ref]]);
  });

  it("in two parts is asked for again, and nothing is prepared", async () => {
    const { last, cards } = await receiveTalk([CHABLIS], "Receive 6 bottles of Chablis ref 123 456");
    expect(last).toMatch(/^The reference isn’t one clear code/);
    expect(cards).toEqual([]);
  });

  it.each([wine(10, "Po Valley", "Red", 2021), wine(11, "Iota", "Special Delivery", 2020)])("is not read from a wine's name: %#", async (one) => {
    const name = one.producerName === "Po Valley" ? "Po Valley Red" : "Special Delivery 2020";
    expect((await receiveTalk([one], `Receive 6 bottles of ${name}`)).cards).toEqual([[one, "6", HERE]]);
  });
});

describe("a place", () => {
  it.each(["in 750 ml bottles", "at Venue stock", "in Venue stock", "today"])("is not made out of %s", async (words) => {
    expect((await receiveTalk([NEBBIOLO], `Receive 6 bottles of Nebbiolo ${words}`)).cards).toEqual([[NEBBIOLO, "6", HERE]]);
  });

  it("can be Venue stock when only the amount is missing", async () => {
    const { said, cards } = await receiveTalk([NEBBIOLO], "Receive 2020 Nebbiolo in Venue stock", "6");
    expect(said[0]).toMatch(HOW_MANY);
    expect(cards).toEqual([[NEBBIOLO, "6", HERE]]);
  });
});

describe("a name spaced another way", () => {
  it.each([["Bin389", "Bin 389"], ["Bin 389", "Bin389"]])("%s on the list is %s said", async (listed, said) => {
    const one = wine(14, "Epsilon", listed, 2019);
    expect((await receiveTalk([one], `Receive 6 bottles of ${said}`)).cards).toEqual([[one, "6", HERE]]);
  });
});
