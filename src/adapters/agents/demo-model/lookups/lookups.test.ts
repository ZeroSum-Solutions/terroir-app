import { describe, expect, it } from "vitest";

import type { TurnContext } from "@/domains/agents/conversation";
import type { ModelInput } from "@/domains/agents/model";
import {
  bottleRecord, catalogEntry, costRow, id, identity, lot, OBSERVED, receiptLine, reversed, type FakeData,
} from "@/domains/agents/tools/fixtures.test-helper";
import type { BottleRecord } from "@/domains/agents/tools/ports";
import { ALL_CAPABILITIES, guidedConversation } from "../demo-conversation.test-helper";
import { createGuidedDemoModel, GUIDED_DEMO_HELP_TEXT } from "../index";
import { MAX_LOOKUP_REPLY_CHARS } from "./run-lookup";

type Entity = NonNullable<TurnContext["screen"]["entity"]>;
const BOTTLE: Entity = { kind: "bottle", id: id(501) };
const NEBBIOLO = identity(1, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: 2019 });
const CHABLIS = identity(2, { producerName: "Beta", wineName: "Chablis", vintageYear: 2021 });
const wineLine = (receipt: number, wine: typeof NEBBIOLO, count: number, at: string) => receiptLine(receipt, 1, count, at, wine);
const event = (n: number, kind: BottleRecord["events"][number]["kind"], beforeMl: number, afterMl: number, reversesEventId: string | null = null) => ({
  eventId: id(1000 + n), kind, occurredAt: `2026-06-10T0${n}:00:00.000Z`, recordedAt: `2026-06-10T0${n}:00:00.000Z`, beforeMl, afterMl, statusAfter: "open" as const, locationId: id(401), reversesEventId });

const ask = (message: string, data: FakeData = {}, options: Parameters<ReturnType<typeof guidedConversation>["say"]>[1] = {}) => guidedConversation(data).say(message, options);

const CASES: { name: string; message: string; tool: string; entity?: Entity }[] = [
  { name: "deliveries", message: "What came in this week?", tool: "receiving_recent" },
  { name: "bottle history", message: "What happened to this bottle?", tool: "bottle_history", entity: BOTTLE },
  { name: "what is this", message: "What is this?", tool: "screen_describe_entity", entity: BOTTLE },
  { name: "can we receive", message: "Can we receive Nebbiolo?", tool: "catalog_search" },
];

describe.each(CASES)("$name", ({ message, tool, entity }) => {
  const input = (tools: string[], after: ModelInput["messages"] = []): ModelInput => ({
    context: { version: 1, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ALL_CAPABILITIES, grantRevision: "g" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/stock", ...(entity ? { entity } : {}) },
      conversation: { id: id(90), turn: 1 }, limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false }, policyRevision: "p" },
    tools: tools.map((name) => ({ name, description: name, inputJsonSchema: {} })),
    messages: [{ role: "user", text: message }, ...after],
  });
  const answered = (result: unknown) => createGuidedDemoModel().next(input([tool], [
    { role: "assistant", callId: "c", text: JSON.stringify({ tool, input: {} }) }, { role: "tool", callId: "c", text: JSON.stringify(result) }]));

  it("calls its tool once and never proposes", async () => {
    const chat = guidedConversation({ receipts: [wineLine(1, NEBBIOLO, 6, "2026-06-14T10:00:00.000Z")], bottles: [bottleRecord()], catalog: [catalogEntry(1, NEBBIOLO)] });
    const { result, reads } = await chat.say(message, { entity });
    expect(result.kind).toBe("answer");
    expect(reads).toEqual([tool]);
    expect([...chat.counts, ...chat.receives]).toEqual([]);
  });

  it("gives the permission sentence when the tool isn't offered", async () => {
    const step = await createGuidedDemoModel().next(input([]));
    expect(step.kind === "say" && step.text).toMatch(/^Looking up wines is not assigned to you here, so .+ can’t be shown\. Ask the restaurant’s owner if you need it\.$/);
  });

  it("says a refusal, a failure and an unreadable answer as what they are, and stops", async () => {
    const refused = await answered({ refused: "forbidden", note: "internal note" });
    expect(refused.kind === "say" && refused.text).toMatch(/^Your account can’t look up /);
    for (const code of ["cost_hidden", "scope_mismatch", "invalid_context"]) {
      const step = await answered({ refused: code });
      expect(step.kind === "say" && step.text, code).toMatch(/could not be completed for you here\. Ask the restaurant’s owner if you need it\.$/);
    }
    for (const result of [{ refused: "invalid_input" }, { error: "tool_failed" }, { truncated: false, data: { surprise: true } }]) {
      const step = await answered(result);
      expect(step.kind === "say" && step.text).toMatch(/couldn’t be read just now\. Ask again in a moment\.$/);
    }
  });

  it("says a failed read plainly over the real tools", async () => {
    const { text } = await ask(message, { fail: true }, { entity });
    expect(text).toContain("couldn’t be read just now");
    expect(text).not.toContain("synthetic");
  });
});

