import { describe, expect, it } from "vitest";

import { receiveTalk, wine } from "./receiving.test-helper";

const CHABLIS = wine(1, "Beta", "Chablis", 2021), MERLOT = wine(2, "Gamma", "Merlot", 2022), PINOTAGE = wine(3, "Gamma", "Pinotage", 2020);
const BAROLO = wine(4, "Eta", "Barolo", 2019), BAROLO_NEW = wine(5, "Eta", "Barolo", 2020);
const CASES = "Receive 2 cases of Chablis ref INV-8";
const HERE = "Ask Terroir";

describe("a reference in a reply", () => {
  it.each([
    ["12 bottles, INV-9", "INV-9"], ["12 bottles, PO-9", "PO-9"], ["12 bottles, ref INV-9.", "INV-9"], ["12 bottles, ref BETA", "BETA"],
    ["12 bottles, delivery DEL-9", "DEL-9"], ["12 bottles, invoice number 42", "42"], ["12 bottles", "INV-8"],
  ])("is read whole: %s", async (reply, ref) => {
    expect((await receiveTalk([CHABLIS], CASES, reply)).cards).toEqual([[CHABLIS, "12", ref]]);
  });

  it("said before the amount is kept, letters or not", async () => {
    expect((await receiveTalk([CHABLIS], CASES, "ref ABC", "12")).cards).toEqual([[CHABLIS, "12", "ABC"]]);
  });

  it("that isn't one code ends the request", async () => {
    const { said, cards } = await receiveTalk([CHABLIS], CASES, "ref 123 456", "12");
    expect(said[1]).toMatch(/^The reference isn’t one clear code/);
    expect(cards).toEqual([]);
  });

  it("goes with an amount that is also a listed size", async () => {
    expect((await receiveTalk([CHABLIS], CASES, "750 bottles, ref INV-9")).cards).toEqual([[CHABLIS, "750", "INV-9"]]);
  });
});

describe("an amount in a reply", () => {
  it.each(["1,000", "1,000 bottles"])("can have a comma: %s", async (reply) => {
    expect((await receiveTalk([CHABLIS], "Receive 1,200 bottles of Chablis", reply)).cards).toEqual([[CHABLIS, "1000", HERE]]);
  });

  it.each(["2 dozen", "2 dozen bottles", "6-12 bottles", "6-12", "6 to 12"])("that isn't one whole number is asked for again: %s", async (reply) => {
    const { said, cards } = await receiveTalk([CHABLIS], CASES, reply, "24");
    expect(said[1]).toContain("A dozen or a range isn’t used");
    expect(cards).toEqual([[CHABLIS, "24", "INV-8"]]);
  });

  it("that isn't one whole number does not leave the old one standing", async () => {
    const { said, cards } = await receiveTalk([PINOTAGE], "Receive 6 bottles of Pinot", "yes, 2 dozen bottles", "24");
    expect(said[1]).toContain("A dozen or a range isn’t used");
    expect(cards.every(([, count]) => count === "24")).toBe(true);
  });

  it.each([
    [[wine(6, "Eta", "Barolo", 2019)], "Receive 750 ml Barolo", "750"],
    [[wine(7, "Epsilon", "Bin 389", 2019)], "Receive 750 ml Bin 389", "389"],
  ])("with no unit may be the wine's own number, whenever the wine is settled: %#", async (wines, first, number) => {
    const { said, cards } = await receiveTalk(wines, first, number, "2019");
    expect(cards).toEqual([]);
    expect(said[1]).toContain(`say “${number} bottles”`);
  });

  it("with no unit is checked again once the wine is known", async () => {
    const wines = [wine(8, "Epsilon", "Bin 389", 2019), wine(9, "Epsilon", "Bin 28", 2019)];
    const { cards } = await receiveTalk(wines, "Receive 0 bottles of Bin", "389", "Bin 389");
    expect(cards).toEqual([]);
  });
});

describe("a place in a reply", () => {
  const reserve = wine(10, "Zeta", "Cellar Reserve", 2019), later = wine(11, "Zeta", "Cellar Reserve", 2020);
  it.each([
    [[BAROLO, BAROLO_NEW], "Receive 6 bottles of Barolo", "the 2019 in the wine bar", "in the wine bar"],
    [[reserve, later], "Receive 6 bottles of Cellar Reserve", "the 2019 in the cellar", "in the cellar"],
    [[reserve, later], "Receive 6 bottles of Cellar Reserve", "the 2019 in the wine cellar", "in the wine cellar"],
    [[CHABLIS], "Receive 2 cases of Chablis", "12 bottles in the cellar", "in the cellar"],
  ] as const)("is answered and ends the request: %#", async (wines, first, reply, place) => {
    const { said, cards } = await receiveTalk(wines, first, reply, "12", "yes");
    expect(said[1]).toContain(`so “${place}” can’t be used here. No delivery was prepared.`);
    expect(cards).toEqual([]);
  });

  it("can be Venue stock", async () => {
    expect((await receiveTalk([CHABLIS], CASES, "12 bottles in Venue stock")).cards).toEqual([[CHABLIS, "12", "INV-8"]]);
  });
});

describe("a wine that only resembles the one said", () => {
  it.each(["2020", "750 ml"])("needs a yes or its name, not only %s", async (reply) => {
    const { last, cards } = await receiveTalk([PINOTAGE], "Receive 6 bottles of Pinot", reply);
    expect(last).toMatch(/Is it the one that arrived\?/);
    expect(cards).toEqual([]);
    expect((await receiveTalk([PINOTAGE], "Receive 6 bottles of Pinot", reply, "yes")).cards).toEqual([[PINOTAGE, "6", HERE]]);
  });

  it("takes its whole name", async () => {
    expect((await receiveTalk([PINOTAGE], "Receive 6 bottles of Pinot", "Pinotage")).cards).toEqual([[PINOTAGE, "6", HERE]]);
  });

  it("takes the amount said with the yes", async () => {
    expect((await receiveTalk([PINOTAGE], "Receive 6 bottles of Pinot", "yes, 750 bottles")).cards).toEqual([[PINOTAGE, "750", HERE]]);
    const { last, cards } = await receiveTalk([PINOTAGE], "Receive 6 bottles of Pinot", "yes, 2020 bottles");
    expect(last).toContain("1 to 1,000");
    expect(cards).toEqual([]);
  });

  it("drops no part of a longer yes", async () => {
    const { said, cards } = await receiveTalk([PINOTAGE], "Receive 6 bottles of Pinot ref INV-8", "yes, 12 bottles in the cellar, ref INV-9", "yes");
    expect(said[1]).toContain("“in the cellar” can’t be used here");
    expect(cards).toEqual([]);
    expect((await receiveTalk([PINOTAGE], "Receive 6 bottles of Pinot ref INV-8", "yes, 12 bottles, ref INV-9")).cards).toEqual([[PINOTAGE, "12", "INV-9"]]);
  });
});

describe("a reply that contradicts the request", () => {
  it.each([
    ["12 bottles, not that one", /^You said that isn’t the wine that arrived/],
    ["6 bottles of Merlot", /^That names another wine/],
    ["12 bottles of Chablis and 6 bottles of Merlot", /^Each delivery is one wine and one amount/],
  ])("ends it, and no later number brings it back: %s", async (reply, answer) => {
    const { said, cards } = await receiveTalk([CHABLIS, MERLOT], "Receive 2 cases of Chablis", reply, "6", "yes");
    expect(said[1]).toMatch(answer);
    expect(cards).toEqual([]);
  });
});
