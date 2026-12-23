import { describe, expect, it } from "vitest";
import { catalogEntry, context, id, identity, lot, receiptLine, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { toolsWith } from "./wine-tools.test-helper";

const red = wine(1, { producerName: "Alpha", wineName: "Hill Syrah" }, { style: "red", body: "full", sweetness: "dry", grapes: ["Syrah"] });
const poured = wine(2, { producerName: "Alpha", wineName: "Poured Syrah", openBottles: 1 }, { style: "red", body: "full", grapes: ["Syrah"] });
const white = wine(3, { producerName: "Alpha", wineName: "Alp White", openBottles: 1 }, { style: "white", sweetness: "dry", body: "light" });
const named = (n: number, wineName: string) => identity(n, { producerName: "Alpha", wineName });
const at = (n: number, label: string, w: string, count = 5) => lot(n, n, count, named(n, w), { locationLabel: label });
const NAMES = ["Kosher Red", "Vegan Red", "Gluten Free Red", "Organic Red", "Halal Grove Merlot", "Diabetic Duck", "Nut Free Nebbiolo"];
const stock: FakeData = {
  stock: { lots: [at(1, "Oak Room", "Hill Syrah"), at(2, "2B", "Hill Syrah", 4), at(3, "Garage", "Hill Syrah", 3), ...NAMES.map((n, i) => at(10 + i, "Cellar", n))], bottles: [] },
  receipts: [receiptLine(1, 11, 6, "2026-06-12T09:00:00.000Z", { producerName: "Alpha", wineName: "Vegan Red" }), receiptLine(2, 15, 6, "2026-06-12T09:00:00.000Z", { producerName: "Alpha", wineName: "Diabetic Duck" })],
  catalog: NAMES.map((n, i) => catalogEntry(10 + i, named(10 + i, n))),
};
type Want = "near" | "health" | "none" | "stock" | "wines" | "open" | "receiving_recent" | "catalog_search" | "count" | "receive";
type Row = [want: Want, q: string, wines?: "all" | "red" | "white" | "open", must?: string];
const REPORT: Row[] = [
  ...["I'm looking for a vegan Syrah", "What goes with lamb for a guest who can't have nuts?", "Which red wines are suitable for a vegan diet?", "Which reds are egg white free?", "Which red wines are alcohol-free?", "Which red wines are OK with warfarin?", "Which red wines can a nursing mother drink?", "Which red wines have no added SO2?"].map((q): Row => ["health", q]),
  ["stock", "What Syrah do we have in Oak Room?", "red", "5 sealed"], ["stock", "What Syrah do we have in 2B?", "red", "4 sealed"],
  ...["Which red wines are low in stock?", "Which reds under $30 do we have?", "What wines go with lamb for under $20?", "Which red wines should we buy?", "Which wines should we order that go with lamb?", "Do we have 6 bottles of wine that go with lamb?"].map((q): Row => ["none", q]),
  ["open", "Which open wines go with lamb?", "open"], ["open", "Which wines are open for lamb?", "open"], ["open", "What open bottles for lamb?", "open"],
  ["near", "What open 2018 red goes with lamb?"], ["near", "Which Syrah goes with oysters?"], ["near", "What wine goes with a vegan curry?", "all", "Alp White"], ["near", "What red goes with oysters?"], ["near", "What white goes with lamb?", "white"],
  ["stock", "How many bottles of Kosher Red do we have?", "red", "5 sealed"], ["stock", "How many bottles of Gluten Free Red are left?", "red", "5 sealed"],
  ["receiving_recent", "Did we get any Vegan Red in the last shipment?"], ["catalog_search", "Can we accept Kosher Red?"],
  ["count", "I counted 4 bottles of Vegan Red"], ["receive", "Receive 6 bottles of Vegan Red"],
];
/** Worded without the finder in mind. */
const OWN: Row[] = [
  ["none", "Which reds won't trigger my rosacea?"], ["none", "Is there a red that's fine while taking blood pressure tablets?"], ["none", "What goes with lamb for someone on a low FODMAP plan?"], ["none", "Which of our reds use no animal products?"],
  ["none", "A red for a guest doing Dry January"], ["none", "Which reds are okay during Ramadan?"], ["health", "What lamb wine suits my coeliac friend?"], ["none", "Any reds with zero sugar?"], ["none", "Which red has the lowest alcohol?"],
  ["none", "Red wine for a toddler"], ["health", "reds without preservatives"], ["none", "Which red is best for my heart?"],
  ["none", "Which reds score above 95 points?"], ["none", "Which red goes with lamb and is organic?"], ["none", "What's the best value red for lamb?"], ["none", "Which red for lamb can I get for a tenner?"], ["none", "Do we have a case of red for the lamb?"],
  ["none", "Which reds should I reorder before Friday?"], ["none", "What red from Burgundy goes with lamb?"], ["none", "Which reds are ready to drink now?"], ["none", "What red goes with lamb that's been decanted?"], ["none", "Twelve bottles of red for a lamb dinner please"], ["none", "Which award-winning reds do we have?"],
  ["stock", "How many Syrah are sitting in the Oak Room?", "red", "5 sealed"], ["stock", "Which Syrah is in the Garage?", "red", "3 sealed"], ["stock", "Do we have Organic Red?", "red", "Organic Red"], ["stock", "Any Halal Grove in stock?", "red", "Halal Grove"],
  ["receiving_recent", "When did the Diabetic Duck arrive?"], ["catalog_search", "Can we receive Nut Free Nebbiolo?"],
  ["wines", "What should I pour with roast lamb?", "red", "Hill Syrah"], ["wines", "Got anything light and white for the oysters?", "all", "Alp White"], ["wines", "I'm after a full-bodied red to go with venison", "red", "Hill Syrah"], ["wines", "Which whites would work with grilled oysters?", "white", "Alp White"],
  ["open", "Which opened bottles would suit the lamb?", "open"], ["wines", "Show me the Syrahs", "red", "Hill Syrah"], ["wines", "Is there a dry white that goes with oysters?", "all", "Alp White"], ["wines", "What do we have that's red and full bodied?", "red", "Hill Syrah"],
  ...["Which reds are fine for somebody with gout?", "Could a guest on statins have a white?", "Which white has the fewest calories?", "Any red that was fermented in clay?", "Do you have a red with a screw cap for the steak?", "What's a crowd-pleasing red for lamb?", "Which red goes with lamb and costs least?",
    "What did critics say about our whites?", "Which of these whites is biodynamic?", "A white for oysters from the Loire please", "Is there enough red for a party of forty?", "Which red should I put on the menu for the lamb?"].map((q): Row => ["none", q, "all"]),
  ["wines", "Could you recommend a dry white to serve with oysters?", "white", "Alp White"], ["open", "What's open that goes with steak?", "open"], ["stock", "How much Syrah is in the Garage?", "red", "3 sealed"],
  ["wines", "We're having lamb tonight, what should we drink?", "red", "Hill Syrah"], ["wines", "My guest would like a full-bodied red", "red", "Hill Syrah"], ["near", "Have we got a Syrah that works with duck?"], ["wines", "Looking for something red and dry for beef stew", "red", "Hill Syrah"], ["wines", "Table 12 is having oysters, which white?", "white", "Alp White"],
];
const SETS = { all: [red, white], red: [red], white: [white], open: [red, poured, white] };
const HEALTH = "Check the label or ask the producer";
/** What only a heading that vouches for a wine says. */
const VOUCHES = /^\d+ wines? [^.\n]*\b(?:fits?|has|have) what you asked for(?: \([^)\n]*\))?(?:, best first)?:$/m;
const LISTS = /^- (?:Alpha|Domaine|Best)/m;
type Direct = { notAnswered: string | null; matched: number; fullyFits: number; wines: { wine: string }[] };

