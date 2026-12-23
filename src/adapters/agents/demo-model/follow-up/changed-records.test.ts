import { describe, expect, it } from "vitest";

import { catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";

const nebbiolo = (n: number, vintageYear: number) => identity(n, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear });
const OLD = nebbiolo(1, 2019), NEW = nebbiolo(2, 2020), THIRD = nebbiolo(3, 2021);
const holding = (...wines: ReturnType<typeof nebbiolo>[]): Required<Pick<FakeData, "stock" | "catalog">> => ({
  stock: { lots: wines.map((one) => { const n = Number(one.wineId.slice(-1)); return lot(n, 1, 9, one, { locationLabel: "Cellar" }); }), bottles: [] },
  catalog: wines.map((one) => catalogEntry(Number(one.wineId.slice(-1)), one)),
});
/** Says `first`, changes the records, and answers. */
async function swapped(before: FakeData, first: string, after: FakeData, answer: string) {
  const chat = guidedConversation(before);
  await chat.say(first);
  Object.assign(chat.data, after);
  return { text: (await chat.say(answer)).text, counted: chat.counts.map(({ items }) => items), received: chat.receives.map(({ payload }) => payload) };
}

describe("records that change between the question and the answer", () => {
  it.each([["I counted 2 cases of Nebbiolo", "12"], ["Receive 2 cases of Nebbiolo", "12"]])("never puts another wine in place of the one that was shown: %s", async (first, amount) => {
    const { text, counted, received } = await swapped(holding(OLD), first, holding(NEW), amount);
    expect(text).toMatch(/^That one is no longer /);
    expect([...counted, ...received]).toEqual([]);
  });

  it("takes a number for the line it had in the list, and not for the line there now", async () => {
    const count = await swapped(holding(OLD, NEW), "I counted 4 bottles of Nebbiolo", holding(NEW, THIRD), "2");
    expect(count.counted).toEqual([[{ kind: "sealed", lotId: id(302), custodyLocationId: id(401), countedPackages: 4 }]]);
    const delivery = await swapped(holding(OLD, NEW), "Receive 6 bottles of Nebbiolo", holding(NEW, THIRD), "2");
    expect(delivery.received).toEqual([expect.objectContaining({ packageId: NEW.packageId, packageCount: "6" })]);
  });

  it.each(["I counted 4 bottles of Nebbiolo", "Receive 6 bottles of Nebbiolo"])("prepares nothing when the picked line is gone: %s", async (first) => {
    const { text, counted, received } = await swapped(holding(OLD, NEW), first, holding(NEW), "1");
    expect(text).toMatch(/^That one is no longer /);
    expect([...counted, ...received]).toEqual([]);
  });
});

it("keeps to the wine it named when the page moves on", async () => {
  const chat = guidedConversation(holding(OLD, NEW)), page = (wine: typeof OLD) => ({ entity: { kind: "wine" as const, id: wine.wineId } });
  expect((await chat.say("I counted 2 cases of this", page(OLD))).text).toContain("Nebbiolo · 2019");
  await chat.say("4", page(NEW));
  expect(chat.counts.map(({ items }) => items)).toEqual([[{ kind: "sealed", lotId: id(301), custodyLocationId: id(401), countedPackages: 4 }]]);
});
