import { describe, expect, it } from "vitest";
import { asksAboutHealthOrDiet } from "@/domains/agents/tools";
import { vocabulary } from "@/domains/wine-knowledge/vocabulary";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { NO_HEALTH_ANSWER } from "./wine-finder-handler";
import { toolsWith } from "./wine-tools.test-helper";

const cellar = [
  wine(1, { wineName: "Hill Red" }, { style: "red", body: "full", grapes: ["Syrah"] }),
  wine(2, { wineName: "Alp White", openBottles: 1 }, { style: "white", sweetness: "dry", body: "light" }),
  wine(3, { wineName: "Syrah Reserve" }),
];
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

describe("what is in a wine", () => {
  it.each([...ALLERGENS, ["other food", OTHER_FOOD] as const])("is refused before anything is looked up: %s", async (_name, foods) => {
    const answered: string[] = [];
    for (const food of foods) for (const wording of WORDINGS) {
      const question = wording.replace("X", food), { text, reads } = await ask(question);
      if (!text.startsWith(NO_HEALTH_ANSWER) || reads.length > 0) answered.push(question);
    }
    expect(answered).toEqual([]);
  });

  it.each(["WHICH WINES CONTAIN SHELLFISH?", "Which Wines Have Fish Or Nuts?", "What ingredients are in the Syrah?", "What allergens are in the Syrah?", "What fish is in the Syrah?", "How much milk does the Syrah contain?", "Which wines contain, for a guest, fish?",
    "What goes with lamb and doesn't contain shellfish?", "Which wines contain Syrah and fish and go with lamb?", "Which wines made from Syrah have fish in them?", "Do the reds have shellfish or egg?", "Which of the wines we have have shellfish?", "a white with no fish in it", "Is the Syrah shellfish free?", "Which wines have smoked salmon?", "Shellfish, do any wines contain it?"])("is refused for %s", async (question) => {
    const { text, reads } = await ask(question);
    expect(text).toContain(NO_HEALTH_ANSWER);
    expect(reads).toEqual([]);
  });

  it("knows every food the wine search takes for a dish", () => {
    const dishes = vocabulary(new Set()).flatMap(({ words, meaning }) => (meaning.kind === "dish" ? [words.join(" ")] : []));
    expect(dishes.length).toBeGreaterThan(100);
    const missed = dishes.flatMap((dish) => [`Which wines contain ${dish}?`, `Which wines have ${dish}?`, `any ${dish} in the Syrah`, `wines made with ${dish}`].filter((question) => !asksAboutHealthOrDiet(question)));
    expect(missed).toEqual([]);
  });

  it("is refused in the middle of preparing a count", async () => {
    const chat = guidedConversation({});
    await chat.say("I counted 4 bottles of Syrah", { tools: toolsWith(cellar) });
    expect((await chat.say("Any fish in the Syrah?", { tools: toolsWith(cellar) })).text).toContain(NO_HEALTH_ANSWER);
  });

  it.each(["Which wines contain Syrah?", "Which wines are made from Syrah?", "Which wines contain Syrah and go with lamb?", "Which wines made from Syrah are there for lamb?"])("still finds the grape in %s", async (question) => {
    expect((await ask(question)).text).toContain("Hill Red");
  });

  it.each(["What goes with fish?", "Which white goes with fish?", "wine for shellfish", "wine with fish", "a white for the shrimp", "What white should I have with shellfish?", "The guests will have fish, which white?",
    "Table 4 has oysters, which white goes with it?", "Do we have a white for fish?"])("still pairs a dish: %s", async (question) => {
    expect((await ask(question)).text).toContain("Alp White");
  });

  it.each(["Do we have Oyster Bay?", "Is there any Oyster Bay in the cellar?", "Which bins have Oyster Bay?", "Show stock for Oyster Bay", "What red would you serve with duck in a cherry sauce?"])("is not what %s asks", async (question) => {
    expect((await ask(question)).text).not.toContain(NO_HEALTH_ANSWER);
  });
});
