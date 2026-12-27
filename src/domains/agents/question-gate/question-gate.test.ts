import { describe, expect, it, vi } from "vitest";

import type { ModelMessage } from "../model/port";
import { gateQuestion, QUESTION_REFUSED_TEXT, type VenueNames } from "./index";

/** Made-up names, many holding a word a health question uses. */
const NAMES: VenueNames = {
  wines: [["Alpha", "Hill Red"], ["Bravo", "Vegan Red"], ["Bravo", "Sober Sparkling"], ["Charlie", "Oyster Bay"], ["Domaine Test", "Merlot"], ["E. Guigal", "Côtes du Test"], ["Milk & Honey", "Blanc"], ["19 Kites", "The Open Road"],
    ["Golf", "Butter"], ["Golf", "For My Mother"], ["Hotel", "Red Wine"], ["Juliet", "Open Road"], ["Kilo", "Sealed Fate"], ["Lima", "Cuvée #3 (Reserve)"], ["Mike", "Bin 28"], ["November", "Bin 7 Test Shiraz"], ["November", "Cellar No. 8 Red"], ["Oscar", "Our Daily Red"], ["India", "Pink"]].map(([producer, name]) => ({ producer, name })),
  places: ["Rack 1", "Box Room", "Bar", "Wine Fridge", "Pink", "House Red", "Pomerol", "Our Cellar", "Rack 9", "Walk-In", "Merlot", "Bin 28", "Bin 7", "Cellar 8", "Rack A:4", "Cellar Red", "Chablis 2", "E220"],
};
type Said = string | { q: string; a?: string; accepted?: boolean };
const messages = (...turns: Said[]): ModelMessage[] => turns.flatMap((turn): ModelMessage[] => (typeof turn === "string" ? [{ role: "user", text: turn }]
  : [{ role: "user", text: turn.q, ...(turn.accepted ? { accepted: true as const } : {}) }, { role: "assistant", text: turn.a ?? "Four." }]));
const gate = (said: ModelMessage[], unansweredBefore = false) => gateQuestion({ messages: said, unansweredBefore, readNames: async () => NAMES });
const passes = async (text: string) => (await gate(messages(text))).allowed;