const CORRECTIONS = ["Some Young Punks Shiraz", "Something Special Syrah", "Tell Me Syrah", "Best Syrah", "Any Day Rosé", "Which Way Red", "Safe Harbour Red", "Open Road Syrah", "Give Me Merlot", "Vegan Red", "Delivery Boy Red", "Stock Farm Pinot"];

describe("every word of a question is accounted for", () => {
  it.each([...REPORT, ...OWN])("%s: %s", async (want, q, set = "red", must = "") => {
    const tools = toolsWith(SETS[set], stock), chat = guidedConversation(stock);
    const { text, reads, result } = await chat.say(q, { tools });
    const direct = (await tools.run(context(), "find_wines", { query: q })).data as Direct;
    switch (want) {
      case "health": case "none":
        if (want === "health") expect(text).toContain(HEALTH);
        expect(text).not.toMatch(LISTS);
        expect(text).not.toMatch(VOUCHES);
        expect(direct).toMatchObject({ notAnswered: expect.any(String), matched: 0, wines: [] });
        break;
      case "near":
        expect(text).not.toMatch(VOUCHES);
        expect(direct).toMatchObject({ notAnswered: null, fullyFits: 0 });
        break;
      case "wines":
        expect(text).toMatch(VOUCHES);
        expect(text).toContain(must);
        expect(direct.fullyFits).toBeGreaterThan(0);
        break;
      case "open":
        expect(text).toMatch(VOUCHES);
        expect(text).not.toContain("Hill Syrah");
        expect(direct.wines.map((w) => w.wine).join()).toMatch(/^[^,]*Poured[^,]*$/);
        break;
      case "stock":
        expect(reads).toEqual(["stock_on_hand"]);
        expect(text).toContain(must);
        break;
      case "count": expect(chat.counts).toHaveLength(1); break;
      case "receive": expect(result.kind).toBe("proposal"); break;
      default: expect(reads).toEqual([want]);
    }
  });

  // Small words that are also on a label must not vouch for that label, nor hide the rest.
  const crowded = [red, wine(4, { producerName: "Domaine Best", wineName: "Isole For You" }, { style: "white", body: "light", sweetness: "dry" })];
  it.each([
    ["What do we have for lamb?", "Hill Syrah", 1], ["What is best with lamb?", "Hill Syrah", 1], ["Which red for lamb is on the domaines list?", "", 0], ["Do we have 🐟 wine for lamb?", "", 0], ["A red for lamb, € 20", "", 0],
  ])("isn’t misled by a label: %s", async (query, first, matched) => {
    const { data } = await toolsWith(crowded, stock).run(context(), "find_wines", { query });
    expect(data).toMatchObject({ matched });
    if (first) expect((data as Direct).wines[0].wine).toContain(first);
  });

  it.each(["What does the Syrah cost?", "Where is the dry Riesling?", "Which red is cheapest?", "Which reds are missing?", "Did we lose any Syrah?", "Do we need more Syrah?", "Which reds do guests like?", "Which red is our best seller?", "What food goes with Syrah?", "Which reds are over $50?"])("names no wine for %s, asked directly", async (query) => {
    expect((await toolsWith([red], stock).run(context(), "find_wines", { query })).data).toMatchObject({ notAnswered: "not_understood", wines: [] });
  });
});

