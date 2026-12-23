import { describe, expect, it } from "vitest";
import { id, identity, lot, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { toolsWith } from "./wine-tools.test-helper";

const hill = wine(1, { wineName: "Hill Red" }, { style: "red", body: "full", grapes: ["Syrah"] });
const alp = wine(2, { wineName: "Alp White", openBottles: 1 }, { style: "white", sweetness: "dry", body: "light" });
const mystery = wine(3, { wineName: "Mystery" });
const twoMinds = wine(4, { wineName: "Two Minds" }, { style: "red" }, { style: "white" });
const reserve = wine(5, { wineName: "Syrah Reserve" });
const cellar = [hill, alp, mystery, twoMinds, reserve];

async function ask(message: string, wines = cellar) {
  const chat = guidedConversation({});
  const said = await chat.say(message, { tools: toolsWith(wines) });
  expect(chat.counts).toEqual([]);
  expect(chat.receives).toEqual([]);
  return said;
}

describe("finding wines in the guided model", () => {
  it("answers what goes with lamb from recorded facts, names each source and the guide, and prepares nothing", async () => {
    const { text, reads, result } = await ask("What goes with lamb?");
    expect(reads).toEqual(["find_wines"]);
    expect(text).toContain("1 wine in stock fits what you asked for (for lamb):\n- Domaine Test · Hill Red · 2020 · 750 ml: 6 sealed");
    expect(text).toContain("By the pairing guide: Red suits lamb. Full body suits lamb. (Source: a team tasting, Nov 1, 2026.)");
    expect(text).toContain("Not recorded: sweetness.");
    expect(text).toContain("Terroir pairing guide, version 1: general rules");
    expect(text).toContain("1 wine: the sources disagree (Domaine Test · Two Minds");
    expect(text).not.toContain("Menu page");
    expect(JSON.stringify(result)).toContain(hill.evidence[0].assertionId);
    expect(JSON.stringify(result)).not.toContain("Menu page");
  });

  it("never says a grape on a label is recorded, and quotes only the words that are on it", async () => {
    const { text } = await ask("Do we have any Syrah?");
    expect(text).toContain("Not all are confirmed by a recorded fact:");
    expect(text).toContain("Syrah Reserve · 2020 · 750 ml: 6 sealed\n  The label says “Syrah”.\n  Found by its label only. No recorded fact confirms it.\n  Not recorded: grapes.");
    expect(text).toContain("Why: Recorded grapes include Syrah. (Source: a team tasting, Nov 1, 2026.)");
    expect((await ask("Do we have any Syrah?", [reserve, alp])).text).toContain("No recorded fact confirms what you asked for (syrah grapes). This one comes up by the label:");
  });

  it("still answers how many bottles of wine from stock", async () => {
    expect((await ask("How many bottles of wine do we have?")).reads).not.toContain("find_wines");
  });

  it("says so when nothing is recorded, nothing is in stock, nothing fits or the dish is unknown", async () => {
    expect((await ask("What goes with lamb?", [mystery])).text).toContain("No grapes, style, sweetness or body are recorded for the 1 wine in stock here, so I can’t say which would fit.");
    expect((await ask("What goes with lamb?", [])).text).toContain("No wine is in stock here");
    expect((await ask("Which sweet wines do we have?")).text).toContain("No wine in stock is recorded as fitting: sweet.");
    const unknown = (await ask("What goes with tacos?")).text;
    expect(unknown).toContain("Not used: “tacos”.");
    expect(unknown).not.toContain("Hill Red");
  });

  it("calls wines the closest ones when none has the vintage asked for", async () => {
    expect((await ask("What’s a good 2018 red for steak?")).text).toContain("No wine in stock that fits is 2018. The closest without it:\n- Domaine Test · Hill Red");
  });

  it("shows a few of many and says how many more there are", async () => {
    const { text } = await ask("What goes with lamb?", Array.from({ length: 30 }, (_, i) => wine(i + 1, {}, { style: "red", body: "full" })));
    expect(text).toContain("30 wines in stock fit");
    expect(text.match(/^- Domaine/gm)).toHaveLength(5);
    expect(text).toContain("25 more wines match.");
  });

  it("asks for a shorter question instead of cutting a long one", async () => {
    const { text, reads } = await ask(`What goes with lamb ${"and rosemary ".repeat(50)}?`);
    expect(reads).toEqual([]);
    expect(text).toContain("too long to look up in one go");
  });

  it.each([["the Syrah", 1], ["the dry white", 2]])("reads %s as the answer to its own question, not as a search", async (answer, n) => {
    const named = (at: number, wineName: string) => identity(at, { producerName: "Alpha", wineName });
    const stock: FakeData = { stock: { lots: [lot(1, 1, 4, named(1, "Hill Syrah")), lot(2, 1, 5, named(2, "Hill Dry White"))], bottles: [] } };
    const chat = guidedConversation(stock), tools = toolsWith(cellar, stock);
    expect((await chat.say("I counted 4 bottles of Hill", { tools })).text).toContain("Which one did you count?");
    expect((await chat.say(answer, { tools })).result.kind).toBe("proposal");
    expect(chat.counts.map((sent) => sent.items)).toMatchObject([[{ lotId: id(300 + n), countedPackages: 4 }]]);
  });

  it("starts over after its own did-you-mean question", async () => {
    const chat = guidedConversation({}), tools = toolsWith(cellar);
    expect((await chat.say("What goes with salmn?", { tools })).text).toContain("Did you mean “salmon”?");
    expect((await chat.say("What goes with lamb?", { tools })).text).toContain("Hill Red");
    expect((await chat.say("How many bottles of wine do we have?", { tools })).reads).toEqual(["stock_on_hand"]);
  });

  it("offers the question in help only when the tool is there", async () => {
    expect((await ask("help")).text).toContain("- What goes with lamb?");
    expect((await guidedConversation({}).say("help")).text).not.toContain("lamb");
  });
});
