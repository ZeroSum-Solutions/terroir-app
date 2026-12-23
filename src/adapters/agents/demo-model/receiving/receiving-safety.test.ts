import { describe, expect, it } from "vitest";

import { catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";

type Named = Parameters<typeof identity>[1];
const wine = (n: number, producerName: string, wineName: string, vintageYear: number, more: Partial<Named> = {}) =>
  identity(n, { producerName, wineName, vintageYear, ...more });
const NEBBIOLO = wine(1, "Alpha", "Nebbiolo", 2020), CHABLIS = wine(2, "Beta", "Chablis", 2021);
const PINOTAGE = wine(3, "Gamma", "Pinotage", 2022), CRIMES = wine(4, "Delta", "19 Crimes Red", 2021);
const DAWN = wine(6, "Zeta", "Meadow at Dawn", 2020);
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
});

describe("a wine that only resembles the one said", () => {
  it("is not called a yes when someone asks whether it can be received", async () => {
    const { said } = await talk(listing(PINOTAGE), "Can we receive Pinot?");
    expect(said[0]).toMatch(/^Nothing on your wine list matches “Pinot” exactly\. The closest:/);
  });
});

describe("a place said with a delivery", () => {
  it("takes Venue stock, where every delivery goes", async () => {
    expect((await talk(listing(NEBBIOLO), "Receive 6 bottles of Nebbiolo in Venue stock ref INV-4")).sent).toEqual([expect.objectContaining({ packageCount: "6", sourceRef: "INV-4" })]);
  });

  it("leaves a wine whose name holds such words alone", async () => {
    expect((await talk(listing(DAWN), "Receive 6 bottles of Meadow at Dawn")).sent).toEqual([expect.objectContaining({ packageCount: "6" })]);
  });
});

describe("the reference and the limit", () => {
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
