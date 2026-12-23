import { describe, expect, it } from "vitest";

import { catalogEntry, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";

const named = (n: number, producerName: string, wineName: string, vintageYear: number) => identity(n, { producerName, wineName, vintageYear });
const WINES = [named(1, "Alpha", "Nebbiolo", 2019), named(2, "Alpha", "Nebbiolo", 2020), named(3, "Beta", "Chablis", 2019)];
const DATA: FakeData = {
  stock: { lots: WINES.map((one, index) => lot(index + 1, 1, 4, one, { locationLabel: "Cellar" })), bottles: [] },
  catalog: WINES.map((one, index) => catalogEntry(index + 1, one)),
};
const cards = (chat: ReturnType<typeof guidedConversation>) => chat.receives.map(({ payload }) => (payload as { packageId: string }).packageId);

describe("a message that was never answered", () => {
  it.each(["failed", "pending"] as const)("closes the question before it, so a later answer joins nothing older: %s", async (status) => {
    const chat = guidedConversation(DATA);
    expect((await chat.say("Receive 6 bottles of Nebbiolo")).text).toMatch(/^More than one wine matches/);
    chat.lose("Receive 12 bottles of Chablis", status);
    await chat.say("2019");
    expect(cards(chat)).toEqual([]);
    await chat.say("the 2019 one");
    expect(cards(chat)).toEqual([]);
  });

  it("keeps the question open when it was the answer and is sent again", async () => {
    const chat = guidedConversation(DATA);
    await chat.say("Receive 6 bottles of Nebbiolo");
    chat.lose("2019");
    chat.lose("2019");
    await chat.say(" 2019 ");
    expect(cards(chat)).toEqual([WINES[0].packageId]);
  });

  it("leaves a request made after it alone", async () => {
    const chat = guidedConversation(DATA);
    await chat.say("Receive 6 bottles of Nebbiolo");
    chat.lose("Receive 12 bottles of Chablis");
    await chat.say("Receive 3 bottles of Nebbiolo");
    await chat.say("2020");
    expect(cards(chat)).toEqual([WINES[1].packageId]);
  });

  it("closes a count that was waiting for an answer too", async () => {
    const chat = guidedConversation(DATA);
    expect((await chat.say("I counted 3 bottles of Nebbiolo")).text).toMatch(/Which one did you count/);
    chat.lose("I counted 5 bottles of Chablis");
    await chat.say("2019");
    expect(chat.counts).toEqual([]);
  });
});
