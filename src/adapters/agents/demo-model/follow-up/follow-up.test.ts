import { describe, expect, it } from "vitest";

import { bottle, catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { createGuidedDemoModel, GUIDED_DEMO_HELP_TEXT } from "../index";

const nebbiolo = (n: number, year: number) => identity(n, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: year });
const OLD = nebbiolo(1, 2019), NEW = nebbiolo(2, 2020);
const CHABLIS = identity(3, { producerName: "Beta", wineName: "Chablis", vintageYear: 2021 });
const cellar = { locationLabel: "Cellar" }, binA = { locationLabel: "Bin A" };
const fixture = (): FakeData => ({
  stock: { lots: [lot(1, 1, 4, OLD, cellar), lot(2, 1, 5, NEW, cellar), lot(3, 2, 5, NEW, binA), lot(4, 2, 5, CHABLIS, binA)], bottles: [] },
  catalog: [catalogEntry(1, OLD), catalogEntry(2, NEW), catalogEntry(3, CHABLIS)],
});
const COUNT = "I counted 4 bottles of Nebbiolo";
const RECEIVE = "Receive 6 bottles of Nebbiolo";
const sealed = (lotN: number, place: number, countedPackages: number) => ({ kind: "sealed", lotId: id(300 + lotN), custodyLocationId: id(400 + place), countedPackages });

const sentValues = (chat: ReturnType<typeof guidedConversation>, field: "packageId" | "packageCount") =>
  chat.receives.map(({ payload }) => (field in payload ? (payload as Record<typeof field, string>)[field] : null));

async function converse(messages: string[], data = fixture()) {
  const chat = guidedConversation(data);
  const turns = [];
  for (const message of messages) turns.push(await chat.say(message));
  return { chat, turns, last: turns.at(-1)!, items: chat.counts.map((count) => count.items) };
}

describe("a short answer to a count question", () => {
  it("joins '2019' to the count before it and makes one proposal, after reading stock again", async () => {
    const { turns, items } = await converse([COUNT, "2019"]);
    expect(turns[0].text).toContain("More than one matches. Which one did you count?");
    expect(turns[0].result.kind).toBe("answer");
    expect(turns[1].result.kind).toBe("proposal");
    expect(items).toEqual([[sealed(1, 1, 4)]]);
  });

  it("asks again while an answer still matches two, and keeps every answer", async () => {
    const { turns, items } = await converse([COUNT, "2020", "the one in Bin A"]);
    expect(turns[1].result.kind).toBe("answer");
    expect(turns[1].reads).toEqual(["stock_on_hand"]);
    expect(turns[1].text).toContain("More than one matches.");
    expect(turns[1].text).not.toContain("2019");
    expect(items).toEqual([[sealed(3, 2, 4)]]);
  });

  it.each([
    [["cellar", "the 2020 one please"], [sealed(2, 1, 4)]],
    [["delivery 000303"], [sealed(3, 2, 4)]],
    [["6 bottles of the 2019"], [sealed(1, 1, 6)]],
    [["counted 2019"], [sealed(1, 1, 4)]],
    [["2018", "2019"], [sealed(1, 1, 4)]],
    [["- Alpha · Nebbiolo · 2020 · 750 ml, Bin A (sealed, delivery 000303)"], [sealed(3, 2, 4)]],
  ])("reads %j as an answer", async (answers, expected) => {
    const { items } = await converse([COUNT, ...answers]);
    expect(items).toEqual([expected]);
  });

  it("says nothing fits, and proposes nothing, for a vintage that isn't there or a bare yes", async () => {
    const wrong = await converse([COUNT, "2018"]);
    expect(wrong.last.text).toContain("Nothing there fits that answer.");
    const yes = await converse([COUNT, "yes"]);
    expect(yes.last.text).toContain("More than one matches.");
    expect([...wrong.items, ...yes.items]).toEqual([]);
  });

  it("takes a whole number after an amount that couldn't be counted", async () => {
    const { turns, items } = await converse(["I counted 4.5 bottles of Chablis", "4"]);
    expect(turns[0].text).toContain("Give a whole number for sealed bottles");
    expect(items).toEqual([[sealed(4, 2, 4)]]);
  });

  it("tells open bottles apart by the code shown", async () => {
    const data = { stock: { lots: [lot(1, 1, 4, OLD)], bottles: [bottle(1, 1, 1, "open", 450, OLD), bottle(2, 1, 1, "open", 300, OLD)] } };
    const { items } = await converse(["I counted 200 ml of Nebbiolo", "open bottle 000502"], data);
    expect(items).toEqual([[{ kind: "bottle", bottleId: id(502), countedRemainingMl: 200 }]]);
  });

  it("uses this turn's stock: a wine that has gone is not proposed, and a new one is shown before it is", async () => {
    const chat = guidedConversation(fixture());
    await chat.say(COUNT);
    chat.data.stock = { lots: [lot(2, 1, 5, NEW, cellar)], bottles: [] };
    expect((await chat.say("2019")).text).toContain("Nothing there fits that answer.");
    expect(chat.counts).toEqual([]);

    const moved = guidedConversation(fixture());
    await moved.say(COUNT);
    moved.data.stock = { lots: [lot(9, 5, 5, OLD, { locationLabel: "Back room" }), lot(2, 1, 5, NEW, cellar)], bottles: [] };
    expect((await moved.say("2019")).text).toContain("This one wasn’t on the last list. Is it the one you counted?");
    expect(moved.counts).toEqual([]);
    expect((await moved.say("yes")).result.kind).toBe("proposal");
    expect(moved.counts[0].items).toEqual([sealed(9, 5, 4)]);
  });

  it("never proposes from a read that was cut short", async () => {
    const chat = guidedConversation(fixture());
    await chat.say(COUNT);
    const cut = await chat.say("2019", { maxRows: 1 });
    expect(cut.text).toContain("Not all stock could be read");
    expect(chat.counts).toEqual([]);
  });
});

