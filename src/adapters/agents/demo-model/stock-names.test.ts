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
    expect(answer).toContain("Nothing on record here matches “nebbiolo cellar”"); expect(answer).not.toContain("5 sealed");
  });
  it("shows names that only start that way as close ones, with no sum", async () => {
    const answer = await ask("How many bottles of Neb are left?", stock(["Alpha", "Nebbiolo", 5, "Bar"], ["Beta", "Nebbiolo", 3, "Bar"]));
    expect(answer).toMatch(/^Nothing on record here has exactly the name “neb”\. The closest:/);
    expect(answer).toContain("5 sealed"); expect(answer).not.toContain("in all");
  });
  it("keeps Cuvée A apart from Cuvée B", async () => {
    const answer = await ask("How many bottles of Cuvée A are left?", stock(["Alpha", "Cuvée A", 5, "Bar"], ["Alpha", "Cuvée B", 3, "Bar"]));
    expect(answer).toContain("5 sealed"); expect(answer).not.toContain("Cuvée B");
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
  it("still reads the current stock as the whole venue’s", async () => {
    expect(await ask("What’s the current stock?", data())).toContain("50 sealed");
  });
});