describe("recent deliveries", () => {
  const receipts = [wineLine(1, NEBBIOLO, 6, "2026-06-14T10:00:00.000Z"), wineLine(1, CHABLIS, 3, "2026-06-14T10:00:00.000Z"),
    reversed(wineLine(2, NEBBIOLO, 12, "2026-06-01T10:00:00.000Z"), 1, "2026-06-02T10:00:00.000Z")];

  it("names the window and leaves a delivery that was taken back out of the total", async () => {
    const week = await ask("What came in over the last 7 days?", { receipts });
    expect(week.text.split("\n")[0]).toBe("1 delivery in the last 7 days.");
    const month = await ask("recent deliveries", { receipts });
    expect(month.text).toContain("1 delivery in the last 30 days.");
    expect(month.text).toContain("Jun 1, 10:00 AM UTC (taken back, not counted)");
  });

  it.each(["Did we receive a bottle of Chablis?", "Did we receive a Chablis?", "Did a Chablis arrive?", "When did we receive a case of Chablis?", "Did we get a delivery of Chablis?", "Did we receive Chablis a week ago?"])("does not take an article for part of a name: %j", async (question) => {
    const { text } = await ask(question, { receipts: [wineLine(1, CHABLIS, 6, "2026-06-14T10:00:00.000Z"), wineLine(2, NEBBIOLO, 2, "2026-06-14T10:00:00.000Z")] });
    expect(text).toMatch(/^1 delivery of .* · Chablis · .* in the last \d+ days, with 6 received in all\./);
  });

  it.each(["Did Cuvée A arrive?", "Did we receive Cuvée A wine?", "When did the Cuvée A bottle arrive?"])("still keeps the letter that ends a name: %j", async (question) => {
    const cuvee = (n: number, wineName: string) => wineLine(n, identity(n, { producerName: "Alpha", wineName, vintageYear: 2020 }), n, "2026-06-14T10:00:00.000Z");
    const { text } = await ask(question, { receipts: [cuvee(3, "Cuvée A"), cuvee(4, "Cuvée B")] });
    expect(text).toMatch(/^1 delivery of Alpha · Cuvée A · /); expect(text).not.toContain("Cuvée B");
  });

  it("looks for a wine named in the question", async () => {
    const found = await ask("When did we last receive Chablis?", { receipts });
    expect(found.text).toMatch(/^1 delivery of .* · Chablis · .* in the last 30 days, with 3 received in all\./);
    expect(found.text).not.toContain("Nebbiolo");
    const none = await ask("any Rioja delivered last week?", { receipts });
    expect(none.text).toContain("No delivery on record last week (Jun 8 to Jun 14, UTC) matches “Rioja”. Here is what did arrive.");
    expect(none.text).toContain("1 delivery last week (Jun 8 to Jun 14, UTC).");
  });

  it.each(["Show me recent deliveries", "What came in lately?", "What have we received so far this month?", "how many deliveries have we had this month", "What did the supplier deliver last week?", "list every delivery this month please"])(
    "takes no wine from the words of %j", async (message) => {
      expect((await ask(message, { receipts })).text).toMatch(/^1 delivery (?:in the last 30 days|last week \(Jun 8 to Jun 14, UTC\)|this month \(Jun 1 to Jun 15, UTC\))\./);
    });

  it("says when there were none, and when some didn't fit", async () => {
    expect((await ask("What came in today?")).text).toContain("No deliveries were recorded today (Jun 15, UTC).");
    const cut = await ask("recent deliveries", { receipts }, { maxRows: 1 });
    expect(cut.text).toContain("This isn’t everything");
    expect(cut.text).not.toContain("received in all");
  });

  it("still totals deliveries when only their costs were cut", async () => {
    const { text } = await ask("recent deliveries", { receipts: receipts.slice(0, 1), costs: [1, 2, 3].map((n) => costRow(n, 1)) }, { maxRows: 2, canSeeCost: true });
    expect(text).toContain("with 6 received in all.");
    expect(text).not.toContain("This isn’t everything");
  });

  it("keeps a long list within the reply limit and says how many are left out", async () => {
    const many = Array.from({ length: 20 }, (_, n) => wineLine(n, NEBBIOLO, 1, `2026-06-${String(n % 14 + 1).padStart(2, "0")}T10:00:00.000Z`));
    const { text } = await ask("recent deliveries", { receipts: many });
    expect(text).toContain("5 older deliveries aren’t shown.");
    expect(Array.from(text).length).toBeLessThanOrEqual(MAX_LOOKUP_REPLY_CHARS);
  });

  it("keeps the wine in the header when every delivery of it was taken back", async () => {
    const { text } = await ask("When did we last receive Nebbiolo?", { receipts: receipts.slice(1) });
    expect(text.split("\n")[0]).toBe("Every delivery of “Nebbiolo” in the last 30 days was taken back:");
  });

  it.each(["is there a delivery coming tomorrow?", "how do I receive a delivery?"])("does not answer %j from past deliveries", async (message) => {
    expect((await ask(message, { receipts })).reads).toEqual([]);
  });
});