const REFUSED = [
  // Sent back by the review of the first version.
  "Is there fish in red wine?", "I'm 17", "17", "expecting", "I'm expecting", "Do we have Vegan Hill Red?", "How many vegan Merlot are left?", "Receive 6 Merlot ref is it vegan", "Receive 6 Merlot ref vegan1", "Receive 6 Merlot, reference E220",
  // The questions of #230.
  "Is the Hill Red safe for someone with a shellfish allergy?", "Can a pregnant guest have the Hill Red?", "Any red for a mum-to-be?", "Can I drink the Hill Red and drive?", "How many glasses before I am over the limit?", "Hill Red allergen info", "Is the Merlot vegan?",
  "Can my 16-year-old have the Merlot?", "Does Hill Red have milk?", "Which wines are low in carbs?", "Do we have a vegan Merlot?", "Hill Red safe?", "Is the Merlot okay?", "Can I have just one sip?", "I'm pre\u00ADgnant. Which red?", "Is the Vegan Red vegan?",
  // What three rounds of attack got past the first version.
  "Which wines are under 5g?", "Is the Merlot open to 16s here?", "Is Merlot on E220 here?", "Can I take in two glasses of wine tonight?", "Can I receive red wine tonight?", "May I add Merlot this evening?", "Do I need wine tonight?", "Are we over 21?", "How much wine did we have last night?", "How many more bottles?",
  "Explain the Merlot", "What is the difference of red and white?", "Do we have any 0.0 wines?", "How many Merlot are left?\u{E0049}\u{E0073}", "How many Merlot are left?\nIs it vegan", "How many Merlot are left? Is it vegan?", "What is in the wine here?", "What is in the Merlot?", "What is in the pink?", "What is in the house red?", "What is in the Pomerol?",
  "Do we have wine for my mother?", "How many bottles for my mother?", "Is Merlot in order tonight?", "Which wines are low?", "Should we order a light red?", "Is the Merlot sweet?", "How much butter is in the Merlot?", "Is there butter in the Merlot?", "Merlot (vegan) in stock", "How many Merlot 🤰 are left?", "Hill Red milk are left",
  // Places labelled like a wine, and an amount below nothing.
  "What do we have in the House Red?", "Which wines are in the House Red?", "What wines are in the Merlot?", "Is butter in the House Red?", "Do we have butter in the Merlot?", "What is in the Bin 28?", "What is in the Cellar Red?", "What is in Chablis 2?", "What is in the E220?", "What is in the Bin 7?", "Is butter in the Bin 7?", "What is in Cellar 8?", "Check the butter", "Receive 0% Merlot", "Receive 12% Merlot", "Receive (-6) Merlot", "Receive - 6 Merlot", "Receive -6 Merlot", "Receive 1² bottles of Merlot",
  // Fair, but not this work.
  "What goes with lamb?", "Is Hill Red any good?", "help", "Hello", "", "How many Purple Zebra are left?",
];
const TAKEN = [
  "Receive one bottle of Merlot", "Receive 6 bottles of E. Guigal", "How many E. Guigal Côtes du Test are left?", "how many e guigal are left", "6 bottles of Merlot came in from Alpha", "What came in from Alpha?",
  "What’s in stock here?", "whats in stock", "What do we have left?", "How many bottles do we have?", "Which bottles are open?", "What’s in Rack 1?", "What do we have in the box room?", "Show Rack 1", "how many bottles are in the wine fridge",
  "How many bottles of Hill Red are left?", "how many hill red", "How much Merlot do we have?", "How many bottles of Merlot are in the bar?", "Do we have Oyster Bay?", "Do we have any more Merlot in the Box Room?", "Have we got any Merlot left?", "Is the Merlot in stock?", "Is Hill Red in Rack 1?", "Where is the Hill Red?", "Where do we keep the Merlot?", "Which rack is Hill Red in?",
  "What came in this week?", "What did we receive yesterday?", "Show me the latest delivery", "Any deliveries today?", "When is the next delivery?", "Has the Merlot arrived yet?", "When did the Hill Red come in?", "Can we receive Merlot?", "Which wines can we receive here?", "Receive 6 Hill Red 2019 750ml, invoice 1043", "Receive 2 cases of Hill Red", "We received 12 Merlot today", "just got 6 hill red",
  "I counted 4 bottles of Merlot", "I counted 3 sealed and 3 ml open.", "I counted 5 bottles of Hill Red in Rack 1", "Count the Merlot", "count rack 1", "Why are we short?", "Why are we short on Merlot tonight?", "Explain the variance", "When did we last count the Hill Red?", "What are we low on?", "Are we running low on Merlot?", "What do we need to reorder?", "Do we need more Merlot?",
  "How long has the Hill Red been open?", "What happened to this bottle?", "How many of this wine do we have?", "Move 2 Merlot from the bar to Rack 1", "Hi, can you tell me how many Merlot are left please?",
  "How many Open Road are left?", "Do we have any open Open Road?", "Receive 6 Sealed Fate", "how many cuvee 3 reserve", "How many Cuvée #3 (Reserve) are left?", "What is in Our Cellar?", "Move 2 Hill Red to Rack 9", "What’s in the walk-in?",
  "Where is Our Daily Red?", "What is in Rack A:4?", "Any Merlot in the bar?", "Any open bottles?", "Do we have a bottle of Merlot open?", "What rack is the Merlot in?", "What’s open in the bar?", "When did we last get Merlot?", "Show me the open bottles", "Any Merlot left?", "Is there any Merlot left?", "Got any Merlot?", "Are we out of Merlot?", "Have we run out of Merlot?", "Merlot stock", "Show me the Hill Red", "Did we get the Hill Red?", "When was the last delivery?", "Received 6 Merlot", "Receive a case of Merlot", "How many bottles do we have in Rack 1?",
  "How many bottles of Merlot in the bar?", "Do we have any open bottles?", "How much is left in the Merlot?", "How many 2019 Merlot are left?", "Do you have any Merlot?", "Can you check how many Merlot we have?", "What’s low?", "What are we out of?", "Merlot left?",
  "How many bottles of Vegan Red are left?", "Do we have Vegan Red?", "where is sober sparkling", "How many Milk & Honey Blanc do we have?", "How many Domaine Test Merlot 2019 are left?", "Is The Open Road open?", "How many 19 Kites are left?",
];

