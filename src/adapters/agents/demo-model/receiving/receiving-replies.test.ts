import { describe, expect, it } from "vitest";

import { receiveTalk, wine } from "./receiving.test-helper";

const CHABLIS = wine(1, "Beta", "Chablis", 2021);
const CASES = "Receive 2 cases of Chablis ref INV-8";
const HERE = "Ask Terroir";

describe("a reference said before the amount", () => {
  it("is kept from the first message", async () => {
    expect((await receiveTalk([CHABLIS], CASES, "12 bottles")).cards).toEqual([[CHABLIS, "12", "INV-8"]]);
  });
});

describe("an amount in a reply", () => {
  it.each(["1,000", "1,000 bottles"])("can have a comma: %s", async (reply) => {
    expect((await receiveTalk([CHABLIS], "Receive 1,200 bottles of Chablis", reply)).cards).toEqual([[CHABLIS, "1000", HERE]]);
  });

  it.each([
    [[wine(6, "Eta", "Barolo", 2019)], "Receive 750 ml Barolo", "750"],
    [[wine(7, "Epsilon", "Bin 389", 2019)], "Receive 750 ml Bin 389", "389"],
  ])("with no unit may be the wine's own number, whenever the wine is settled: %#", async (wines, first, number) => {
    const { said, cards } = await receiveTalk(wines, first, number);
    expect(cards).toEqual([]);
    expect(said[1]).toContain(`say “${number} bottles”`);
  });

  it("with no unit is checked again once the wine is known", async () => {
    const wines = [wine(8, "Epsilon", "Bin 389", 2019), wine(9, "Epsilon", "Bin 28", 2019)];
    const { cards } = await receiveTalk(wines, "Receive 0 bottles of Bin", "2", "389");
    expect(cards).toEqual([]);
  });
});