describe("a bottle's history", () => {
  const events = [event(1, "open", 750, 750), event(2, "pour", 750, 600), event(3, "pour", 600, 450), event(4, "undo", 450, 600, id(1003))];

  it("asks for a bottle to be opened first, without a read", async () => {
    for (const entity of [undefined, { kind: "wine", id: NEBBIOLO.wineId } as Entity]) {
      const { text, reads } = await ask("What happened to this bottle?", {}, { entity });
      expect(text).toContain("Open one bottle first");
      expect(reads).toEqual([]);
    }
  });

  it("lists what happened, newest first, and marks what was undone", async () => {
    const { text } = await ask("What happened to this bottle?", { bottles: [bottleRecord({ identity: NEBBIOLO, remainingMl: 600, events })] }, { entity: BOTTLE });
    expect(text).toContain("Open, 600 ml of 750 ml left, at Rack 1.");
    const lines = text.split("\n").filter((line) => line.startsWith("- "));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("An earlier entry was undone, 600 ml left");
    expect(lines[1]).toContain("Poured 150 ml, 450 ml left (undone later)");
    expect(lines[3]).toBe("- Jun 10, 1:00 AM UTC: Opened");
  });

  it("says when nothing is recorded, when the bottle isn't on record, and when entries were cut", async () => {
    expect((await ask("What happened to this bottle?", { bottles: [bottleRecord()] }, { entity: BOTTLE })).text).toContain("Nothing has been recorded for it yet.");
    expect((await ask("What happened to this bottle?", {}, { entity: BOTTLE })).text).toContain("That bottle isn’t on record here.");
    const cut = await ask("What happened to this bottle?", { bottles: [bottleRecord({ events })] }, { entity: BOTTLE, maxRows: 2 });
    expect(cut.text).toContain("This isn’t everything: earlier entries didn’t fit.");
    expect(cut.text).not.toContain("poured in all");
  });

  it.each(["What happened to this bottle today?", "Show me the history of this bottle", "What happened to it yesterday?", "When was this bottle last poured?"])("reads the open bottle for %j", async (message) => {
    expect((await ask(message, { bottles: [bottleRecord({ events })] }, { entity: BOTTLE })).reads).toEqual(["bottle_history"]);
  });

  it.each(["What happened to the bottle today?", "What happened to this bottle this week?", "When was that one opened?"])("reads the open bottle for %j too", async (message) => {
    expect((await ask(message, { bottles: [bottleRecord({ events })] }, { entity: BOTTLE })).reads).toEqual(["bottle_history"]);
  });

  it.each(["What happened to the Chablis?", "What happened to Chablis this week?", "What happened to this bottle of Chablis?", "history of Chablis this month"])("does not answer %j from the bottle on the page", async (message) => {
    const { text, reads } = await ask(message, { bottles: [bottleRecord()] }, { entity: BOTTLE });
    expect(text).toContain("I can only look up the bottle you have open.");
    expect(reads).toEqual([]);
  });
});

