import { describe, expect, it } from "vitest";

import { fitMessages, messageCost, type OutboundItem } from "./fit-messages";
import { buildRedactedOutboundPayload, DEFAULT_ALLOWED_DATA_CLASSES } from "./index";
import { makeModelInput, TEST_IDS as IDS } from "./pilot-model.test-helper";

const say = (role: "user" | "assistant", text: string): OutboundItem => ({ kind: "text", message: { role, text } });
const call = (callId: string): OutboundItem => ({ kind: "call", message: { role: "assistant", text: '{"tool":"stock_on_hand","input":{}}', callId } });
const result = (callId: string, data: Record<string, unknown>): OutboundItem => {
  const payload = { truncated: false, data };
  return { kind: "result", payload, message: { role: "tool", text: JSON.stringify(payload), callId } };
};
const rows = (count: number, size = 40) => Array.from({ length: count }, (_, n) => ({ n, wine: "w".repeat(size) }));
const parsed = (text: string) => JSON.parse(text) as { truncated: boolean; data: Record<string, unknown[]> };

describe("fitMessages", () => {
  it("changes nothing that fits", () => {
    const items = [say("user", "Before"), say("assistant", "Reply"), say("user", "Now"), call("a"), result("a", { groups: rows(3) })];
    expect(fitMessages(items, 10_000)).toMatchObject({ messages: items.map((item) => item.message), truncatedHistory: false });
  });

  it("gives up the oldest history first and starts with the person", () => {
    const items = [say("user", "one"), say("assistant", "two"), say("user", "three"), say("assistant", "four"), say("user", "now")];
    const size = (from: number) => items.slice(from).reduce((sum, item) => sum + messageCost(item.message), 0);
    expect(fitMessages(items, size(2)).messages.map((message) => message.text)).toEqual(["three", "four", "now"]);
    // Room for the reply "two" but not its question: the reply goes too.
    expect(fitMessages(items, size(1)).messages.map((message) => message.text)).toEqual(["three", "four", "now"]);
    expect(fitMessages(items, size(4))).toMatchObject({ messages: [{ role: "user", text: "now" }], truncatedHistory: true });
  });

  it("cuts whole rows from the biggest result, keeping every call with its result", () => {
    const items = [say("user", "now"), call("a"), result("a", { groups: rows(2) }), call("b"), result("b", { groups: rows(40) })];
    const { messages, usedChars } = fitMessages(items, 2_000);
    expect(usedChars).toBeLessThanOrEqual(2_000);
    expect(messages.map((message) => message.callId)).toEqual([undefined, "a", "a", "b", "b"]);
    expect(parsed(messages[2].text)).toEqual({ truncated: false, data: { groups: rows(2) } });
    const cut = parsed(messages[4].text);
    expect(cut.truncated).toBe(true);
    expect(cut.data.groups).toEqual(rows(40).slice(0, cut.data.groups.length));
  });

  it("never cuts a list of totals or of settings nobody chose", () => {
    const items = [say("user", "now"), call("a"), result("a", { totals: rows(12), entries: rows(4) }), call("b"), result("b", { notChosen: rows(12), places: rows(4) })];
    const { messages } = fitMessages(items, 2_600);
    const kept = messages.filter((message) => message.role === "tool").map((message) => parsed(message.text).data);
    expect(kept[0].totals).toEqual(rows(12));
    expect(kept[0].entries.length).toBeLessThan(4);
    expect(kept[1].notChosen).toEqual(rows(12));
  });

  it("never cuts a result's citations, so whole settings aren't called cut", () => {
    const evidenceIds = ["venue_settings:one"];
    const items = [say("user", "now"), call("a"), result("a", { timezone: "x".repeat(900), notChosen: [], evidenceIds }), call("b"), result("b", { entries: rows(4) })];
    const kept = fitMessages(items, 2_000).messages.filter((message) => message.role === "tool").map((message) => JSON.parse(message.text) as { truncated: boolean; data: Record<string, unknown[]> });
    expect(kept[0]).toMatchObject({ truncated: false, data: { evidenceIds } });
    expect(kept[1].data.entries.length).toBeLessThan(4);
  });

  it("cuts an overview's rooms and says how many, keeping the venue's totals", () => {
    const stock = { complete: true, sealedPackages: 6 };
    const items = [say("user", "now"), call("a"), result("a", { places: { activeRooms: 42, roomsNotShown: 2, rooms: rows(40, 200) }, stock })];
    const { messages, cutCallIds } = fitMessages(items, 3_000);
    const kept = JSON.parse(messages[2].text) as { data: { places: { rooms: unknown[]; roomsNotShown: number } } };
    expect(kept).toMatchObject({ truncated: true, data: { stock, places: { activeRooms: 42 } } });
    expect(kept.data.places.rooms.length).toBeGreaterThan(0);
    expect(kept.data.places.rooms.length + kept.data.places.roomsNotShown).toBe(42);
    expect(cutCallIds).toEqual(["a"]);
  });

  it("leaves an empty list marked truncated when not one row fits, and drops whole pairs only after that", () => {
    const items = [say("user", "now"), call("a"), result("a", { groups: rows(1, 900) }), call("b"), result("b", { groups: rows(1, 900) })];
    const all = fitMessages(items, 1_000).messages;
    expect(all.map((message) => message.callId)).toEqual([undefined, "a", "a", "b", "b"]);
    expect(parsed(all[2].text)).toEqual({ truncated: true, data: { groups: [] } });
    const fewer = fitMessages(items, 600);
    expect(fewer.messages.map((message) => message.callId)).toEqual([undefined, "b", "b"]);
    expect(fewer.truncatedHistory).toBe(true);
  });

  it("keeps the newest rows of a list written oldest first", () => {
    const { messages } = fitMessages([say("user", "now"), call("a"), result("a", { events: rows(40) })], 1_500);
    expect(parsed(messages[2].text).data.events.at(-1)).toEqual(rows(40).at(-1));
  });

  it("never cuts the question: it says so when the question alone is over the limit", () => {
    const question = say("user", `${"\"quoted\" ".repeat(100)}Do not prepare anything.`);
    const cost = messageCost(question.message);
    expect(fitMessages([question], cost)).toMatchObject({ messages: [question.message], questionFits: true });
    expect(fitMessages([question], cost - 1)).toMatchObject({ messages: [], usedChars: 0, questionFits: false });
  });

  it("names the calls whose results lost rows or were dropped, and no others", () => {
    const items = [say("user", "now"), call("a"), result("a", { groups: rows(2) }), call("b"), result("b", { groups: rows(40) })];
    expect(fitMessages(items, 10_000).cutCallIds).toEqual([]);
    expect(fitMessages(items, 2_000).cutCallIds).toEqual(["b"]);
    expect(fitMessages(items, 600).cutCallIds.sort()).toEqual(["a", "b"]);
  });
});