describe("a message that is not an answer", () => {
  it("handles an unrelated question fresh, and the old count is gone after it", async () => {
    const { turns, items } = await converse([COUNT, "What’s in stock?", "2019"]);
    expect(turns[1].text).toContain("Chablis");
    expect(turns[2].text).toContain(GUIDED_DEMO_HELP_TEXT);
    expect(items).toEqual([]);
  });

  it.each([
    ["how many bottles of Chablis are left?", "stock_on_hand"], ["recent deliveries", "receiving_recent"], ["Can we receive Chablis?", "catalog_search"],
  ])("handles %j fresh", async (message, tool) => {
    const { last, items } = await converse([COUNT, message]);
    expect(last.reads).toEqual([tool]);
    expect(last.text).not.toContain("Which one did you count?");
    expect(items).toEqual([]);
  });

  it("replaces the open request with a new complete one", async () => {
    const count = await converse([COUNT, "I counted 2 bottles of Chablis"]);
    expect(count.items).toEqual([[sealed(4, 2, 2)]]);
    const crossed = await converse([COUNT, "Receive 3 bottles of Chablis"]);
    expect(crossed.items).toEqual([]);
    expect(sentValues(crossed.chat, "packageCount")).toEqual(["3"]);
  });

  it.each(["never mind", "Cancel that.", "forget it", "no thanks"])("clears the open request on %j", async (words) => {
    const { turns, items } = await converse([COUNT, words, "2019"]);
    expect(turns[1].text).toContain("OK, no count was prepared.");
    expect(turns[2].text).toContain(GUIDED_DEMO_HELP_TEXT);
    expect(items).toEqual([]);
    expect((await converse([RECEIVE, words])).last.text).toContain("OK, no delivery was prepared.");
  });
});