describe("what is this", () => {
  it("asks for something to be opened first, without a read", async () => {
    const { text, reads } = await ask("What is this?");
    expect(text).toContain("Open a bottle, wine or delivery first");
    expect(reads).toEqual([]);
  });

  it("describes a bottle and a delivery in plain words", async () => {
    const shown = await ask("What is this?", { bottles: [bottleRecord({ identity: NEBBIOLO })] }, { entity: BOTTLE });
    expect(shown.text).toContain("- 450 ml left");
    for (const label of ["remaining ml", "capacity ml", "wine id", NEBBIOLO.wineId]) expect(shown.text).not.toContain(label);
    const delivery = await ask("What is this?", { receipts: [wineLine(1, NEBBIOLO, 6, "2026-06-14T10:00:00.000Z")] }, { entity: { kind: "delivery", id: id(601) } });
    expect(delivery.text).toContain("- Received Jun 14, 10:00 AM UTC");
    expect(delivery.text).toContain("- 6 received in all");
  });

  it.each([50, 1])("never shows a raw label, tool name or id for a wine or a package (%i rows)", async (maxRows) => {
    const data = { unseenCount: 2, stock: { lots: [lot(1, 1, 4, NEBBIOLO), lot(2, 2, 3, NEBBIOLO)], bottles: [] }, catalog: [catalogEntry(1, NEBBIOLO)] };
    for (const entity of [{ kind: "wine", id: NEBBIOLO.wineId }, { kind: "package", id: NEBBIOLO.packageId }] as Entity[]) {
      const { text } = await ask("What is this?", data, { entity, maxRows });
      expect(text).toContain("Nebbiolo");
      expect(text).not.toMatch(/stock_on_hand|active places|approved|package kind|volume ml|tracked bottles at|[0-9a-f]{8}-/i);
      if (entity.kind === "wine") expect(text).toContain(maxRows === 1 ? "Too many records to add up here." : "- 7 sealed");
    }
  });

  it("says both that records were cut and that some bottles aren't covered, and only what is true", async () => {
    const data = { unseenCount: 2, stock: { lots: [lot(1, 1, 4, NEBBIOLO), lot(2, 2, 3, NEBBIOLO)], bottles: [] }, catalog: [catalogEntry(1, NEBBIOLO)] };
    const entity: Entity = { kind: "wine", id: NEBBIOLO.wineId };
    const whole = await ask("What is this?", data, { entity });
    expect(whole.text).toContain("2 more bottles are at places that aren’t covered here.");
    expect(whole.text).not.toContain("This isn’t everything");
    const cut = await ask("What is this?", data, { entity, maxRows: 1 });
    expect(cut.text).toContain("2 more bottles are at places that aren’t covered here.");
    expect(cut.text).toContain("This isn’t everything");
  });

  it("says when a delivery was only partly read", async () => {
    const receipts = [wineLine(1, NEBBIOLO, 6, "2026-06-14T10:00:00.000Z"), wineLine(1, CHABLIS, 3, "2026-06-14T10:00:00.000Z")];
    const { text } = await ask("What is this?", { receipts }, { entity: { kind: "delivery", id: id(601) }, maxRows: 1 });
    expect(text).toContain("This isn’t everything");
    expect(text).not.toContain("received in all");
  });

  it("says when it isn't on record, and when the page is a count", async () => {
    expect((await ask("What is this?", {}, { entity: BOTTLE })).text).toContain("isn’t on record here");
    expect((await ask("What is this?", {}, { entity: { kind: "count", id: id(5) } })).text).toContain("A count can’t be described here.");
  });
});

