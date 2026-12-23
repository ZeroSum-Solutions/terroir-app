import { describe, expect, it } from "vitest";

import { identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { converse } from "./demo-conversation.test-helper";

const wine = (n: number, producerName: string, wineName: string) => identity(n, { producerName, wineName, vintageYear: 2019 });
const stock = (...held: [producer: string, name: string, count: number, place: string][]): FakeData =>
  ({ stock: { lots: held.map(([producer, name, count, locationLabel], at) => lot(at + 1, at + 1, count, wine(at + 1, producer, name), { locationLabel })), bottles: [] } });
const ask = async (question: string, data: FakeData) => (await converse([question], data)).last;

describe("a stock answer about one name", () => {
  it("leaves out a wine that only holds the letters", async () => {
    const answer = await ask("How many bottles of Rosé are left?", stock(["Alpha", "Rosé", 2, "Bar"], ["Beta", "Prosecco", 9, "Bar"]));
    expect(answer).toContain("Rosé"); expect(answer).not.toContain("Prosecco"); expect(answer).not.toContain("11");
  });
  it("leaves out a place that only starts that way", async () => {
    const answer = await ask("How many bottles are in Bar?", stock(["Alpha", "Rosé", 2, "Bar"], ["Beta", "Chablis", 10, "Barrel Room"]));
    expect(answer).toContain("2 sealed"); expect(answer).not.toContain("Barrel Room"); expect(answer).not.toContain("12");
  });
  it("shows no wine for a place that isn’t here", async () => {
    const answer = await ask("How many bottles of Nebbiolo are in the cellar?", stock(["Cellar Estate", "Nebbiolo", 5, "Bar"]));
    expect(answer).toContain("Nothing on record here matches “Nebbiolo in the cellar”"); expect(answer).not.toContain("5 sealed");
  });
  it("shows names that only start that way as close ones, with no sum", async () => {
    const answer = await ask("How many bottles of Neb are left?", stock(["Alpha", "Nebbiolo", 5, "Bar"], ["Beta", "Nebbiolo", 3, "Bar"]));
    expect(answer).toMatch(/^Nothing on record here has exactly the name “Neb”\. The closest:/);
    expect(answer).toContain("5 sealed"); expect(answer).not.toContain("in all");
  });
  it("keeps a letter in the middle of a name", async () => {
    const answer = await ask("How many bottles of Block A Shiraz are left?", stock(["Alpha", "Block A Shiraz", 5, "Bar"], ["Alpha", "Block B Shiraz", 3, "Bar"]));
    expect(answer).toContain("5 sealed"); expect(answer).not.toMatch(/Block B|8/);
  });
  it("keeps Cuvée A apart from Cuvée B", async () => {
    const answer = await ask("How many bottles of Cuvée A are left?", stock(["Alpha", "Cuvée A", 5, "Bar"], ["Alpha", "Cuvée B", 3, "Bar"]));
    expect(answer).toContain("5 sealed"); expect(answer).not.toContain("Cuvée B");
  });
  it.each(["How many Cuvée A wine bottles are left?", "How many Cuvée A bottles are left?"])("keeps the letter before a container’s word: %j", async (question) => {
    const answer = await ask(question, stock(["Alpha", "Cuvée A", 9, "Bar"], ["Alpha", "Cuvée B", 6, "Bar"]));
    expect(answer).toContain("9 sealed"); expect(answer).not.toMatch(/Cuvée B|15/);
  });
  it("still finds a wine with “at” in its name", async () => {
    expect(await ask("How many bottles of Meadow at Dawn are left", stock(["Alpha", "Meadow at Dawn", 5, "Bar"]))).toContain("5 sealed");
    expect(await ask("How many bottles of Meadow at Dawn", stock(["Alpha", "Meadow at Dawn", 5, "Bar"]))).toContain("5 sealed");
  });
});

describe("“this wine” in a stock question", () => {
  const data = () => stock(["Alpha", "Chablis", 2, "Bar"], ["Beta", "Nebbiolo", 48, "Bar"]);
  it.each(["How much of this wine is left?", "How many of this are left?", "Is this open?"])("asks which wine when none is on the page: %j", async (question) => {
    const answer = await ask(question, data());
    expect(answer).toMatch(/^No wine is open on this page/); expect(answer).not.toMatch(/50|48/);
  });
  it("answers for the wine on the page", async () => {
    const { last } = await converse(["How much of this wine is left?"], data(), { entity: { kind: "wine", id: wine(1, "Alpha", "Chablis").wineId } });
    expect(last).toContain("2 sealed"); expect(last).not.toContain("Nebbiolo");
  });
  it.each(["Show current wines", "What are the current wines?", "List current bottles", "What is the current wine stock?", "How many current bottles are there?", "Show the current wine list"])("lists the stock for %j, whatever page is open", async (question) => {
    const venue = await ask(question, data());
    expect(venue).toContain("48 sealed"); expect(venue).not.toContain("50 sealed");
    const { last } = await converse([question], data(), { entity: { kind: "wine", id: wine(1, "Alpha", "Chablis").wineId } });
    expect(last).toContain("Nebbiolo"); expect(last).toContain("Chablis");
  });
  it.each(["Show selected wine stock", "Show the selected bottle count", "What is the selected wine stock?"])("keeps “selected” to the wine on the page: %j", async (question) => {
    const { last } = await converse([question], data(), { entity: { kind: "wine", id: wine(1, "Alpha", "Chablis").wineId } });
    expect(last).toContain("2 sealed"); expect(last).not.toContain("Nebbiolo");
    expect(await ask(question, data())).toMatch(/^No wine is open on this page/);
  });
  it("holds to this wine when a place is said too", async () => {
    const split: FakeData = { stock: { lots: [lot(1, 1, 9, wine(1, "Alpha", "Nebbiolo"), { locationLabel: "Bar" }), lot(2, 1, 6, wine(2, "Beta", "Chablis"), { locationLabel: "Bar" }), lot(3, 2, 5, wine(1, "Alpha", "Nebbiolo"), { locationLabel: "Cellar" })], bottles: [] } };
    const entity = { kind: "wine" as const, id: wine(1, "Alpha", "Nebbiolo").wineId };
    expect(await ask("How much of this wine is left in Bar?", split)).toMatch(/^No wine is open on this page/);
    const { last } = await converse(["How much of this wine is left in Bar?"], split, { entity });
    expect(last).toContain("9 sealed"); expect(last).not.toMatch(/Chablis|15|14|5 sealed/);
    expect((await converse(["How much of this wine is left in the garage?"], split, { entity })).last).toBe("Nothing on record “in the garage” is the wine on this page.");
  });
  it("does not take “this morning” for a wine", async () => {
    expect(await ask("What’s in stock this morning?", data())).not.toMatch(/^No wine is open/);
  });
  it("still reads the current stock as the whole venue’s", async () => {
    expect(await ask("What’s the current stock?", data())).toMatch(/2 sealed[\s\S]*48 sealed/);
  });
});

describe("a place and its numbers", () => {
  it("keeps Bin 2 apart from Bin 1, Rack 2", async () => {
    const data = stock(["Alpha", "Nebbiolo", 9, "Bin 1, Rack 2"]);
    expect(await ask("How many bottles are in Bin 2?", data)).toBe("Nothing on record here matches “in Bin 2”.");
    expect(await ask("How many bottles are in Bin 1, Rack 2?", data)).toMatch(/^Bin 1, Rack 2\n- .*9 sealed/);
    expect(await ask("How many bottles are in Rack 2?", data)).toContain("9 sealed");
  });
  it.each(["How many bottles are in Bar Left?", "What is in Bar Left?", "How many bottles are left in Bar Left?"])("keeps “left” when a place here has it: %j", async (question) => {
    const answer = await ask(question, stock(["Alpha", "Nebbiolo", 6, "Bar Left"], ["Alpha", "Nebbiolo", 9, "Bar Right"]));
    expect(answer).toContain("6 sealed"); expect(answer).not.toMatch(/Bar Right|15/);
  });
  it.each(["How many bottles are in the bar left?", "How many bottles of Nebbiolo in the bar are left?", "Any Nebbiolo in the bar remaining?"])("reads the place without it when none has it: %j", async (question) => {
    const answer = await ask(question, stock(["Alpha", "Nebbiolo", 6, "Bar"], ["Alpha", "Nebbiolo", 9, "Cellar"]));
    expect(answer).toContain("6 sealed"); expect(answer).not.toContain("Cellar");
    expect(await ask("How many bottles are in the garage left?", stock(["Alpha", "Nebbiolo", 6, "Bar"]))).toBe("Nothing on record here matches “in the garage”.");
  });
  it("says so when the words name a place and no wine, and adds nothing up", async () => {
    const answer = await ask("How many bottles of Bin 389 are left?", stock(["Alpha", "Riesling", 6, "Bin 389"], ["Beta", "Merlot", 9, "Bin 389"]));
    expect(answer).toMatch(/^“Bin 389” is a place here, not a wine\. What’s there:/); expect(answer).not.toMatch(/15|in all/);
  });
});
