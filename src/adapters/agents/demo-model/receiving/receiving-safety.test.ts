import { describe, expect, it } from "vitest";

import { catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { parseReceivingIntent } from "./index";

type Named = Parameters<typeof identity>[1];
const wine = (n: number, producerName: string, wineName: string, vintageYear: number, more: Partial<Named> = {}) =>
  identity(n, { producerName, wineName, vintageYear, ...more });
const NEBBIOLO = wine(1, "Alpha", "Nebbiolo", 2020), CHABLIS = wine(2, "Beta", "Chablis", 2021);
const PINOTAGE = wine(3, "Gamma", "Pinotage", 2022), CRIMES = wine(4, "Delta", "19 Crimes Red", 2021);
const BIN = wine(5, "Epsilon", "Bin 389", 2019), DAWN = wine(6, "Zeta", "Meadow at Dawn", 2020);
const BAROLO = wine(7, "Eta", "Barolo", 2019), BAROLO_NEW = wine(8, "Eta", "Barolo", 2020);

const listing = (...wines: ReturnType<typeof identity>[]): FakeData => ({
  stock: { lots: wines.map((one, index) => lot(index + 1, 1, 4, one, { locationLabel: "Cellar" })), bottles: [] },
  catalog: wines.map((one, index) => catalogEntry(index + 1, one)),
});

async function talk(data: FakeData, ...messages: string[]) {
  const chat = guidedConversation(data);
  const said: string[] = [];
  let last = null as Awaited<ReturnType<typeof chat.say>> | null;
  for (const message of messages) { last = await chat.say(message); said.push(last.text); }
  return { said, last: last!, sent: chat.receives.map(({ payload }) => payload) };
}

describe("a year or a size is never how many arrived", () => {
  it.each([
    ["Receive 2019 Nebbiolo", { vintage: 2019, wineQuery: "Nebbiolo" }],
    ["Receive 750 ml Nebbiolo", { volumeMl: 750, wineQuery: "Nebbiolo" }],
    ["Receive 75cl Nebbiolo 2020", { volumeMl: 750, vintage: 2020, wineQuery: "Nebbiolo" }],
    ["Receive 1.5 L bottles of Nebbiolo", { volumeMl: 1500, packageKind: "bottle", wineQuery: "Nebbiolo" }],
    ["Receive 750ml cases of Nebbiolo", { volumeMl: 750, unit: "case", wineQuery: "Nebbiolo" }],
  ])("reads %s with no amount", (text, expected) => {
    expect(parseReceivingIntent(text)).toMatchObject({ quantity: 0, rawQuantity: "", ...expected });
  });

  it("keeps an amount beside a year and a size", () => {
    expect(parseReceivingIntent("Receive 6 Nebbiolo 2019 1.5L")).toMatchObject({ quantity: 6, vintage: 2019, volumeMl: 1500, wineQuery: "Nebbiolo" });
    expect(parseReceivingIntent("Receive 6 L'Ancien")).toMatchObject({ quantity: 6, wineQuery: "L'Ancien" });
  });

  it("asks for the amount, and holds the vintage against the wine that is there", async () => {
    const { said, sent } = await talk(listing(NEBBIOLO), "Receive 2019 Nebbiolo", "12");
    expect(said[0]).toMatch(/^Say how many arrived as a whole number/);
    expect(said[1]).toMatch(/^The closest wine on your list is Alpha · Nebbiolo · 2020 · 750 ml, but its vintage/);
    expect(sent).toEqual([]);
  });

  it("records the amount given next when the vintage is right", async () => {
    const { said, sent } = await talk(listing(NEBBIOLO), "Receive 2020 Nebbiolo", "12");
    expect(said[0]).toContain("Alpha · Nebbiolo · 2020");
    expect(sent).toEqual([expect.objectContaining({ packageId: id(201), packageCount: "12" })]);
  });

  it.each([[CRIMES, "Receive 19 Crimes"], [CHABLIS, "Receive 750 Chablis"]])("asks when the number is the wine's own: %#", async (one, text) => {
    const { said, sent } = await talk(listing(one), text, "6");
    expect(said[0]).toMatch(/^Say how many arrived as a whole number/);
    expect(sent).toEqual([expect.objectContaining({ packageCount: "6" })]);
  });

  it("still takes a plain number, and a number said with its unit", async () => {
    expect((await talk(listing(NEBBIOLO), "Receive 6 Nebbiolo")).sent).toEqual([expect.objectContaining({ packageCount: "6" })]);
    expect((await talk(listing(CRIMES), "Receive 19 bottles of 19 Crimes")).sent).toEqual([expect.objectContaining({ packageCount: "19" })]);
  });

  it("does not take a listed size or name for the bottles in the cases", async () => {
    const sized = await talk(listing(CHABLIS), "Receive 2 cases of Chablis", "750");
    expect(sized.said[1]).toMatch(/^Cases hold different numbers/);
    expect(sized.sent).toEqual([]);
    const named = await talk(listing(BIN), "Receive 2 cases of Bin 389", "389");
    expect(named.sent).toEqual([]);
    expect((await talk(listing(CHABLIS), "Receive 2 cases of Chablis", "750", "750 bottles")).sent).toEqual([expect.objectContaining({ packageCount: "750" })]);
  });
});

describe("a vintage or size said with a name that several wines have", () => {
  const MAGNUM = wine(9, "Beta", "Chablis", 2021, { volumeMl: 1500 });
  it.each([
    [["Receive 6 bottles of 2019 Barolo"], [BAROLO, BAROLO_NEW], "6", 1],
    [["Receive 2020 Barolo", "12"], [BAROLO, BAROLO_NEW], "12", 2],
    [["Receive 3 bottles of 1.5L Chablis"], [CHABLIS, MAGNUM], "3", 2],
    [["Receive 750 ml Chablis", "3"], [CHABLIS, MAGNUM], "3", 1],
  ] as const)("picks the wine it belongs to: %j", async (messages, wines, packageCount, n) => {
    const { said, sent } = await talk(listing(...wines), ...messages);
    if (messages.length > 1) expect(said[0]).toMatch(/^Say how many arrived as a whole number.* The wine is:\n- /);
    expect(sent).toEqual([expect.objectContaining({ packageCount, packageId: catalogEntry(n, wines[n - 1]).packageId })]);
  });

  it("offers only the wines that agree, and all of them when none does", async () => {
    const other = wine(10, "Theta", "Barolo", 2019);
    const some = await talk(listing(BAROLO, BAROLO_NEW, other), "Receive 6 bottles of 2019 Barolo", "Theta");
    expect(some.said[0]).toContain("Eta · Barolo · 2019");
    expect(some.said[0]).toContain("Theta · Barolo · 2019");
    expect(some.said[0]).not.toContain("2020");
    expect(some.sent).toEqual([expect.objectContaining({ packageCount: "6", packageId: other.packageId })]);
    const none = await talk(listing(BAROLO, BAROLO_NEW), "Receive 6 bottles of 2015 Barolo");
    expect(none.said[0]).toContain("2019");
    expect(none.said[0]).toContain("2020");
    expect(none.sent).toEqual([]);
  });
});

describe("a wine that only resembles the one said", () => {
  it.each([["the name", ["Receive 6 bottles of Pinot"]], ["the name and then the amount", ["Receive 0 bottles of Pinot", "6"]]])("is shown for a yes after %s", async (_, messages) => {
    const { last, sent } = await talk(listing(PINOTAGE), ...messages);
    expect(last.text).toMatch(/^Nothing on your wine list has exactly the name you said\. Is it the one that arrived\?/);
    expect(last.text).toContain("Pinotage");
    expect(sent).toEqual([]);
    expect((await talk(listing(PINOTAGE), ...messages, "yes")).sent).toEqual([expect.objectContaining({ packageCount: "6", packageId: id(203) })]);
  });

  it("is not called a yes when someone asks whether it can be received", async () => {
    const { said } = await talk(listing(PINOTAGE), "Can we receive Pinot?");
    expect(said[0]).toMatch(/^Nothing on your wine list matches “Pinot” exactly\. The closest:/);
  });
});

describe("a place said with a delivery", () => {
  it.each(["Receive 6 bottles of Nebbiolo in the cellar", "Receive 6 bottles of Nebbiolo to Rack 2, ref INV-4", "Receive 0 bottles of Nebbiolo into the back bar"])("is answered, never dropped: %s", async (text) => {
    const { said, sent } = await talk(listing(NEBBIOLO), text, "Nebbiolo");
    expect(said[0]).toMatch(/^Every delivery is recorded in Venue stock/);
    expect(said[0]).toMatch(/say it again without “(?:in the cellar|to Rack 2|into the back bar)”/);
    expect(sent).toEqual([]);
  });

  it("takes Venue stock, where every delivery goes", async () => {
    expect((await talk(listing(NEBBIOLO), "Receive 6 bottles of Nebbiolo in Venue stock ref INV-4")).sent).toEqual([expect.objectContaining({ packageCount: "6", sourceRef: "INV-4" })]);
  });

  it("leaves a wine whose name holds such words alone", async () => {
    expect((await talk(listing(DAWN), "Receive 6 bottles of Meadow at Dawn")).sent).toEqual([expect.objectContaining({ packageCount: "6" })]);
  });

  it("does not let a place in an answer find a wine", async () => {
    const { said, sent } = await talk(listing(BAROLO, BAROLO_NEW), "Receive 6 bottles of Barolo", "the 2019 in the bar", "2019");
    expect(said[1]).toMatch(/^Nothing there fits that answer\. Which one arrived\?/);
    expect(sent).toEqual([expect.objectContaining({ packageId: id(207) })]);
  });
});

describe("the reference and the limit", () => {
  it("uses the reference said last", async () => {
    const { sent } = await talk(listing(CHABLIS), "Receive 2 cases of Chablis ref INV-8", "12 bottles, ref INV-9");
    expect(sent).toEqual([expect.objectContaining({ packageCount: "12", sourceRef: "INV-9" })]);
  });

  it("keeps a reference given before the amount", async () => {
    const { said, sent } = await talk(listing(CHABLIS), "Receive 2 cases of Chablis", "ref INV-9", "12");
    expect(said[1]).toMatch(/^Cases hold different numbers/);
    expect(sent).toEqual([expect.objectContaining({ packageCount: "12", sourceRef: "INV-9" })]);
  });

  it("takes 1,000 packages and no more", async () => {
    expect((await talk(listing(CHABLIS), "Receive 1000 bottles of Chablis")).sent).toHaveLength(1);
    const { said, sent } = await talk(listing(CHABLIS), "Receive 1001 bottles of Chablis", "600");
    expect(said[0]).toMatch(/^Say how many arrived as a whole number, from 1 to 1,000\./);
    expect(sent).toEqual([expect.objectContaining({ packageCount: "600" })]);
  });

  it("prepares nothing from a message too long to read back whole", async () => {
    const long = `Receive 2 cases of Chablis${" ".repeat(1500)}ref INV-42`;
    const { said, sent } = await talk(listing(CHABLIS), long, "12 bottles");
    expect(said[0]).toMatch(/^Cases hold different numbers/);
    expect(sent).toEqual([]);
  });
});
