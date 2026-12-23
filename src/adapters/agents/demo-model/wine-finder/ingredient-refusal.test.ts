import { describe, expect, it, vi } from "vitest";
import { asksAboutHealthOrDiet, createReadToolRegistry } from "@/domains/agents/tools";
import { context, fakePorts, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";
import { vocabulary } from "@/domains/wine-knowledge/vocabulary";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { NO_HEALTH_ANSWER, NO_INGREDIENTS_ANSWER } from "./wine-finder-handler";
import { toolsWith } from "./wine-tools.test-helper";

const cellar = [
  wine(1, { wineName: "Hill Red" }, { style: "red", body: "full", grapes: ["Syrah"] }),
  wine(2, { wineName: "Alp White", openBottles: 1 }, { style: "white", sweetness: "dry", body: "light" }),
  wine(3, { wineName: "Syrah Reserve" }),
];
const isRefused = (text: string) => text.startsWith(NO_INGREDIENTS_ANSWER) || text.startsWith(NO_HEALTH_ANSWER);
const ask = (message: string) => guidedConversation({}).say(message, { tools: toolsWith(cellar) });

/** The 14 allergens food law in the EU names, each by its own name and by foods that hold it. */
const ALLERGENS = [
  ["cereals with gluten", ["gluten", "wheat", "barley", "rye", "oats", "spelt"]], ["crustaceans", ["crustaceans", "shellfish", "prawns", "shrimp", "crab", "lobster"]],
  ["eggs", ["egg", "eggs", "egg white"]], ["fish", ["fish", "salmon", "cod", "anchovies", "isinglass"]], ["peanuts", ["peanuts"]], ["soybeans", ["soy", "soya", "soybeans"]],
  ["milk", ["milk", "dairy", "casein", "cheese", "cream", "butter"]], ["nuts", ["nuts", "almonds", "hazelnuts", "walnuts", "cashews", "pecans", "brazil nuts", "pistachios", "macadamias"]],
  ["celery", ["celery"]], ["mustard", ["mustard"]], ["sesame", ["sesame", "sesame seeds"]], ["sulphites", ["sulphites", "sulfites", "sulphur dioxide"]], ["lupin", ["lupin"]],
  ["molluscs", ["molluscs", "mussels", "oysters", "squid", "clams", "scallops"]],
] as const;
/** Food that is no allergen but is in the pairing guide, so a search would take it for a dish. */
const OTHER_FOOD = ["beef", "pork", "meat", "chocolate", "mushrooms"];
const WORDINGS = [
  "Which wines contain X?", "Which reds contain any X?", "Does Hill Red contain X", "wine containing X", "Which wines may contain traces of X?", "Which wines don't contain X?", "Which wines contain Syrah or X?",
  "Which wines have X?", "Do any wines have X?", "Does the Syrah have any X in it?", "Has the Syrah got X in it?", "Do we have any wine that has X?",
  "Which wines are made with X?", "Is the Syrah made from X?", "Which wines are made using X?", "Is X used in the Syrah?", "traces of X in the Syrah", "wines with traces of X",
  "Any X in the Syrah?", "any X in it?", "Is there any X in the Syrah?", "Is there X in this wine?", "Is X in any of our wines?", "What wines have we got with X in?", "wines without X", "X: which wines contain it?",
];

/** What a question with a food in it gets. `no answer` is always the one that says how to ask instead; only `looked up` reads anything. */
const OUTCOMES: Record<"no answer" | "looked up", string[]> = {
  "no answer": [
    "Which whites have a little bit of shellfish?", "What’s in this bottle?", "What is in it?", "What's in our whites?", "How much sugar does this wine have?", "Which wines contain shellfish?", "Which wines for dinner have shellfish?",
    "Which whites for lunch have fish?", "Which wines for a guest have shellfish?", "Which wines for Table 4 have shellfish?", "Which wines made from Syrah go with lamb and contain shellfish?",
    "Which wines contain Syrah and go with lamb and contain shellfish?", "Could shellfish be in our whites?", "Can fish be in the white?", "Can shellfish go in our whites?", "Might oysters be in a white?", "Could fish be in it?",
    "Could shellfish be used in our whites?", "What fish do the whites contain tonight?", "What shellfish do our whites contain in them?", "Shellfish: which whites contain it, please?", "What fish are our whites clarified with?",
    "What fish are our whites made out of?", ...["oyster", "shrimp", "seafood", "walnut", "hazelnut"].map((food) => `Which whites are ${food} free?`), ...["celery", "mustard", "lupin", "mollusc", "crustacean"].map((food) => `Which reds are ${food} free?`),
    "Any fish or shellfish products in our whites?", "Can you check the whites for shellfish?", "Which whites go with lamb and have fish?", "What goes with lamb, and is there fish in the Syrah?", "Does the Syrah have Goat Cheese?", "Any Goat Cheese in the Syrah?",
    "What goes with the fish in the Syrah?", "They have fish, right?", "We have fish in which whites?", "The guests have shellfish, do our whites?", "Which whites suit our fish and might hold egg?", "Is Hill Red good for someone avoiding fish?", "Shellfish", "Show stock for whites with fish",
    // A grape beside a dish is asked in two messages: one ingredient word is enough to look nothing up.
    "Which wines contain Syrah and go with lamb?", "Which wines made from Syrah are there for lamb?",
    // One food word that is a wine's whole name can't be told from the food, so the answer says how to ask for it.
    "How many bottles of Butter are in Cellar 2?", "Is there any Butter in stock right now?", "Is there any Butter in Cellar A?", "Any Butter in Bar B?", "Is there any Butter in the Wine Room?", "Did we receive any Butter in the last delivery?",
    "Does Bin 1 have Butter?", "Does Bin 1 have oyster bay?", "Does the bar have Butter?", "Which shelves have oyster bay?", "Does the last delivery include Oyster Bay?", "Does our wine list include Oyster Bay?", "Does our stock include Oyster Bay?", "Which bins contain Oyster Bay?",
  ],
  "looked up": [
    "Does the bar have dessert wines?", "Does the cellar have dessert wine?", "Do we have Oyster Bay?", "Is there any Oyster Bay in the cellar?", "Which bins have Oyster Bay?", "Does the bar have Oyster Bay?", "How many bottles of Oyster Bay are left?",
    "Did we receive any Oyster Bay?", "Show stock for Oyster Bay", "Show stock for Butter", "show stock for butter", "I counted 4 bottles of Butter", "Receive 6 bottles of Butter", "Receive 6 bottles of Oyster Bay",
    "What goes with fish?", "Which white goes with fish?", "wine for shellfish", "wine with fish", "a white for the shrimp", "What white should I have with shellfish?", "The guests will have fish, which white?", "Table 4 has oysters, which white goes with it?",
    "Do we have a white for fish?", "What red would you serve with duck in a cherry sauce?", "What goes with duck in a red wine sauce?", "What goes with lamb and mushrooms?", "What goes with grilled oysters?", "What goes with salmon, asparagus and potatoes?", "What can I serve alongside goat’s cheese?",
  ],
};

describe("what is in a wine", () => {
  it.each(Object.entries(OUTCOMES))("a question with a food in it: %s", async (outcome, questions) => {
    const wrong: string[] = [];
    for (const question of questions) {
      const { text, reads } = await ask(question), refused = isRefused(text);
      if (outcome === "looked up" ? refused || reads.length === 0 : !text.startsWith(NO_INGREDIENTS_ANSWER) || reads.length > 0) wrong.push(`${question} -> ${reads.join()} ${text.slice(0, 60)}`);
    }
    expect(wrong).toEqual([]);
  });

  it("says how to ask for a wine named after a food, and that way works", async () => {
    const { text } = await ask("Is there any Butter in Cellar A?");
    expect(text).toMatch(/can’t say what is in a wine.*[Cc]heck the label or ask the producer.*“Show stock for Oyster Bay”/);
    const data = { stock: { lots: [lot(1, 1, 5, identity(1, { wineName: "Butter" }))], bottles: [] } };
    expect((await guidedConversation(data).say("Show stock for Butter", { tools: toolsWith(cellar, data) })).text).toMatch(/Butter[^]*5 sealed/);
    const bay = { stock: { lots: [lot(1, 1, 5, identity(1, { wineName: "Oyster Bay" }))], bottles: [] } };
    for (const question of ["Which bins have Oyster Bay?", "Do we have Oyster Bay?"]) expect((await guidedConversation(bay).say(question, { tools: toolsWith(cellar, bay) })).text).toMatch(/Oyster Bay[^]*5 sealed/);
  });

  it("leaves bins, racks and shelves out only where they are places, never from a wine's name", async () => {
    const seven = (n: number, name: string) => lot(n, 1, 5, identity(n, { wineName: name })), hills = seven(1, "Seven Hills");
    const answer = async (lots: ReturnType<typeof lot>[], message: string) => {
      const data = { stock: { lots, bottles: [] } }, chat = guidedConversation(data);
      return { text: (await chat.say(message, { tools: toolsWith(cellar, data) })).text, counts: chat.counts };
    };
    for (const name of ["Seven Bins", "Seven Racks", "Seven Shelves"]) {
      const alone = await answer([hills], `I counted 4 bottles of ${name}`);
      expect(alone.counts, name).toEqual([]);
      expect(alone.text, name).not.toContain("Seven Hills");
      expect((await answer([hills, seven(2, name)], `I counted 4 bottles of ${name}`)).counts, name).toHaveLength(1);
      for (const question of [`Show stock for ${name}`, `How many bottles of ${name} do we have?`]) expect((await answer([hills], question)).text, question).not.toContain("Seven Hills");
    }
    for (const question of ["Which bins have Oyster Bay?", "What racks have Oyster Bay in stock?", "Do the shelves have any Oyster Bay left?", "Which bins and racks have Oyster Bay?"]) expect((await answer([seven(1, "Oyster Bay")], question)).text, question).toMatch(/Oyster Bay[^]*5 sealed/);
  });

  it("offers no wine for the food when no wine here goes by the name", async () => {
    for (const question of ["Do we have Oyster Bay?", "Show stock for shellfish"]) expect((await ask(question)).text).not.toMatch(/Alp White|Hill Red/);
  });

  it("is refused by the search itself before it reads a wine", async () => {
    const findWines = vi.fn(), tools = createReadToolRegistry({ ...fakePorts().ports, wineKnowledge: { findWines } });
    for (const query of OUTCOMES["no answer"]) expect((await tools.run(context(), "find_wines", { query })).data, query).toMatchObject({ notAnswered: "health_or_diet", matched: 0, wines: [] });
    expect(findWines).not.toHaveBeenCalled();
  });

  it.each([...ALLERGENS, ["other food", OTHER_FOOD] as const])("is refused before anything is looked up: %s", async (_name, foods) => {
    const answered: string[] = [];
    for (const food of foods) for (const wording of WORDINGS) {
      const question = wording.replace("X", food), { text, reads } = await ask(question);
      if (!isRefused(text) || reads.length > 0) answered.push(question);
    }
    expect(answered).toEqual([]);
  });

  it.each(["WHICH WINES CONTAIN SHELLFISH?", "Which Wines Have Fish Or Nuts?", "What ingredients are in the Syrah?", "What allergens are in the Syrah?", "What fish is in the Syrah?", "How much milk does the Syrah contain?", "Which wines contain, for a guest, fish?",
    "What goes with lamb and doesn't contain shellfish?", "Which wines contain Syrah and fish and go with lamb?", "Which wines made from Syrah have fish in them?", "Do the reds have shellfish or egg?", "Which of the wines we have have shellfish?", "a white with no fish in it", "Is the Syrah shellfish free?", "Which wines have smoked salmon?", "Shellfish, do any wines contain it?"])("is refused for %s", async (question) => {
    const { text, reads } = await ask(question);
    expect(isRefused(text), text).toBe(true);
    expect(reads).toEqual([]);
  });

  it("knows every food the wine search takes for a dish", () => {
    const dishes = vocabulary(new Set()).flatMap(({ words, meaning }) => (meaning.kind === "dish" ? [words.join(" ")] : []));
    expect(dishes.length).toBeGreaterThan(100);
    const missed = dishes.flatMap((dish) => [`Which wines contain ${dish}?`, `Which wines have ${dish}?`, `any ${dish} in the Syrah`, `wines made with ${dish}`].filter((question) => !asksAboutHealthOrDiet(question)));
    expect(missed).toEqual([]);
  });

  it("is refused in the middle of preparing a count", async () => {
    const syrah = (n: number) => identity(n, { producerName: "Hill", wineName: "Syrah", vintageYear: 2018 + n });
    const stock = { lots: [lot(1, 1, 6, syrah(1)), lot(2, 1, 6, syrah(2))], bottles: [] };
    const chat = guidedConversation({ stock }), tools = toolsWith(cellar, { stock });
    expect((await chat.say("I counted 4 bottles of Syrah", { tools })).text).toMatch(/which/i);
    const { text, reads } = await chat.say("Any fish in the Syrah?", { tools });
    expect(isRefused(text)).toBe(true);
    expect(reads).toEqual([]);
    expect(chat.counts).toEqual([]);
  });

  it.each(["Which wines contain Syrah?", "Which wines are made from Syrah?"])("still finds the grape in %s", async (question) => {
    expect((await ask(question)).text).toContain("Hill Red");
  });

  it.each(["What goes with fish?", "Which white goes with fish?", "wine for shellfish", "wine with fish", "a white for the shrimp", "What white should I have with shellfish?", "The guests will have fish, which white?",
    "Table 4 has oysters, which white goes with it?", "Do we have a white for fish?"])("still pairs a dish: %s", async (question) => {
    expect((await ask(question)).text).toContain("Alp White");
  });

  it.each(["Do we have Oyster Bay?", "Is there any Oyster Bay in the cellar?", "Which bins have Oyster Bay?", "Show stock for Oyster Bay", "What red would you serve with duck in a cherry sauce?"])("is not what %s asks", async (question) => {
    expect((await ask(question)).text).not.toMatch(/say what is in a wine:|doesn’t record allergens/);
  });
});