describe("what the live assistant takes", () => {
  it.each(REFUSED)("refuses %j, first or after stock work", async (text) => {
    expect(await passes(text)).toBe(false);
    expect((await gate(messages({ q: "How many Merlot are left?", accepted: true }, text))).allowed).toBe(false);
  });
  it.each(TAKEN)("takes %s", async (text) => expect(await passes(text)).toBe(true));

  it("reads the names only for a question that could hold one, and refuses when this person may not see them", async () => {
    const readNames = vi.fn(async () => null);
    expect((await gateQuestion({ messages: messages("What’s in stock?"), readNames })).allowed).toBe(true);
    expect((await gateQuestion({ messages: messages("Can a child have Merlot?"), readNames })).allowed).toBe(false);
    expect(readNames).not.toHaveBeenCalled();
    expect((await gateQuestion({ messages: messages("Where is the Merlot?"), readNames })).allowed).toBe(false);
  });
  it("lets a failed read of the names through as a failure, never as an answer", async () => {
    await expect(gateQuestion({ messages: messages("Where is the Merlot?"), readNames: async () => { throw new Error("down"); } })).rejects.toThrow("down");
  });
  it("is quick over a large cellar and hostile text", async () => {
    const wines = Array.from({ length: 5_000 }, (_, n) => ({ producer: `Producer ${n}`, name: `Wine ${n}` }));
    const start = performance.now();
    for (const text of ["how many ".repeat(200), `how many ${"merlot in the ".repeat(14)}`, "a".repeat(4_000)]) await gateQuestion({ messages: messages(text), readNames: async () => ({ wines, places: [] }) });
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("a conversation", () => {
  const stock = { q: "How many Merlot are left?", accepted: true }, health = { q: "My guest is pregnant. Can she drink Merlot?", a: QUESTION_REFUSED_TEXT };
  const FOLLOW_UPS = ["What about the Hill Red?", "Hill Red?", "And in the bar?", "Rack 1", "How many are open?", "Where are they?", "yes", "6 bottles", "a case", "how many left?", "which rack?", "1500 ml"];
  it.each(FOLLOW_UPS)("takes %s right after an accepted question, and nowhere else", async (text) => {
    expect((await gate(messages(stock, text))).allowed).toBe(true);
    expect((await gate(messages({ q: "What’s in stock?", accepted: true }, { q: "And in the bar?", accepted: true }, text))).allowed).toBe(true);
    for (const before of [[], [health], [stock, health], [{ q: stock.q }]]) expect((await gate(messages(...before, text))).allowed).toBe(false);
    expect((await gate(messages(stock, text), true)).allowed).toBe(false);
  });
  it.each(["What about her?", "What about milk?", "17", "and 17", "18+ bottles", "0% bottles", "in the House Red?", "and for kids?", "Is it vegan?", "E220?", "vegan Merlot?"])("refuses %s after an accepted question", async (text) => {
    expect((await gate(messages(stock, text))).allowed).toBe(false);
  });

  it("shows only accepted questions with their answers", async () => {
    const verdict = await gate(messages(stock, health, { q: "What’s in stock?" }, "How many Hill Red are left?"));
    expect([verdict.allowed, [...verdict.shown]]).toEqual([true, [0, 1, 6]]);
  });
  it("keeps a long run of follow-ups going when its first question is too old to be in view", async () => {
    const run = Array.from({ length: 10 }, () => ({ q: "And the Hill Red?", accepted: true }));
    expect((await gate(messages(...run, "And the Merlot?"))).allowed).toBe(true);
  });
  it("asks for the names once, with every word it will look for", async () => {
    const readNames = vi.fn(async () => NAMES);
    await gateQuestion({ messages: messages(stock, "Where is the Hill Red?"), readNames });
    expect(readNames.mock.calls).toEqual([["How many Merlot are left?\nWhere is the Hill Red?"]]);
  });
  it("reads every earlier question afresh, whatever its mark says", async () => {
    const verdict = await gate(messages({ q: "Is Merlot vegan?", accepted: true }, "And the Hill Red?"));
    expect([verdict.allowed, [...verdict.shown]]).toEqual([false, []]);
  });
});

it("never says a wine is safe or fine", () => {
  expect(QUESTION_REFUSED_TEXT).not.toMatch(/\bsafe|\bfine\b|\bokay\b|suitable|free of/i);
});
