import { describe, expect, it } from "vitest";

import { catalogEntry, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse, guidedConversation } from "../demo-conversation.test-helper";

const named = (n: number, producerName: string, wineName: string, more: { volumeMl?: number } = {}) => identity(n, { producerName, wineName, vintageYear: 2020, ...more });
const holding = (...wines: ReturnType<typeof named>[]): FakeData => ({
  stock: { lots: wines.map((one, index) => lot(index + 1, 1, 4, one, { locationLabel: "Cellar" })), bottles: [] },
  catalog: wines.map((one, index) => catalogEntry(index + 1, one)),
});
const CHABLIS = named(1, "Alpha", "Chablis"), DATA = holding(CHABLIS);
const COUNT = "I counted 2 cases of Chablis", DELIVERY = "Receive 2 cases of Chablis";
const counted = (n: number) => [[expect.objectContaining({ countedPackages: n })]];
const received = (n: number) => [[CHABLIS.packageId, String(n), expect.anything()]];

describe("a count and a delivery in one conversation", () => {
  it("gives a bare number to the delivery that was asked about last", async () => {
    const talk = await converse([COUNT, DELIVERY, "12"], DATA);
    expect(talk.counts).toEqual([]);
    expect(talk.receives).toEqual(received(12));
  });

  it("gives a bare number to the count that was asked about last", async () => {
    const talk = await converse([DELIVERY, COUNT, "12"], DATA);
    expect(talk.counts).toEqual(counted(12));
    expect(talk.receives).toEqual([]);
  });

  it("doesn't go back to the older question once the newer one is answered", async () => {
    const delivery = await converse([COUNT, DELIVERY, "12", "9"], DATA);
    expect([delivery.counts, delivery.receives]).toEqual([[], received(12)]);
    const count = await converse([DELIVERY, COUNT, "12", "9"], DATA);
    expect([count.counts, count.receives]).toEqual([counted(12), []]);
  });

  it("asks each one in full when both are finished in turn", async () => {
    const talk = await converse([COUNT, "12", DELIVERY, "9"], DATA);
    expect(talk.counts).toEqual(counted(12));
    expect(talk.receives).toEqual(received(9));
  });

  it.each([[COUNT, DELIVERY], [DELIVERY, COUNT]])("joins a number to neither when the second message was never answered: %s, %s", async (first, second) => {
    for (const status of ["failed", "pending"] as const) {
      const chat = guidedConversation(DATA);
      await chat.say(first);
      chat.lose(second, status);
      await chat.say("12");
      expect([chat.counts, chat.receives]).toEqual([[], []]);
    }
  });

  it.each([[COUNT, DELIVERY], [DELIVERY, COUNT]])("still takes the number when it is sent again after a failure: %s, %s", async (first, second) => {
    const chat = guidedConversation(DATA);
    await chat.say(first);
    await chat.say(second);
    chat.lose("12");
    await chat.say("12");
    expect([chat.counts.length, chat.receives.length]).toEqual(second === COUNT ? [1, 0] : [0, 1]);
  });
});

describe("one reading of a name for counts and deliveries", () => {
  const both = async (words: string, ...wines: ReturnType<typeof named>[]) => {
    const { counts, receives } = await converse([`I counted 6 bottles of ${words}`, `Receive 6 bottles of ${words}`], holding(...wines));
    return [counts.length, receives.length];
  };

  it.each([
    ["Cuvée A", "Alpha", "Cuvée B"], ["Cuvée A", "A Mano", "Cuvée B"], ["A Cuvée", "Alpha", "B Cuvée"], ["Cuvée 2", "Block 2", "Cuvée 1"],
  ])("prepares nothing for %s when the wine is %s %s", async (words, producer, name) => {
    expect(await both(words, named(1, producer, name))).toEqual([0, 0]);
  });

  it.each([["Cuvée A", "Alpha", "Cuvée A"], ["the Chablis", "Alpha", "Chablis"], ["a Chablis", "Alpha", "Chablis"], ["an Amarone", "Alpha", "Amarone"], ["Cuvée 2", "Block 1", "Cuvée 2"]])(
    "prepares both for %s when the wine is %s %s", async (words, producer, name) => {
      expect(await both(words, named(1, producer, name))).toEqual([1, 1]);
    });

  it("finds only the right letter in a question about the list", async () => {
    const wines = [named(1, "A Mano", "Cuvée B"), named(2, "Alpha", "Cuvée A")];
    const { last } = await converse(["Is Cuvée A on our wine list?"], holding(...wines));
    expect(last).toContain("Alpha");
    expect(last).not.toContain("A Mano");
  });

  it.each([["I counted", "If you counted 389, say “389 bottles”."], ["Receive", "If 389 arrived, say “389 bottles”."]])("says why a number that is part of the name wasn't used: %s", async (verb, advice) => {
    const start = [`${verb} 2 cases of Bin 389`, "389"], data = holding(named(1, "Alpha", "Bin 389"));
    const asked = await converse(start, data);
    expect([asked.counts, asked.receives]).toEqual([[], []]);
    expect(asked.last).toContain(`“389” is also part of a wine’s name, vintage or size, so it wasn’t used. ${advice}`);
    const settled = await converse([...start, "389 bottles"], data);
    expect(settled.counts.length + settled.receives.length).toBe(1);
    const next = await converse([...start, "5000"], data);
    expect(next.last).not.toContain("389” is also part");
  });
});

describe("one reading of magnum for counts and deliveries", () => {
  const NAME = named(1, "Alpha", "Magnum Red"), SIZE = named(2, "Alpha", "Red", { volumeMl: 1500 });
  const picked = async (messages: string[], ...wines: ReturnType<typeof named>[]) => {
    const { counts, receives, last } = await converse(messages, holding(...wines));
    return { cards: counts.length + receives.length, last, wine: receives[0]?.[0] ?? (counts[0] ? wines[Number(JSON.stringify(counts[0]).match(/3(\d\d)"/)![1]) - 1].packageId : undefined) };
  };

  it.each(["I counted", "Receive"])("asks when it may be a name or a size, and takes the size that is said next: %s", async (verb) => {
    const asked = await picked([`${verb} 6 magnum Red`], NAME, SIZE);
    expect(asked.cards).toBe(0);
    expect(asked.last).toContain("- Alpha · Magnum Red");
    expect(asked.last).toContain("- Alpha · Red");
    expect((await picked([`${verb} 6 magnum Red`, "magnums"], NAME, SIZE)).wine).toBe(SIZE.packageId);
  });

  it.each(["I counted", "Receive"])("only ever takes magnums for the size: %s", async (verb) => {
    expect((await picked([`${verb} 6 magnums of Red`], NAME, SIZE)).wine).toBe(SIZE.packageId);
    expect((await picked([`${verb} 6 magnums of Red`], NAME)).cards).toBe(0);
  });

  it("asks for a yes to a delivery of a wine with magnum in its name, and takes it", async () => {
    const asked = await picked(["Receive 6 bottles of Magnum Red"], NAME);
    expect(asked.cards).toBe(0);
    expect(asked.last).toMatch(/^“Magnum” is in its name, but it isn’t a 1,500 ml bottle\. Is it the one that arrived\?/);
    expect((await picked(["Receive 6 bottles of Magnum Red", "yes"], NAME)).wine).toBe(NAME.packageId);
  });
});
