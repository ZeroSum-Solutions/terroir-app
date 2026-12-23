import { describe, expect, it } from "vitest";

import { catalogEntry, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse, guidedConversation } from "../demo-conversation.test-helper";

const named = (n: number, producerName: string, wineName: string, vintageYear = 2020) => identity(n, { producerName, wineName, vintageYear });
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

  it.each([["Cuvée A", "Alpha", "Cuvée A"], ["the Chablis", "Alpha", "Chablis"], ["Cuvée 2", "Block 1", "Cuvée 2"]])(
    "prepares both for %s when the wine is %s %s", async (words, producer, name) => {
      expect(await both(words, named(1, producer, name))).toEqual([1, 1]);
    });

  it("finds only the right letter in a question about the list", async () => {
    const wines = [named(1, "A Mano", "Cuvée B"), named(2, "Alpha", "Cuvée A")];
    const { last } = await converse(["Is Cuvée A on our wine list?"], holding(...wines));
    expect(last).toContain("Alpha");
    expect(last).not.toContain("A Mano");
  });

  it.each(["I counted", "Receive"])("asks whether a number is the amount or part of the name: %s", async (verb) => {
    const start = [`${verb} 2 cases of Bin 389`, "389"], data = holding(named(1, "Alpha", "Bin 389"));
    const asked = await converse(start, data);
    expect([asked.counts, asked.receives]).toEqual([[], []]);
    const settled = await converse([...start, "389 bottles"], data);
    expect(settled.counts.length + settled.receives.length).toBe(1);
  });
});
