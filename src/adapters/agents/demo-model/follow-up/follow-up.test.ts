import { describe, expect, it } from "vitest";

import { catalogEntry, id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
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
  it.each([
    [["- Alpha · Nebbiolo · 2020 · 750 ml, Bin A (sealed, delivery 000303)"], [sealed(3, 2, 4)]],
  ])("reads %j as an answer", async (answers, expected) => {
    const { items } = await converse([COUNT, ...answers]);
    expect(items).toEqual([expected]);
  });
});

describe("a message that is not an answer", () => {
  it("handles an unrelated question fresh, and the old count is gone after it", async () => {
    const { turns, items } = await converse([COUNT, "What’s in stock?", "1"]);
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
    const { turns, items } = await converse([COUNT, words, "1"]);
    expect(turns[1].text).toContain("OK, no count was prepared.");
    expect(turns[2].text).toContain(GUIDED_DEMO_HELP_TEXT);
    expect(items).toEqual([]);
    expect((await converse([RECEIVE, words])).last.text).toContain("OK, no delivery was prepared.");
  });
});

describe("a short answer to a delivery question", () => {
  it("takes the number of bottles after cases", async () => {
    const { turns, chat } = await converse(["Receive 2 cases of Chablis", "12"]);
    expect(turns[0].text).toContain("so say how many bottles arrived");
    expect(sentValues(chat, "packageCount")).toEqual(["12"]);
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

  it.each([[COUNT, "stock_on_hand"], [RECEIVE, "catalog_search"], ["recent deliveries", "receiving_recent"]])("reads again for %j whatever history holds", async (message, tool) => {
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
