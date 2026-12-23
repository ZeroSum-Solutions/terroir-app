import { describe, expect, it } from "vitest";
import { withoutPrices } from "./wine-knowledge-port.prices";

describe("prices in a wine question", () => {
  it.each([
    ["wines with lamb for under $20", "wines with lamb", ["under $20"]], ["reds over €50 a bottle", "reds", ["over €50 a bottle"]], ["red around 30 dollars", "red", ["around 30 dollars"]],
    ["dry white under 25", "dry white", ["under 25"]], ["red between $20 and $30", "red", ["between $20 and $30"]], ["$20 red", "red", ["$20"]], ["red for at least £15", "red", ["at least £15"]],
  ])("takes the price out of %s", (query, asked, prices) => {
    expect(withoutPrices(query)).toEqual({ asked, prices });
  });

  it.each(["reds over 2015", "a 2020 red", "whites under 750 ml", "red over 5 years old", "lamb for 20 guests", "red under 13% alcohol", "about 20 people", "wine for lamb"])("leaves %s whole", (query) => {
    expect(withoutPrices(query)).toEqual({ asked: query, prices: [] });
  });
});