describe("a projection that leaves rows out", () => {
  const sent = (tool: string, data: Record<string, unknown>) => {
    const payload = buildRedactedOutboundPayload(makeModelInput({ messages: [
      { role: "user", text: "Check" },
      { role: "assistant", callId: "c", text: JSON.stringify({ tool, input: {} }) },
      { role: "tool", callId: "c", text: JSON.stringify({ data, truncated: false }) },
    ] }), { allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 100_000 });
    return { payload, body: JSON.parse(payload.messages.at(-1)!.text) };
  };
  const uuid = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  it.each([
    ["stock_on_hand", { groups: Array.from({ length: 41 }, () => ({ wine: "Reserve" })) }],
    ["stock_on_hand", { groups: [{ wine: "Reserve", evidenceIds: Array.from({ length: 41 }, (_, n) => `bottle:${uuid(n)}`) }] }],
    ["catalog_search", { wines: Array.from({ length: 41 }, () => ({ wine: "Reserve" })) }],
    ["receiving_recent", { receipts: [{ lines: Array.from({ length: 41 }, () => ({ wine: "Reserve" })) }] }],
  ])("marks %s truncated, nested lists too", (tool, data) => {
    expect(sent(tool, data).body.truncated).toBe(true);
  });

  it("stays unmarked when only costs, which are never sent, are many", () => {
    const { body } = sent("receiving_recent", { receipts: [{ lines: [{ wine: "Reserve" }], costs: Array.from({ length: 41 }, () => ({ component: "tax" })) }] });
    expect(body.truncated).toBe(false);
    expect(JSON.stringify(body)).not.toContain("tax");
  });

  it("stays unmarked when every row is sent", () => {
    expect(sent("stock_on_hand", { groups: Array.from({ length: 40 }, () => ({ wine: "Reserve" })) }).body.truncated).toBe(false);
  });

  it("shows a bottle's newest events, and its tokens name only the events it shows", () => {
    const events = Array.from({ length: 50 }, (_, n) => ({ eventId: uuid(100 + n), kind: "pour", remainingMlAfter: 1000 - n }));
    const { payload, body } = sent("bottle_history", { found: true, bottleId: IDS.bottleId, events });
    expect(body.data.events).toHaveLength(40);
    expect(body.data.events.at(-1)).toMatchObject({ remainingMlAfter: 951 });
    expect(payload.refMap.idToToken.has(uuid(110))).toBe(true);
    // Read but not sent: the model can't have been shown this one.
    expect(payload.refMap.idToToken.has(uuid(100))).toBe(false);
    // Numbers go to every row read (after the screen’s record and the bottle), so a later, harder cut doesn’t move them.
    expect(body.data.events[0].eventId).toBe("ref_13");
  });
});
