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
    for (const [message, kind] of [["Which bottles are open?", "stock"], ["What happened to this bottle?", "history"], ["Change the music", "help"], ["What did we order?", "help"]] as const) {
      expect(parseRequest(message).kind).not.toBe("redirect");
      expect(parseRequest(message).kind).toBe(kind);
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

  it("finds a wine called Box Room by its name, but does not take \"What is in…\" for a stock question about it", async () => {
    expect((await guidedConversation(wines("Box Room")).say("Is Box Room in stock?")).text).toContain("Box Room");
    // It asks what the wine contains, or about a place the records don't have. A count answers neither.
    const { text } = await guidedConversation(wines("Box Room")).say("What is in the Box Room?");
    expect(text).toContain("Nothing on record here matches");
    expect(text).not.toMatch(/\d+ (?:sealed|open|bottle)/);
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

describe("words that look like a screen job but are not", () => {
  it.each([
    "Add 6 bottles of Nebbiolo to the bar", "Add 2 bottles of Barolo to the cellar", "Change Nebbiolo in Rack 1 to 3",
    "Delete 2 bottles from the bar", "Add Box Room to the wine list", "Order of Malta", "Is Open Road in stock?",
  ])("does not send %j to the wrong screen", (message) => {
    expect(parseRequest(message).kind).not.toBe("redirect");
  });

  it("reads “counter” as a word, not as a count", () => {
    expect(parseRequest("Move 2 bottles to the counter")).toEqual({ kind: "redirect", job: "move" });
  });

  it("still sends the place jobs to Venue settings", () => {
    for (const message of ["Rename the bar", "Add a new room", "Delete the old cellar", "Create a rack"]) expect(parseRequest(message)).toEqual({ kind: "redirect", job: "venue" });
  });

  it("sends Open and a wine to the Service screen, but not a question about a wine", () => {
    expect(parseRequest("Open Nebbiolo")).toEqual({ kind: "redirect", job: "service" });
    expect(parseRequest("Please open Nebbiolo")).toEqual({ kind: "redirect", job: "service" });
    expect(parseRequest("Open Bottles")).not.toEqual({ kind: "redirect", job: "service" });
    expect(parseRequest("Open Road in stock?")).toMatchObject({ kind: "stock" });
  });

  it("does not answer a place that does not exist with another wine's stock", async () => {
    const { text } = await guidedConversation(wines("Barolo")).say("What is in the bar?");
    expect(text).not.toContain("Barolo");
  });
});

describe("a new amount said another way, or the wrong way", () => {
  const sets = async (messages: string[]) => (await converse(messages, wines("Nebbiolo"))).counts.map((items) => (items[0] as { countedPackages: number }).countedPackages);

  it("does not turn a delivery into a second count, or the other way round", async () => {
    const { counts, receives } = await converse(["I counted 4 bottles of Nebbiolo", "actually I received 3 bottles"], wines("Nebbiolo"));
    expect(counts).toHaveLength(1);
    expect(receives).toEqual([]);
    const catalog = [catalogEntry(1, identity(1, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: 2020 }))];
    const second = await converse(["Receive 6 bottles of Nebbiolo", "actually I counted 3 bottles"], { catalog });
    expect(second.receives).toHaveLength(1);
  });

  it("takes a code or a size for no amount", async () => {
    for (const code of ["no, 000302", "no, 750", "no, 1500"]) expect(await sets(["I counted 4 bottles of Nebbiolo", code])).toEqual([4]);
  });

  it("follows one change with another", async () => {
    expect(await sets(["I counted 4 bottles of Nebbiolo", "make it 3", "actually 2"])).toEqual([4, 3, 2]);
  });

  it("understands the other ways to say it", async () => {
    for (const second of ["change it to 3", "it should be 3", "make it three"]) expect(await sets(["I counted 4 bottles of Nebbiolo", second])).toEqual([4, 3]);
  });
});
