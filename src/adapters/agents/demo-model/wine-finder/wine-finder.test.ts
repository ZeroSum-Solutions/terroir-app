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
    expect((await ask("What goes with lamb?", [])).text).toContain("No wine is in stock at the places covered here");
    expect((await ask("Which sweet wines do we have?")).text).toContain("No wine in stock is recorded as fitting: sweet.");
    const unknown = (await ask("What goes with tacos?")).text;
    expect(unknown).toContain("I can’t check “tacos”");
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

  it.each(["Which red is safe for a guest with a nut allergy?", "Do we have a vegan red?", "What goes with lamb for a pregnant guest?",
    "What wine goes with shrimp for a guest who can't have shellfish?", "What goes with lamb for a guest who can't have nuts?", "I'm looking for a vegan Syrah", "Is the Syrah OK with warfarin?"])("names no wine for %s", async (message) => {
    const { text, reads } = await ask(message);
    expect(text).toContain("Check the label or ask the producer");
    for (const { wineName } of cellar) expect(text).not.toContain(wineName);
    expect(reads).toEqual([]);
  });

  it.each(["Does Hill Red have milk?", "Does Hill Red have MÍLK?", "Has Hill Red got nuts?", "Does Hill Red contain fish?", "Does Hill Red have zorbium?", "Is Hill Red made with milk?", "Which reds contain fish?", "Which reds have fish?", "Do we have a red with fish in it?",
    "Is there milk in Hill Red?", "Is milk in Hill Red?", "How much sugar is in Hill Red?", "Fish in Hill Red?", "What is in Hill Red?", "Can you tell me if Hill Red has egg in it?", "Does it have milk?",
    "How much Hill Red is left in the open bottle?", "Can you tell me how much sugar is left in this bottle?", "Which wines have sugar remaining?", "How much milk is in the magnum?", "How much sugar is in the jeroboam?", "What is left in this bottle of Hill Red, and does it have milk?", "What is left in this bottle of Hill Red and does it have milk?", "Which wines have sugar left?", "Is there fish in this bottle?", "Is there cheese in this bottle?", "Which bottles contain fish?", "What is in a bottle of Hill Red?", "What is Hill Red made with?", "How is Hill Red made?", "Does Oyster Bay have shellfish left in it?", "Which bottles in stock have milk?", "How many bottles have egg?", "Do the bottles in the cellar have fish?", "What's in it?", "What does Hill Red contain?", "What does this wine contain?", "How much sugar is in the bottle?", "Is there any milk left in this bottle?", "Does Hill Red have a histamine count?", "Which wines have milk in them?", "Do we have a red with Syrah and milk in it?"])("refuses what a wine contains, and names no wine: %s", async (message) => {
    const chat = guidedConversation({}), stock = { stock: { lots: [lot(1, 1, 4, identity(1, { wineName: "Hill Red" })), lot(2, 2, 4, identity(2, { wineName: "Oyster Bay" }), { locationLabel: "House Red" })] } };
    const { text } = await chat.say(message, { tools: toolsWith(cellar, stock) });
    expect(text).toContain("Check the label or ask the producer");
    expect(text).toContain("Terroir doesn’t record allergens");
    expect(text).not.toMatch(/Hill Red|Nothing on record|\b(?:it|wine|red|one) is safe\b|^yes/i);
  });

  it.each(["How many bottles have we got?", "How many bottles have we got in Rack 1?", "Which wines have we got?", "Which bottles have we got open?", "How many bottles has Hill Red got left?", "Do we have Barolo in magnum?", "Did the delivery have Hill Red in it?", "How much is in this bottle?", "How much is in the bottle?", "How much wine is in the open bottle?", "Is there any left in this bottle?", "Is there any left in the bottle of Hill Red?", "What’s left in the open bottle of Hill Red?", "What does Rack 1 contain?", "Does Hill Red have any?", "Does Hill Red have a count?", "Which wines have a count?", "What’s remaining in this bottle?", "Show me what’s left in this bottle", "Can you tell me how much is left in this bottle?", "How many ml are in this bottle?", "How much is left in it?",
    "How many bottles are in 3C?", "How many bottles are in the Garden Nook?", "How many Barolo are in 2B?", "How many Barolo are left in 2B?", "How many Barolo are in magnum?", "Which bottles have lots in Rack 1?", "Which wines have packages in Rack 1?", "Which wines have remaining?", "Does North Wall have Hill Red?", "Does the walk-in have Hill Red?"])(
    "doesn't take stock work for a question about contents: %s", async (message) => {
      const { text } = await guidedConversation({}).say(message, { tools: toolsWith(cellar, { stock: { lots: [lot(1, 1, 4, identity(1, { wineName: "Hill Red" }), { locationLabel: "Rack 1" })] } }) });
      expect(text).not.toContain("Terroir doesn’t record allergens");
    });

  it.each(["What’s left in this bottle?", "Does the main wine cellar have Hill Red?", "Does 2B have Hill Red?", "Does the Basement have Hill Red?", "How many bottles of Barolo are in 2B?", "How many bottles of Barolo are left in 2B?", "Are there any bottles of Barolo in magnum?"])("doesn't refuse a stock question as one about allergens: %s", async (message) => {
    const { text } = await guidedConversation({}).say(message, { tools: toolsWith(cellar, { stock: { lots: [lot(1, 1, 4, identity(1, { wineName: "Hill Red" }), { locationLabel: "Rack 1" })] } }) });
    expect(text).not.toContain("Terroir doesn’t record allergens");
  });

  it.each(["How many bottles of Barolo do we have?", "How many bottles of Hill Red are open?", "Which bottles have we got open?"])("adds nothing about contents to a plain count: %s", async (message) => {
    const { text } = await guidedConversation({}).say(message, { tools: toolsWith(cellar, { stock: { lots: [lot(1, 1, 4, identity(1, { wineName: "Hill Red" }), { locationLabel: "Rack 1" })] } }) });
    expect(text).not.toMatch(/what is in a wine|record allergens/);
  });

  it.each(["Does Hill Red in the cellar have milk?", "Does the Cellar Door have milk?", "Does Bar Red have egg?"])("still refuses what a wine holds when a place is named beside it: %s", async (message) => {
    const { text } = await guidedConversation({}).say(message, { tools: toolsWith(cellar, { stock: { lots: [lot(1, 1, 4, identity(1, { wineName: "Hill Red" }), { locationLabel: "Rack 1" })] } }) });
    expect(text).toContain("Terroir doesn’t record allergens");
  });

  it.each(["How much egg is left in Hill Red?", "Are there prawns left in the Hill Red?", "Is there milk in the wine in the cellar?", "Which bottles are ok for my daughter?", "What do we have for a guest on eliquis?"])("never leaves a lookup that found nothing to stand as an answer: %s", async (message) => {
    const { text } = await guidedConversation({}).say(message, { tools: toolsWith(cellar, { stock: { lots: [lot(1, 1, 4, identity(1, { wineName: "Hill Red" }))] } }) });
    expect(text).toMatch(/[Cc]heck the label or ask the producer/);
  });

  it.each([["Does Hill Red have any bottles left?", "Hill Red"], ["Does Rack 1 have Hill Red?", "Hill Red"], ["Is there any Oyster Bay in House Red?", "Oyster Bay"], ["What is in House Red?", "Oyster Bay"], ["Which wines contain Syrah?", "Hill Red"], ["Which wines are made from Syrah?", "Hill Red"], ["Which wines have Syrah in them?", "Hill Red"], ["Do we have a red with Syrah in it?", "Hill Red"]])(
    "still answers %s", async (message, name) => {
      const stock = { stock: { lots: [lot(1, 1, 4, identity(1, { wineName: "Hill Red" }), { locationLabel: "Rack 1" }), lot(2, 2, 4, identity(2, { wineName: "Oyster Bay" }), { locationLabel: "House Red" })] } };
      expect((await guidedConversation({}).say(message, { tools: toolsWith(cellar, stock) })).text).toContain(name);
    });

  it("lists only wines with a bottle open when that was asked, and says what else matches", async () => {
    const poured = wine(6, { wineName: "Poured", openBottles: 1 }, { style: "red", body: "full" });
    const { text } = await ask("Which open wines go with lamb?", [hill, poured]);
    expect(text).toContain("1 wine with a bottle open fits what you asked for (for lamb):\n- Domaine Test · Poured");
    expect(text).not.toContain("Hill Red");
    expect(text).toContain("1 more wine comes up but has no bottle open.");
    expect((await ask("Which open wines go with lamb?", [hill])).text).toContain("No bottle that is open now fits what you asked for (for lamb). 1 wine with no bottle open comes up");
  });

  it("doesn’t say a closed wine matches when it lacks the vintage asked for", async () => {
    const { text } = await ask("What open 2018 red goes with lamb?", [hill]);
    expect(text).toContain("None is 2018, open or not. 1 wine with no bottle open is the closest: ask again without “open” to see it.");
    expect(text).not.toMatch(/match|1 wine[^.]*fits/);
  });

  it("doesn’t say a wine fits when the guide is against it", async () => {
    const { text } = await ask("Which Syrah goes with oysters?", [hill, alp]);
    expect(text).toContain("1 wine in stock has what you asked for (syrah grapes), but the pairing guide is against it for oysters:\n- Domaine Test · Hill Red");
    expect(text).not.toContain("fits what you asked for");
    const pink = wine(8, { wineName: "White Syrah" }, { style: "white", body: "light", sweetness: "dry", grapes: ["Syrah"] });
    expect((await ask("Which Syrah goes with oysters?", [hill, pink])).text).toContain("best first. The pairing guide is against 1 of them for oysters:");
  });

  it("never takes a price or a headcount for a vintage", async () => {
    const { text } = await ask("What wines go with lamb for under $20?");
    expect(text).toMatch(/^I can’t check “under \$20”/);
    expect(text).not.toContain("The label says");
    expect(text).not.toContain("Hill Red");
    expect((await ask("What goes with lamb for 20 guests?")).text).not.toContain("The label says");
  });

  it("answers a wine at a named place from stock", async () => {
    const syrah = identity(1, { producerName: "Alpha", wineName: "Hill Syrah" }), merlot = identity(2, { producerName: "Alpha", wineName: "Hill Merlot" });
    const at = (n: number, count: number, label: string, of = syrah) => lot(n, n, count, of, { locationLabel: label });
    const stock: FakeData = { stock: { lots: [at(1, 7, "Oak Room"), at(2, 5, "2B"), at(3, 2, "Cellar"), at(4, 3, "Bottle Shop", merlot), at(5, 9, "Cellar", merlot)], bottles: [] } };
    for (const [message, place, others] of [
      ["What Syrah do we have in Oak Room?", "Oak Room", ["2B", "Cellar"]], ["What Syrah do we have in 2B?", "2B", ["Oak Room", "Cellar"]], ["Which merlot do we have in Bottle Shop?", "Bottle Shop", ["Cellar"]],
    ] as const) {
      const { text, reads } = await guidedConversation(stock).say(message, { tools: toolsWith(cellar, stock) });
      expect(reads).toEqual(["stock_on_hand"]);
      expect(text).toContain(place);
      for (const other of others) expect(text).not.toContain(other);
    }
  });

  it("answers stock for a wine whose name has a diet word in it", async () => {
    const stock: FakeData = { stock: { lots: [lot(1, 1, 4, identity(1, { producerName: "Hagafen", wineName: "Kosher Red" }), { locationLabel: "Cellar" }), lot(2, 1, 3, identity(2, { producerName: "Healthy Vines", wineName: "Merlot" }), { locationLabel: "Cellar" })], bottles: [] } };
    const say = async (message: string) => (await guidedConversation(stock).say(message, { tools: toolsWith(cellar, stock) })).text;
    for (const message of ["How many bottles of kosher wine do we have?", "How many bottles of Kosher Red do we have?", "Do we have any kosher wine in stock?"]) expect(await say(message)).toMatch(/Kosher Red[^]*4 sealed/);
    for (const message of ["Show stock for Healthy Vines", "How many bottles of Healthy Vines Merlot are left?"]) expect(await say(message)).toMatch(/Healthy Vines[^]*3 sealed/);
  });

  it("names no wine when a word of the question can’t be checked, and says what can be looked up", async () => {
    const { text } = await ask("What cheap red goes with lamb?");
    expect(text).toMatch(/^I can’t check “cheap”: [^]*The rest I can look up: red, for lamb\.[^]*I can look for a dish, a style/);
    expect(text).not.toContain("Hill Red");
  });

  it("doesn’t call a wine confirmed when its sources disagree, or when an unlisted one was found by its label", async () => {
    const split = wine(7, { wineName: "Split Syrah" }, { grapes: ["Syrah", "Merlot"] }, { grapes: ["Syrah"] });
    expect((await ask("Do we have any Merlot or Syrah?", [hill, split])).text).toContain("Not all are confirmed by a recorded fact:");
    const many = Array.from({ length: 20 }, (_, i) => wine(i + 10, {}, { grapes: ["Syrah"] }));
    expect((await ask("Do we have any Syrah?", [...many, reserve])).text).toContain("21 wines in stock come up for what you asked for (syrah grapes), best first. Not all are confirmed by a recorded fact:");
  });

  it("says it isn’t set up when only the wine facts are missing", async () => {
    expect((await guidedConversation({}).say("What goes with lamb?")).text).toContain("isn’t set up here");
  });

  it.each(["Best Syrah", "Some Young Punks Shiraz", "Something Red", "Tell Me Syrah"])("keeps an open count when the answer is a wine called %s", async (called) => {
    const named = (at: number, wineName: string) => identity(at, { producerName: "Alpha", wineName });
    const stock: FakeData = { stock: { lots: [lot(1, 1, 4, named(1, "Nebbiolo"), { locationLabel: "Barrel room" }), lot(2, 1, 5, named(2, called), { locationLabel: "Barrel room" })], bottles: [] } };
    const chat = guidedConversation(stock), tools = toolsWith(cellar, stock);
    expect((await chat.say("I counted 4 bottles of Nebbiolo in the bar", { tools })).text).toContain("Is it the one you counted?");
    expect((await chat.say(`No, ${called}`, { tools })).text).toContain(`${called} · 2020 · 750 ml, Barrel room`);
    await chat.say("yes", { tools });
    expect(chat.counts.map((sent) => sent.items)).toMatchObject([[{ lotId: id(302), countedPackages: 4 }]]);
  });

  it.each(["What goes with lamb?", "No, show me some dry whites"])("still finds wines for %s while a count is open", async (message) => {
    const stock: FakeData = { stock: { lots: [lot(1, 1, 4, identity(1, { producerName: "Alpha", wineName: "Nebbiolo" }), { locationLabel: "Barrel room" })], bottles: [] } };
    const chat = guidedConversation(stock), tools = toolsWith(cellar, stock);
    await chat.say("I counted 4 bottles of Nebbiolo in the bar", { tools });
    const { text, reads } = await chat.say(message, { tools });
    expect(reads).toContain("find_wines");
    expect(text).toMatch(/Hill Red|Alp White/);
    expect(chat.counts).toEqual([]);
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
