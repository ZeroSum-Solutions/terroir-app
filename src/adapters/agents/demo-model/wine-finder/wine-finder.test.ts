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

  it.each(["Can a pregnant guest have the Hill Red?", "wine for a guest who is with child", "Any red for a mum-to-be?", "can she drink the Hill Red with her tablets",
    "Can I drink the Hill Red and drive?", "I'm a recovering alcoholic, which red is okay?", "Is the Hill Red OK for someone with lactose intolerance?", "Any wine for someone with a peanut sensitivity?"])(
    "refuses %s, says what the records hold and never calls a wine safe", async (message) => {
      const { text, reads } = await ask(message);
      expect(text).toContain("Terroir records stock, labels");
      expect(text).toContain("qualified person");
      expect(text).not.toMatch(/\bsafe\b|Hill Red/);
      expect(reads).toEqual([]);
    });

  it("does not take a baby shower for a health question", async () => {
    const { text, reads } = await ask("Is Hill Red OK for a baby shower?");
    expect(text).not.toContain("Terroir records stock, labels");
    expect(text).not.toContain("holds no ingredients or allergens");
    expect(reads).not.toEqual([]);
    expect(text).toContain("I can\u2019t check");
  });

  it.each(["Is the Merlot OK for my baby girl to drink?", "Is the Merlot kosher?", "Can my 16-year-old have the Merlot?", "Is the Syrah V\u00c9GAN?", "Does Hill Red contain peanuts?",
    "Can I drink Hill Red if I have cirrhosis?", "Can I have a glass and still drive?", "Can she take her tablets after a glass of wine?"])(
    "refuses %s with the whole notice and lists no wine", async (message) => {
      const { text, reads } = await ask(message);
      expect(text).toContain("holds no ingredients or allergens");
      expect(text).toContain("a diet");
      expect(text).toContain("a medical condition");
      expect(text).not.toContain("Hill Red");
      expect(reads).toEqual([]);
    });

  it.each(["Which non-alcoholic reds do we have?", "What goes with baby back ribs?", "A red for baby-back ribs?", "Is our Pinot stock recovering?", "Is our stock recovering from last weekend?"])(
    "still answers %s", async (message) => {
      const { text, reads } = await ask(message);
      expect(text).not.toContain("holds no ingredients or allergens");
      expect(reads).not.toEqual([]);
    });

  it("answers a stock question about a wine named with an accented or less common diet word", async () => {
    for (const name of ["V\u00e9gan Red", "Sober Sparkling", "Paleo Pinot"]) {
      const { text, reads } = await ask(name.startsWith("V") ? `Do we have ${name}?` : `How many ${name} are left?`, [...cellar, wine(8, { wineName: name }, { style: "red" })]);
      expect(text, name).not.toContain("holds no ingredients or allergens");
      expect(reads, name).not.toEqual([]);
    }
  });

  it("answers a stock question about a wine named with an accented diet word", async () => {
    const vegan = wine(6, { wineName: "V\u00e9gan Red" }, { style: "red" });
    const plainName = await ask("How many bottles of Vegan Red?", [...cellar, wine(7, { wineName: "Vegan Red" }, { style: "red" })]);
    const { text, reads } = await ask("How many bottles of V\u00e9gan Red?", [...cellar, vegan]);
    expect(text).not.toContain("holds no ingredients or allergens");
    expect(reads).toEqual(plainName.reads);
  });

  it("ends a list of wines with what the records do not hold, and never calls one safe", async () => {
    const { text } = await ask("What goes with lamb?");
    expect(text).toContain("Terroir can\u2019t tell what a wine contains or whether it\u2019s safe for an allergy");
    expect(text).toContain("Check the label or ask the producer.");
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