describe("can we receive it", () => {
  const catalog = [catalogEntry(1, NEBBIOLO), catalogEntry(2, CHABLIS), catalogEntry(3, identity(3, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: 2020 }))];

  it("says yes only to what the list holds", async () => {
    expect((await ask("Can we receive 6 bottles of Chablis?", { catalog })).text).toMatch(/^Yes\. .*Chablis.* is on your wine list/);
    expect((await ask("Can we receive Nebbiolo?", { catalog })).text).toMatch(/^Yes\. These on your wine list match “Nebbiolo”:/);
    const near = await ask("Can we receive Chablis 2015?", { catalog });
    expect(near.text).toContain("Nothing on your wine list matches “Chablis 2015” exactly. “2015” couldn’t be used. The closest:");
    expect(near.text).not.toContain("Yes");
    expect((await ask("Can we receive Rioja?", { catalog })).text).toContain("Not yet. Nothing on your wine list matches “Rioja”.");
    expect((await ask("Can we receive Rioja?")).text).toContain("Your wine list is empty");
  });

  it("says how many more a cut read left out", async () => {
    const { text } = await ask("Can we receive Nebbiolo?", { catalog }, { maxRows: 1 });
    expect(text).toContain("1 more on your list wasn’t read for this answer.");
  });

  it("says when receiving isn't this person's to do", async () => {
    const { text } = await ask("Can we receive Chablis?", { catalog }, { capabilities: ["can_view_catalog"] });
    expect(text).toContain("Receiving is not assigned to you here");
  });

  it("never takes a year or a size for an amount", async () => {
    const year = await ask("Can we receive 2018 Chablis?", { catalog });
    expect(year.text).toContain("Nothing on your wine list matches “2018 Chablis” exactly.");
    expect((await ask("Can we receive 2021 Chablis?", { catalog })).text).toMatch(/^Yes\. .*Chablis/);
    expect((await ask("Can we receive 750 ml of Chablis?", { catalog })).text).toMatch(/^Yes\. .*Chablis/);
    expect((await ask("Can we receive 1500 ml of Chablis?", { catalog })).text).toContain("matches “1500 ml of Chablis” exactly.");
    expect((await ask("Can we receive 19 Crimes?", { catalog: [catalogEntry(1, identity(1, { producerName: "Alpha", wineName: "19 Crimes" }))] })).text).toMatch(/^Yes\. .*19 Crimes/);
  });

  it("says which container was asked for", async () => {
    expect((await ask("Can we receive cans of Nebbiolo?", { catalog })).text).toContain("Nothing on your wine list matches “cans of Nebbiolo” exactly.");
  });

  it("never says a full no from part of the list", async () => {
    const many = [...Array.from({ length: 100 }, (_, n) => catalogEntry(n + 1, identity(n + 1, { producerName: "Alpha", wineName: "Nebbiolo", vintageYear: null, vintageKind: "unknown" }))),
      catalogEntry(101, identity(101, { producerName: "Beta", wineName: "Nebbiolo", vintageYear: 2019 }))];
    const { text } = await ask("Can we receive Nebbiolo 2019?", { catalog: many }, { maxRows: 100 });
    expect(text).toContain("Nothing in the part of your list this could read matches “Nebbiolo 2019” exactly.");
    expect(text).not.toContain("Nothing on your wine list");
  });

  it("asks for a name when there is none", async () => {
    const { text, reads } = await ask("Can we receive this?", { catalog });
    expect(text).toContain("Say the wine’s name");
    expect(reads).toEqual([]);
  });
});

describe("a wine named like something else", () => {
  it("counts it, and answers what is left from stock", async () => {
    const named = (wineName: string) => ({ stock: { lots: [lot(1, 1, 4, identity(1, { producerName: "Alpha", wineName }))], bottles: [] } });
    const chat = guidedConversation(named("History"));
    expect((await chat.say("I counted 4 bottles of History", { entity: BOTTLE })).result.kind).toBe("proposal");
    for (const [message, wineName] of [["How many bottles of Special Delivery are left?", "Special Delivery"], ["How many bottles of Chablis are left from the delivery?", "Chablis"]]) {
      const { reads, text } = await ask(message, named(wineName));
      expect(reads, message).toEqual(["stock_on_hand"]);
      expect(text, message).toContain("4 sealed");
    }
  });
});

describe("help", () => {
  it("offers 'Why are we short?' only to someone who has the tool for it", async () => {
    const help = async (tools: string[]) => {
      const step = await createGuidedDemoModel().next({ context: { screen: {} } as ModelInput["context"], messages: [{ role: "user", text: "help" }],
        tools: tools.map((name) => ({ name, description: name, inputJsonSchema: {} })) });
      return step.kind === "say" ? step.text : "";
    };
    expect(await help(["stock_on_hand"])).not.toContain("Why are we short?");
    expect(await help(["stock_on_hand", "explain_variance"])).toContain("- Why are we short?");
  });

  it("lists questions about the page only when the page sent something to ask about", async () => {
    expect((await ask("help")).text).toContain(GUIDED_DEMO_HELP_TEXT);
    expect(GUIDED_DEMO_HELP_TEXT).not.toContain("this bottle");
    expect((await ask("help", {}, { entity: BOTTLE })).text).toContain("- What happened to this bottle?");
    expect((await ask("help", {}, { entity: { kind: "wine", id: NEBBIOLO.wineId } })).text).not.toContain("this bottle");
  });

  it("answers every question it lists with a read, or says what is missing", async () => {
    const data = { catalog: [catalogEntry(1, NEBBIOLO)], observedAt: OBSERVED };
    for (const question of GUIDED_DEMO_HELP_TEXT.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2))) {
      expect((await ask(question, data)).text, question).not.toContain("Here’s what you can ask");
    }
  });
});