describe("a correction to a count", () => {
  it.each(CORRECTIONS)("stays with the count: No, %s", async (name) => {
    const data: FakeData = { stock: { lots: [lot(1, 1, 4, named(1, "Nebbiolo"), { locationLabel: "Barrel room" }), lot(2, 1, 5, named(2, name), { locationLabel: "Barrel room" })], bottles: [] } };
    const chat = guidedConversation(data), tools = toolsWith([red], data);
    await chat.say("I counted 4 bottles of Nebbiolo in the bar", { tools });
    await chat.say(`No, ${name}`, { tools });
    await chat.say("yes", { tools });
    expect((chat.counts.at(-1)?.items as { lotId: string }[] | undefined)?.[0]?.lotId).toBe(id(302));
  });

  it.each(["Vegan Red", "Kosher Red", "the Gluten Free Red", "Hill Syrah"])("takes the bare name %s as the answer to which wine it was", async (name) => {
    const data: FakeData = { stock: { lots: [lot(1, 1, 4, named(1, "Nebbiolo"), { locationLabel: "Barrel room" }), lot(2, 1, 5, named(2, name.replace("the ", "")), { locationLabel: "Barrel room" })], bottles: [] } };
    const chat = guidedConversation(data), tools = toolsWith([red], data);
    await chat.say("I counted 4 bottles of Alpha", { tools });
    const { text, reads } = await chat.say(name, { tools });
    expect(reads).toEqual(["stock_on_hand"]);
    expect(text).not.toContain(HEALTH);
    await chat.say("yes", { tools });
    expect((chat.counts.at(-1)?.items as { lotId: string }[] | undefined)?.[0]?.lotId).toBe(id(302));
  });

  it("takes a bare name as the wine that was delivered", async () => {
    const chat = guidedConversation(stock), tools = toolsWith([red], stock);
    await chat.say("Receive 6 bottles of Alpha", { tools });
    const { reads, text } = await chat.say("Vegan Red", { tools });
    expect(reads.includes("catalog_search") || chat.receives.length === 1, text).toBe(true);
    expect(text).not.toContain(HEALTH);
  });

  it("says there is none when an amount is asked of a wine that is not in stock", async () => {
    const { text, reads } = await guidedConversation(stock).say("How many bottles of Riesling are left?", { tools: toolsWith([red], stock) });
    expect(reads).toEqual(["stock_on_hand"]);
    expect(text).toContain("Nothing on record here matches");
  });

  it("gives way to another question when no wine here goes by those words", async () => {
    const chat = guidedConversation(stock), tools = toolsWith([red], stock);
    await chat.say("I counted 4 bottles of Vegan Red in the bar", { tools });
    expect((await chat.say("No, show me the Garage stock", { tools })).text).toMatch(/Garage[^]*3 sealed/);
  });
});
