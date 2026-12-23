import { describe, expect, it } from "vitest";

import { bottle, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse } from "../demo-conversation.test-helper";

const NEBBIOLO = identity(1, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: 2019 });
const CHABLIS = identity(2, { producerName: "Beta", wineName: "Chablis", vintageYear: 2021 });
const data = (): FakeData => ({ stock: {
  lots: [lot(1, 1, 9, NEBBIOLO, { locationLabel: "Cellar" }), lot(2, 2, 6, CHABLIS, { locationLabel: "Bar" })],
  bottles: [bottle(1, 2, 2, "open", 450, CHABLIS, { locationLabel: "Bar" })],
} });
const NEBBIOLO_4 = [{ kind: "sealed", lotId: id(301), custodyLocationId: id(401), countedPackages: 4 }];
const CHABLIS_300 = [{ kind: "bottle", bottleId: id(501), countedRemainingMl: 300 }];

describe("a plain count of one wine", () => {
  it.each([
    "I counted 4 bottles of Nebbiolo", "Count 4 bottles of Nebbiolo", "Counted 4 Nebbiolo", "I counted 4 Nebbiolo", "i counted 4 nebbiolo.",
    "We've counted 4 bottles of the Nebbiolo", "I’ve just counted 4 bottles of Nebbiolo", "I just counted 4 bottles of Nebbiolo", "I counted only 4 bottles of Nebbiolo",
    "Exact count 4 bottles of Nebbiolo", "Count as 4 bottles of Nebbiolo", "Please count 4 bottles of Nebbiolo", "Ok, I counted 4 bottles of Nebbiolo", "Yes, I counted 4 bottles of Nebbiolo",
    "I counted 4 sealed bottles of Nebbiolo", "I counted 4 btls of Nebbiolo", "I counted 4 packages of Nebbiolo", "I counted 4 unopened bottles of Nebbiolo",
    "I counted 4 bottles of Nebbiolo in the cellar", "I counted 4 bottles of Nebbiolo at the Cellar.", "I counted 4 of the 2019 Nebbiolo", "I counted 4 bottles of Alpha Nebbiolo 2019",
    "I counted 4 bottles of 2019 Nebbiolo from Alpha", "I counted 4 bottles of Nebbiolo 2019 750 ml", "I counted 4 bottles of Nebbiolo wine",
    "I counted 4 bottles of Nebbiolo in stock", "I counted 4 bottles of Nebbiolo in total", "I counted 4 bottles of Nebbiolo here", "I counted 4 bottles of Nebbiolo right now",
    "I counted 4 bottles of Nebbiolo please", "I counted 4 bottles of Nebbiolo on hand", "I counted 4 bottles of our Nebbiolo", "I counted 4 bottles of Alpha · Nebbiolo · 2019 · 750 ml",
  ])("prepares it from %j", async (words) => {
    expect((await converse([words], data())).counts).toEqual([NEBBIOLO_4]);
  });

  it("asks once when “left” may end the wine’s name", async () => {
    const { counts, texts } = await converse(["I counted 4 bottles of Nebbiolo left", "yes"], data());
    expect(texts[0]).toMatch(/^“Left” or “remaining” isn’t in its name\. Is it the one you counted\?/);
    expect(counts).toEqual([NEBBIOLO_4]);
  });

  it.each([
    "I counted 300 ml of Chablis", "I counted 300 ml Chablis", "I counted 300ml of Chablis in the bar", "I counted 300 millilitres of Chablis", "I counted 300 ml left in the bottle of Chablis",
    "I counted 300 ml in the open bottle of Chablis", "I counted 300 ml of the 2021 Chablis",
  ])("prepares what is left from %j", async (words) => {
    expect((await converse([words], data())).counts).toEqual([CHABLIS_300]);
  });

  it.each(["I counted 300 ml", "I counted 300 ml of this", "I counted 300 ml in this bottle", "I counted 300 ml left in the bottle"])("reads the bottle on the page from %j", async (words) => {
    expect((await converse([words], data(), { entity: { kind: "bottle", id: id(501) } })).counts).toEqual([CHABLIS_300]);
  });

  it.each(["I counted 4 bottles of this", "I counted 4 bottles", "I counted 4 bottles of this wine", "I counted 4 of these"])("reads the wine on the page from %j", async (words) => {
    expect((await converse([words], data(), { entity: { kind: "wine", id: NEBBIOLO.wineId } })).counts).toEqual([NEBBIOLO_4]);
  });
});
