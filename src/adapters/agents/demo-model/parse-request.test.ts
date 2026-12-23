import { describe, expect, it } from "vitest";

import { catalogEntry, id, identity, lot, receiptLine } from "@/domains/agents/tools/fixtures.test-helper";
import { ALL_CAPABILITIES, guidedConversation } from "./demo-conversation.test-helper";
import { parseRequest } from "./parse-request";

/** The first message of a conversation decides which records are read, so each wording is held to its kind. */
const KINDS: [message: string, kind: string][] = [
    ["What’s in stock here?", "stock"],
  ["How many bottles of Nebbiolo are left?", "stock"],
  ["Which bottles are open?", "stock"],
  ["How many bottles of Special Delivery do we have?", "stock"],
  ["How many bottles of Special Delivery do we have in stock?", "stock"],
  ["How many bottles of History do we have?", "stock"],
  ["Show stock of History", "stock"],
  ["Is Special Delivery in stock?", "stock"],
  ["I just counted 4 bottles of History", "count"],
  ["I only counted 4 bottles of History", "count"],
  ["I've just counted 4 bottles of History", "count"],
  ["Counted 4 bottles of Short Hill", "count"],
  ["I counted 4 bottles of Nebbiolo in Rack 1", "count"],
  ["I counted 4 bottles short", "variance"],
  ["Why are we short?", "variance"],
  ["What came in this week?", "deliveries"],
  ["How many deliveries do we have this week?", "deliveries"],
  ["How many bottles of Chablis did we receive this week?", "deliveries"],
  ["How many bottles of Chablis have we received?", "deliveries"],
  ["When did we last receive Chablis?", "deliveries"],
  ["What happened to this bottle?", "history"],
  ["Show me the history of this bottle", "history"],
  ["What is this?", "describe"],
  ["Can we receive Nebbiolo?", "catalog"],
  ["Is Chablis on our wine list?", "catalog"],
  ["Receive 6 bottles of Nebbiolo", "receive"],
  ["We just received 6 bottles of Nebbiolo", "receive"],
  ["I received 12 bottles", "receive_unnamed"],
  ["Change the music", "help"],
];

describe("what a first message asks for", () => {
  it.each(KINDS)("reads %j as %s", (message, kind) => {
    const request = parseRequest(message);
    expect(request.kind === "asked" ? request.asked.statement.kind : request.kind).toBe(kind);
  });
});

describe("a wine named like something else", () => {
  it.each([["How many bottles of Special Delivery do we have?", "Special Delivery"], ["How many bottles of History do we have?", "History"], ["Show stock of History", "History"]])(
    "answers %j from stock", async (message, wineName) => {
      const { reads, text } = await guidedConversation({ stock: { lots: [lot(1, 1, 4, identity(1, { producerName: "Alpha", wineName }))], bottles: [] } }).say(message);
      expect(reads).toEqual(["stock_on_hand"]);
      expect(text).toContain("4 sealed");
    });

  it("does not take a year or a word of the name for a delivery reference", async () => {
    const catalog = [catalogEntry(1, identity(1, { producerName: "Alpha", wineName: "Special Delivery", vintageYear: 2019 }))];
    const { text } = await guidedConversation({ catalog }).say("Can we receive Special Delivery 2020?");
    expect(text).toContain("Nothing on your wine list matches “Special Delivery 2020” exactly.");
    expect(text).not.toContain("Yes");
    const chat = guidedConversation({ catalog });
    await chat.say("Receive 6 bottles of Special Delivery 2020");
    expect(chat.receives).toEqual([]);
  });
});

describe("a size or a container in 'can we receive'", () => {
  const chablis = (packageKind: "bottle" | "can", volumeMl: number) => [{ ...catalogEntry(1, identity(1, { producerName: "Beta", wineName: "Chablis", vintageYear: 2021, volumeMl })), packageKind }];

  it("reads a magnum as a size", async () => {
    expect((await guidedConversation({ catalog: chablis("bottle", 750) }).say("Can we receive a magnum of Chablis?")).text).toContain("matches “magnum of Chablis” exactly.");
    expect((await guidedConversation({ catalog: chablis("bottle", 1500) }).say("Can we receive a magnum of Chablis?")).text).toMatch(/^Yes\. .*Chablis/);
  });

  it("looks for cans when only cans are named, and gives advice in the wine's own container", async () => {
    const { reads, text } = await guidedConversation({ catalog: chablis("can", 250) }).say("Can we receive cans?");
    expect(reads).toEqual(["catalog_search"]);
    expect(text).not.toContain("Say the wine’s name");
    expect((await guidedConversation({ catalog: chablis("can", 250) }).say("Can we receive Chablis?")).text).toContain("“Receive 6 cans of”");
  });
});

describe("names in other scripts", () => {
  const KOSHU = identity(1, { producerName: "Alpha", wineName: "甲州", vintageYear: 2021 });
  const CHABLIS = identity(2, { producerName: "Beta", wineName: "Chablis", vintageYear: 2021 });
  const line = (receipt: number, wine: typeof KOSHU, count: number) => receiptLine(receipt, 1, count, "2026-06-14T10:00:00.000Z", wine);

  it("finds the deliveries of one", async () => {
    const { text } = await guidedConversation({ receipts: [line(1, KOSHU, 6), line(2, CHABLIS, 3)] }).say("Did we receive 甲州?");
    expect(text).toContain("1 delivery of Alpha · 甲州 · 2021 · 750 ml in the last 30 days, with 6 received in all.");
    expect(text).not.toContain("Chablis");
    const none = await guidedConversation({ receipts: [line(2, CHABLIS, 3)] }).say("Did we receive 甲州?");
    expect(none.text).toContain("matches “甲州”. Here is what did arrive.");
  });

  it("does not answer about one from the bottle on the page", async () => {
    const { text, reads } = await guidedConversation({}).say("What happened to 甲州 this week?", { entity: { kind: "bottle", id: id(501) } });
    expect(text).toContain("I can only look up the bottle you have open.");
    expect(reads).toEqual([]);
  });
});

describe("help lists only what works", () => {
  it("leaves out counting and receiving for someone who can't do them", async () => {
    const help = async (capabilities: string[]) => (await guidedConversation({}).say("help", { capabilities })).text;
    expect(await help(ALL_CAPABILITIES)).toMatch(/I counted 4 bottles.*Receive 6 bottles/);
    expect(await help(ALL_CAPABILITIES.filter((held) => held !== "can_receive"))).not.toContain("Receive 6 bottles");
    const viewer = await help(["can_view_catalog"]);
    expect(viewer).not.toContain("I counted 4 bottles");
    expect(viewer).not.toContain("Receive 6 bottles");
  });

  it("lists no question whose tool isn't offered", async () => {
    const { text } = await guidedConversation({}).say("help", { capabilities: [], tools: { list: () => [], run: async () => ({}) } as never });
    expect(text).toContain("are not assigned to you here");
    expect(text).not.toContain("What came in this week?");
    expect(text).not.toContain("Can we receive Nebbiolo?");
  });
});
