import { describe, expect, it } from "vitest";

import { catalogEntry, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";
import { converse, guidedConversation } from "./demo-conversation.test-helper";
import { parseRequest } from "./parse-request";

const wines = (...names: string[]) => ({ stock: { lots: names.map((wineName, i) => lot(i + 1, i + 1, 4, identity(i + 1, { producerName: "Alpha", wineName }))), bottles: [] } });

describe("jobs that live only on a screen", () => {
  it.each([
    ["Open a bottle of Nebbiolo", "service"], ["Pour 2 glasses of Nebbiolo", "service"], ["Can you write off the Barolo?", "service"],
    ["Please close this bottle", "service"], ["Undo the last pour", "service"], ["Order more Nebbiolo", "order"], ["Move this bottle to the bar", "move"],
    ["Give Sam access to the team", "team"], ["Rename the cellar room", "venue"], ["Reset my password", "account"],
  ])("sends %j to a screen", (message, job) => {
    expect(parseRequest(message)).toEqual({ kind: "redirect", job });
  });

  it("names the screen and says nothing was changed, with no menu of other questions", async () => {
    const chat = guidedConversation(wines("Nebbiolo"));
    const { text, reads } = await chat.say("Open a bottle of Nebbiolo");
    expect(text).toContain("Service screen");
    expect(text).toContain("Nothing was changed.");
    expect(text).not.toContain("Here’s what you can ask");
    expect(reads).toEqual([]);
    expect(chat.counts).toEqual([]);
    expect(chat.receives).toEqual([]);
  });

  it("leaves questions about the same words alone", () => {
    for (const [message, kind] of [["Which bottles are open?", "stock"], ["What happened to this bottle?", "history"], ["Change the music", "help"], ["What did we order?", "stock"]] as const) {
      expect(parseRequest(message).kind).not.toBe("redirect");
      if (kind !== "stock") expect(parseRequest(message).kind).toBe(kind);
    }
  });
});

describe("a wine whose name starts with a word Ask also uses", () => {
  it.each(["How many bottles of Open Road do we have?", "Do we have Open Road?", "Is Open Road in stock?"])("finds the wine for %j", async (message) => {
    const { text, reads } = await guidedConversation(wines("Open Road", "Nebbiolo")).say(message);
    expect(reads).toEqual(["stock_on_hand"]);
    expect(text).toContain("Open Road");
    expect(text).toContain("4 sealed");
    expect(text).not.toContain("Nebbiolo");
  });

  it("still reads “open” as the state in the usual wording", async () => {
    const { text } = await guidedConversation(wines("Open Road")).say("Which bottles are open?");
    expect(text).toContain("No bottles are open here");
  });

  it("finds Box Room as a name and as a place", async () => {
    for (const message of ["Is Box Room in stock?", "What is in the Box Room?"]) {
      const { text } = await guidedConversation(wines("Box Room")).say(message);
      expect(text).toContain("Box Room");
    }
  });
});

describe("a new amount for what was just prepared", () => {
  it("makes the same count again with the new amount", async () => {
    for (const second of ["make it 3", "actually 3", "no, make it 3 bottles"]) {
      const { counts } = await converse(["I counted 4 bottles of Nebbiolo", second], wines("Nebbiolo"));
      expect(counts.map((items) => (items[0] as { countedPackages: number }).countedPackages)).toEqual([4, 3]);
      expect(counts[1][0]).toMatchObject({ lotId: (counts[0][0] as { lotId: string }).lotId });
    }
  });

  it("does the same for a delivery", async () => {
    const catalog = [catalogEntry(1, identity(1, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: 2020 }))];
    const { receives } = await converse(["Receive 6 bottles of Nebbiolo", "make it 3"], { catalog });
    expect(receives.map(([, count]) => count)).toEqual(["6", "3"]);
  });

  it("takes a bare number or a year for nothing, and after no request does nothing", async () => {
    expect((await converse(["I counted 4 bottles of Nebbiolo", "3"], wines("Nebbiolo"))).counts).toHaveLength(1);
    expect((await converse(["I counted 4 bottles of Nebbiolo", "make it 2020"], wines("Nebbiolo"))).counts).toHaveLength(1);
    const { counts, last } = await converse(["What’s in stock here?", "make it 3"], wines("Nebbiolo"));
    expect(counts).toEqual([]);
    expect(last).toContain("Here’s what you can ask");
  });
});
