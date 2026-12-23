import { describe, expect, it } from "vitest";

import { receiveTalk, wine } from "./receiving.test-helper";

const NEBBIOLO = wine(1, "Alpha", "Nebbiolo", 2020), CHABLIS = wine(2, "Beta", "Chablis", 2021), MERLOT = wine(3, "Gamma", "Merlot", 2022);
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

  it("is taken once it is said with its unit", async () => {
    const { last, cards } = await receiveTalk([CRIMES, OTHER], "Receive 19 Crimes Red 2020", "19");
    expect(last).toContain("say “19 bottles”");
    expect(cards).toEqual([]);
    expect((await receiveTalk([CRIMES, OTHER], "Receive 19 Crimes Red 2020", "19 bottles")).cards).toEqual([[OTHER, "19", HERE]]);
  });

  it("is part of the name or the size once another amount is given", async () => {
    const named = await receiveTalk([CRIMES, OTHER], "Receive 19 Crimes Red 2020", "6");
    expect(named.last).toContain("19 Crimes Red · 2019");
    expect(named.cards).toEqual([]);
    const sized = await receiveTalk([SMALL, MAGNUM], "Receive 750 Chablis 2019", "6");
    expect(sized.cards).toEqual([]);
  });
});

describe("words that name no wine", () => {
  it.each(["Receive 6 bottles of --", "Receive 6 bottles of 🍷", "Receive 6 bottles of the wine"])("never pick the only one listed: %s", async (text) => {
    const { last, cards } = await receiveTalk([NEBBIOLO], text);
    expect(last).toMatch(/^Say which wine arrived/);
    expect(cards).toEqual([]);
  });
});

describe("a size", () => {
  it.each([["Receive 6 Chablis 150 L", "150 L"], ["Receive 6 bottles of 0L Chablis", "0L"]])("that no wine has is named, not dropped: %s", async (text, size) => {
    const { last, cards } = await receiveTalk([CHABLIS], text, "yes");
    expect(cards).toEqual([]);
    expect((await receiveTalk([CHABLIS], text)).last).toContain(`“${size}”`);
    expect(last).not.toMatch(/arrived\?/);
  });

  it("is not given for one no wine has when someone asks whether it can be received", async () => {
    expect((await receiveTalk([CHABLIS], "Can we receive 150 L Chablis?")).last).toMatch(/^No wine comes in a size of “150 L”/);
  });

  it("is not read from an initial or a joined word", async () => {
    const jadot = wine(8, "L. Jadot", "Chablis", 2021);
    expect((await receiveTalk([jadot], "Receive 6 L. Jadot Chablis")).cards).toEqual([[jadot, "6", HERE]]);
  });
});

describe("an amount", () => {
  it("with a comma in it is one number", async () => {
    expect((await receiveTalk([CHABLIS], "Receive 1,000 bottles of Chablis")).cards).toEqual([[CHABLIS, "1000", HERE]]);
    for (const text of ["Receive 1,200 bottles of Chablis", "Receive 2,000 Chablis"]) {
      const { last, cards } = await receiveTalk([CHABLIS], text, "Chablis");
      expect(cards).toEqual([]);
      expect(last).toContain("1 to 1,000");
    }
  });

  it.each(["Receive 2 dozen bottles of Chablis", "Receive a dozen Chablis", "Receive 6-12 bottles of Chablis", "Receive 6 to 12 bottles of Chablis", "Receive 1,5 bottles of Chablis"])("that isn't one whole number is asked for: %s", async (text) => {
    const { said, cards } = await receiveTalk([CHABLIS], text, "24");
    expect(said[0]).toMatch(HOW_MANY);
    expect(said[0]).toContain("A dozen or a range isn’t used");
    expect(cards).toEqual([[CHABLIS, "24", HERE]]);
  });

  it.each(["Receive 6 bottles of Chablis and 4 bottles of Merlot", "Receive 6 bottles of Chablis and 4 Merlot", "Receive 6 bottles of Chablis and Merlot"])("for two wines prepares nothing, now or later: %s", async (text) => {
    const { said, cards } = await receiveTalk([CHABLIS, MERLOT], text, "Merlot", "yes");
    expect(said[0]).toMatch(/^Each delivery is one wine and one amount/);
    expect(cards).toEqual([]);
  });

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
  it.each([
    ["Receive 6 bottles of Nebbiolo in 2nd floor cellar", "in 2nd floor cellar"], ["Receive 6 bottles of Nebbiolo for the bar", "for the bar"],
    ["Receive 6 bottles of Nebbiolo, cellar", "cellar"], ["Receive 6 bottles of Nebbiolo in the garage", "in the garage"],
  ])("is answered and ends the request: %s", async (text, place) => {
    const { said, cards } = await receiveTalk([NEBBIOLO], text, "Nebbiolo");
    expect(said[0]).toContain(`so “${place}” can’t be used here`);
    expect(cards).toEqual([]);
  });

  it.each(["in 750 ml bottles", "in good condition", "at Venue stock", "in Venue stock", "today"])("is not made out of %s", async (words) => {
    expect((await receiveTalk([NEBBIOLO], `Receive 6 bottles of Nebbiolo ${words}`)).cards).toEqual([[NEBBIOLO, "6", HERE]]);
  });

  it("can be Venue stock when only the amount is missing", async () => {
    const { said, cards } = await receiveTalk([NEBBIOLO], "Receive 2020 Nebbiolo in Venue stock", "6");
    expect(said[0]).toMatch(HOW_MANY);
    expect(cards).toEqual([[NEBBIOLO, "6", HERE]]);
  });

  it("is not made out of a wine's name, even misspelt", async () => {
    const dawn = wine(12, "Zeta", "Meadow at Dawn", 2020), reserve = wine(13, "Zeta", "Cellar Reserve", 2020);
    expect((await receiveTalk([dawn], "Receive 6 bottles of Meadow at Dwn")).last).not.toContain("Venue stock");
    expect((await receiveTalk([reserve], "Receive 6 bottles of Cellar Reserve")).cards).toEqual([[reserve, "6", HERE]]);
    expect((await receiveTalk([reserve], "Receive 6 bottles of Cellar Reserve in the cellar")).cards).toEqual([]);
  });

  it("says why a day can't be used", async () => {
    const { last, cards } = await receiveTalk([NEBBIOLO], "Receive 6 bottles of Nebbiolo on Monday");
    expect(last).toMatch(/^A delivery is recorded at the time you confirm it, so “on Monday” can’t be used here\./);
    expect(cards).toEqual([]);
  });
});

describe("a number of bottles of one size", () => {
  it("is not a range or a count of cases", async () => {
    expect((await receiveTalk([CHABLIS], "Receive 6 x 750ml Chablis")).cards).toEqual([[CHABLIS, "6", HERE]]);
  });
});

describe("a name spaced another way", () => {
  it.each([["Bin389", "Bin 389"], ["Bin 389", "Bin389"]])("%s on the list is %s said", async (listed, said) => {
    const one = wine(14, "Epsilon", listed, 2019);
    expect((await receiveTalk([one], `Receive 6 bottles of ${said}`)).cards).toEqual([[one, "6", HERE]]);
  });
});
