import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import { bottleRecord, id, identity, receiptLine, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { ALL_CAPABILITIES, guidedConversation } from "../demo-conversation.test-helper";
import { createGuidedDemoModel } from "../index";
import { calendarRange, DAYS_TO_READ, holdsWholeDay, venueDate } from "./calendar";
import { periodIn } from "./deliveries";

const wine = (n: number, wineName: string, more = {}) => identity(n, { producerName: "Alpha", wineName, vintageYear: 2021, ...more });
const ROSE = wine(1, "Rosé"), PROSECCO = wine(2, "Prosecco"), MAGNUM = wine(3, "Rosé", { volumeMl: 1500 });
const line = (receipt: number, count: number, at: string, one = ROSE) => receiptLine(receipt, 1, count, at, one);
const ask = async (message: string, data: FakeData, options = {}) => (await guidedConversation(data).say(message, options)).text;

describe("the days a question names", () => {
  const asOf = "2026-12-22T18:00:00.000Z", LA = "America/Los_Angeles";
  it.each([
    [{ name: "today" }, LA, "today (Dec 22)"],
    [{ name: "yesterday" }, LA, "yesterday (Dec 21)"],
    [{ name: "yesterday", since: true }, LA, "since yesterday (Dec 21 to Dec 22)"],
    [{ name: "this week" }, "UTC", "this week (Dec 21 to Dec 22, UTC)"],
    [{ name: "last week" }, LA, "last week (Dec 14 to Dec 20)"],
    [{ name: "last month" }, "UTC", "last month (Nov 1 to Nov 30, UTC)"],
    [{ name: "this year" }, "UTC", "this year (Jan 1 to Dec 22, UTC)"],
  ] as const)("reads %j in %s", (period, zone, words) => {
    expect(calendarRange(period, asOf, zone).words).toBe(words);
  });

  it("uses the venue's date, not the one in UTC, and names the year when it is another", () => {
    expect(venueDate("2026-12-22T02:00:00.000Z", LA)).toBe("2026-12-21");
    expect(calendarRange({ name: "last month" }, "2027-01-01T03:00:00.000Z", LA)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(calendarRange({ name: "last month" }, "2027-01-05T12:00:00.000Z", "UTC").words).toBe("last month (Dec 1, 2026 to Dec 31, 2026, UTC)");
  });

  const receipts = [line(1, 2, "2026-06-15T09:00:00.000Z"), line(2, 6, "2026-06-14T20:00:00.000Z"), line(3, 4, "2026-06-13T20:00:00.000Z")];
  it.each([
    ["What arrived today?", "1 delivery today (Jun 15, UTC), with 2 received in all."],
    ["What arrived yesterday?", "1 delivery yesterday (Jun 14, UTC), with 6 received in all."],
    ["What has arrived since yesterday?", "2 deliveries since yesterday (Jun 14 to Jun 15, UTC), with 8 received in all."],
    ["What came in yesterday and today?", "2 deliveries since yesterday (Jun 14 to Jun 15, UTC), with 8 received in all."],
    ["What came in last week?", "2 deliveries last week (Jun 8 to Jun 14, UTC), with 10 received in all."],
    ["What came in over the past week?", "3 deliveries in the last 7 days, with 12 received in all."],
  ])("answers %s from those days only", async (message, header) => {
    expect((await ask(message, { receipts })).split("\n")[0]).toBe(header);
  });

  it("says when the last one came if the day had none", async () => {
    expect(await ask("What arrived today?", { receipts: receipts.slice(1) })).toBe(
      "No deliveries were recorded today (Jun 15, UTC).\n\nThe last one before that came in Jun 14, 8:00 PM UTC.");
  });

  it("knows a cut read that goes back past the day still holds all of it", async () => {
    expect(await ask("What arrived today?", { receipts }, { maxRows: 2 })).not.toContain("This isn’t everything");
    expect(await ask("What came in last week?", { receipts }, { maxRows: 2 })).toContain("This isn’t everything");
  });
});

describe("a time before a named day or week", () => {
  const receipts = [line(1, 2, "2026-06-15T09:00:00.000Z"), line(2, 6, "2026-06-14T20:00:00.000Z")];
  it.each(["What arrived before today?", "What arrived before yesterday?", "What came in the week before last?", "What came in before this week?", "What came in the month before last?"])("isn't answered as that day: %s", async (text) => {
    const said = await ask(text, { receipts });
    expect(said).toContain("isn’t a time this can look up");
    expect(said).not.toContain("matches “");
    expect(said.split("\n")[0]).toBe("2 deliveries in the last 30 days, with 8 received in all.");
  });

  it.each([
    ["What came in last week and this week?", "2 deliveries since last week (Jun 8 to Jun 15, UTC), with 8 received in all."],
    ["What came in this week and last week?", "2 deliveries since last week (Jun 8 to Jun 15, UTC), with 8 received in all."],
    ["What came in last week and today?", "2 deliveries since last week (Jun 8 to Jun 15, UTC), with 8 received in all."],
    ["What came in last month and this month?", "2 deliveries since last month (May 1 to Jun 15, UTC), with 8 received in all."],
  ])("covers both when two are named: %s", async (text, header) => {
    expect((await ask(text, { receipts })).split("\n")[0]).toBe(header);
  });
});

describe("the wine a delivery question names", () => {
  const at = "2026-06-14T20:00:00.000Z";
  const bin = wine(4, "Bin 375"), half = wine(5, "Bin 389", { volumeMl: 375 }), cab = wine(6, "Cabernet Sauvignon");

  it("holds a size to the size, never to a number in the name", async () => {
    expect(await ask("How much 375ml Bin arrived?", { receipts: [line(1, 2, at, bin)] })).toMatch(/^No delivery on record in the last 30 days matches “375ml Bin”/);
    const both = await ask("How much 375ml Bin arrived?", { receipts: [line(1, 2, at, bin), line(2, 5, at, half)] });
    expect(both).toMatch(/^1 delivery of .*Bin 389 · .*375 ml in the last 30 days, with 5 received in all\./);
    expect(await ask("How much Bin 375 arrived?", { receipts: [line(1, 2, at, bin), line(2, 5, at, half)] })).toMatch(/^1 delivery of .*Bin 375 · .* with 2 received in all\./);
  });

  it.each([["Cuvée A", "A Mano", "Cuvée B"], ["Cuvée 2", "Block 2", "Cuvée 1"]])("never takes a letter or number from elsewhere in the name, not even as the closest match: %s, %s %s", async (words, producerName, name) => {
    const receipts = [line(1, 6, at, wine(7, name, { producerName }))];
    expect(await ask(`How much ${words} did we receive?`, { receipts })).toMatch(/^No delivery on record/);
  });

  it("offers the closest match for the start of a word, and says that it is one", async () => {
    const said = await ask("How much Cab did we receive?", { receipts: [line(1, 6, at, cab), line(2, 3, at, PROSECCO)] });
    expect(said).toMatch(/^1 delivery close to “Cab” in the last 30 days, with 6 received in all\./);
    expect(said).toContain("No delivery has “Cab” as a whole word, so this is the closest match.");
    expect(said).not.toContain("Prosecco");
    expect(await ask("How much Ca did we receive?", { receipts: [line(1, 6, at, cab)] })).toMatch(/^No delivery on record/);
    expect(await ask("How much Rosé did we receive?", { receipts: [line(1, 3, at, PROSECCO)] })).toMatch(/^No delivery on record/);
  });
});

describe("a time that is only partly understood", () => {
  const at = "2026-06-14T20:00:00.000Z", receipts = [line(1, 6, at), line(2, 4, "2026-06-13T20:00:00.000Z")];
  it("reads the previous week and the day before yesterday", async () => {
    expect(await ask("What came in previous week?", { receipts })).toMatch(/^2 deliveries last week /);
    expect(await ask("What arrived the day before yesterday?", { receipts })).toMatch(/^1 delivery the day before yesterday \(Jun 13, UTC\), with 4 received in all\./);
  });

  it.each(["What came in in November?", "What arrived 3 weeks ago?", "What came in on the 5th?", "What came in last year?", "What arrived on Monday?", "Any deliveries for November?", "What came in between June 1 and June 5?"])("is said, and never taken for a wine: %s", async (text) => {
    const said = await ask(text, { receipts });
    expect(said).toContain("isn’t a time this can look up");
    expect(said).not.toContain("matches “");
  });

  it.each([["How many bottles of March Hare arrived?", "march hare"], ["Any deliveries of Mar de Frades?", "mar de frades"], ["How much of May Rosé came in?", "may rose"]])(
    "is not a month that starts a wine's name: %s", async (text, named) => {
      const said = await ask(text, { receipts });
      expect(said).not.toContain("isn’t a time");
      expect(said.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()).toContain(`“${named}”`);
    });

  it("says that a part of a day is read as the whole day", async () => {
    expect(await ask("What came in last night?", { receipts })).toContain("This covers the whole day, not only “last night”.");
  });

  it("isn't all of the year when its first day was only partly read", () => {
    const request = { kind: "deliveries" as const, days: 365, period: { name: "this year" as const }, said: [] };
    const read = (since: string) => periodIn({ asOf: "2028-12-31T12:00:00.000Z", since, receipts: [], totals: { receipts: 0, packagesReceived: 0, reversedReceipts: 0 } }, false, request, "UTC");
    expect(read("2028-01-01T12:00:00.000Z").whole).toBe(false);
    expect(read("2027-12-31T12:00:00.000Z").whole).toBe(true);
  });

  it("reads all of a leap year, and knows when only the end of a day was read", () => {
    expect(DAYS_TO_READ["this year"]).toBe(366);
    expect(holdsWholeDay("2028-01-01T12:00:00.000Z", "2028-01-01", "UTC")).toBe(false);
    expect(holdsWholeDay("2028-01-01T00:00:00.000Z", "2028-01-01", "UTC")).toBe(true);
    expect(holdsWholeDay("2027-12-31T12:00:00.000Z", "2028-01-01", "UTC")).toBe(true);
  });
});

describe("what a delivery total covers", () => {
  const at = "2026-06-14T10:00:00.000Z";
  it("leaves another wine out of the one that was asked for", async () => {
    const text = await ask("How many bottles of Rosé did we receive recently?", { receipts: [line(1, 2, at), line(1, 9, at, PROSECCO)] });
    expect(text).toMatch(/^1 delivery of .*Rosé · .*750 ml in the last 30 days, with 2 received in all\./);
    expect(text).not.toContain("Prosecco");
  });

  it.each(["Rosé 750ml", "750 ml Rosé", "75cl Rosé"])("finds a size however it is written: %s", async (named) => {
    const text = await ask(`How much ${named} did we receive recently?`, { receipts: [line(1, 2, at), line(1, 9, at, MAGNUM)] });
    expect(text).toMatch(/^1 delivery of .*Rosé · .*750 ml in the last 30 days, with 2 received in all\./);
  });

  it("never adds different wines or sizes together", async () => {
    for (const other of [PROSECCO, MAGNUM]) {
      const text = await ask("recent deliveries", { receipts: [line(1, 2, at), line(1, 9, at, other)] });
      expect(text.split("\n")[0]).toBe("1 delivery in the last 30 days.");
      expect(text).toContain(": 9");
    }
  });
});

it("reads the history of a bottle that was written off", async () => {
  const event = { eventId: id(1001), kind: "write_off" as const, occurredAt: "2026-06-10T01:00:00.000Z", recordedAt: "2026-06-10T01:00:00.000Z", beforeMl: 600, afterMl: 0,
    statusAfter: "closed" as const, locationId: id(401), reversesEventId: null };
  const text = await ask("What happened to this bottle?", { bottles: [bottleRecord({ events: [event] })] }, { entity: { kind: "bottle", id: id(501) } });
  expect(text).toContain("Written off, 600 ml gone");
  expect(text).toContain("600 ml wasted or written off in all.");
});

it("uses the time zone the turn carries", async () => {
  const text = "What arrived today?";
  const result = { data: { asOf: "2026-12-22T18:00:00.000Z", since: "2026-12-20T18:00:00.000Z", totals: { receipts: 2, packagesReceived: 8, reversedReceipts: 0 },
    receipts: [["2026-12-22T17:00:00.000Z", 2], ["2026-12-22T04:00:00.000Z", 6]].map(([receivedAt, packageCount], n) => ({
      receiptId: id(601 + n), receivedAt, reversed: false, reversedAt: null, correctsReceiptId: null, packagesReceived: packageCount, lines: [{ packageId: id(201), wine: "Alpha · Rosé", packageCount }] })) },
    evidence: [], truncated: false, read: "rows" };
  const input: ModelInput = {
    context: { version: 1, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ALL_CAPABILITIES, grantRevision: "g" },
      place: { businessId: id(1), venueId: id(2), timezone: "America/Los_Angeles" }, screen: { route: "/pilot/stock" },
      conversation: { id: id(90), turn: 1 }, limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false }, policyRevision: "p" },
    tools: [{ name: "receiving_recent", description: "d", inputJsonSchema: {} }],
    messages: [{ role: "user", text }, { role: "assistant", callId: "c", text: JSON.stringify({ tool: "receiving_recent", input: {} }) }, { role: "tool", callId: "c", text: JSON.stringify(result) }],
  };
  expect(await createGuidedDemoModel().next(input)).toMatchObject({ kind: "say", text: expect.stringMatching(/^1 delivery today \(Dec 22\), with 2 received in all\./) });
});