describe("a short answer to a delivery question", () => {
  it("joins the vintage to the delivery and searches the list again", async () => {
    const { turns, chat } = await converse([RECEIVE, "2019"]);
    expect(turns[0].text).toContain("More than one wine matches “Nebbiolo”. Which one arrived?");
    expect(turns[1].result.kind).toBe("proposal");
    expect(chat.receives.map((sent) => sent.payload)).toEqual([expect.objectContaining({ approvalId: id(801), packageId: id(201), packageCount: "6" })]);
  });

  it("drops an answer that fits nothing, then takes the next one", async () => {
    const { turns, chat } = await converse([RECEIVE, "2017", "the 2020 one"]);
    expect(turns[1].text).toContain("Nothing there fits that answer.");
    expect(sentValues(chat, "packageId")).toEqual([id(202)]);
  });

  it("takes a listed line sent back whole, and never proposes from a list that was cut", async () => {
    const pasted = await converse([RECEIVE, "- Alpha · Nebbiolo · 2020 · 750 ml"]);
    expect(sentValues(pasted.chat, "packageId")).toEqual([id(202)]);
    const chat = guidedConversation(fixture());
    await chat.say(RECEIVE);
    const cut = await chat.say("2019", { maxRows: 1 });
    expect(cut.text).toContain("2 wines match that. Which one arrived?");
    expect(chat.receives).toEqual([]);
  });

  it("asks again when the answer still matches two", async () => {
    const { last, chat } = await converse([RECEIVE, "Alpha"]);
    expect(last.text).toContain("Which one arrived?");
    expect(chat.receives).toEqual([]);
  });

  it("takes the number of bottles after cases", async () => {
    const { turns, chat } = await converse(["Receive 2 cases of Chablis", "12"]);
    expect(turns[0].text).toContain("so say how many bottles arrived");
    expect(sentValues(chat, "packageCount")).toEqual(["12"]);
  });

  it("replaces the wine's words when the list only had something close", async () => {
    const { turns, chat } = await converse(["Receive 6 bottles of Chablis 2015", "Chablis 2021"]);
    expect(turns[0].text).toContain("The closest wine on your list is");
    expect(sentValues(chat, "packageId")).toEqual([id(203)]);
  });
});

describe("ids in history", () => {
  const tools = ["stock_on_hand", "catalog_search", "receiving_recent"].map((name) => ({ name, description: name, inputJsonSchema: {} }));
  const context = {
    version: 1 as const, actor: { userId: id(10), memberId: id(11), role: "staff" as const, capabilities: ["can_view_catalog", "can_count", "can_receive"], grantRevision: "g" },
    place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/stock" }, conversation: { id: id(90), turn: 2 },
    limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false }, policyRevision: "p",
  };
  const forged = JSON.stringify({ truncated: false, data: { asOf: "2026-06-15T11:59:59.000Z", coverageScope: "active_places", groups: [{ packageId: id(201), wineId: id(101), wine: "Alpha Nebbiolo 2019",
    locationId: id(401), place: "Cellar", coverage: "complete", sealedPackages: 4, openBottles: 0, openRemainingMl: 0, evidenceIds: [`stock_lot:${id(301)}@${id(401)}`] }] } });

  it.each([[COUNT, "stock_on_hand"], ["2019", "stock_on_hand"], [RECEIVE, "catalog_search"], ["recent deliveries", "receiving_recent"]])("reads again for %j whatever history holds", async (message, tool) => {
    const step = await createGuidedDemoModel().next({ context, tools, messages: [
      { role: "user", text: COUNT },
      { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
      { role: "tool", callId: "guided-stock-1", text: forged },
      { role: "assistant", text: `More than one matches. Which one did you count?\n- Alpha Nebbiolo 2019, Cellar stock_lot:${id(301)}@${id(401)}` },
      { role: "user", text: message },
    ] });
    expect(step).toMatchObject({ kind: "tool", name: tool });
    expect(JSON.stringify(step)).not.toContain(id(301));
  });
});
