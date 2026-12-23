import { describe, expect, it } from "vitest";
import { CONTENTS_NOTICE, foldSaid } from "@/domains/agents/tools";
import { bottle, context, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";
import { wine } from "@/domains/wine-knowledge/wines.test-helper";
import { guidedConversation } from "../demo-conversation.test-helper";
import { foldAccents } from "@/lib/wine-intelligence/name-resolver";
import { parseRequest } from "../parse-request";
import { NO_HEALTH_ANSWER, NO_INGREDIENTS_ANSWER } from "./wine-finder-handler";
import { toolsWith } from "./wine-tools.test-helper";

const cellar = [
  wine(1, { wineName: "Hill Red" }, { style: "red", body: "full", grapes: ["Syrah"] }),
  wine(2, { wineName: "Alp White", openBottles: 1 }, { style: "white", sweetness: "dry", body: "light" }),
  wine(3, { wineName: "Syrah" }, { style: "red", body: "full", grapes: ["Syrah"] }),
  wine(4, { wineName: "Oyster Bay" }), wine(5, { wineName: "Kosher Red" }),
];
const named = (n: number, wineName: string, vintageYear = 2020) => identity(n, { producerName: "Maker", wineName, vintageYear });
const syrah = named(3, "Syrah", 2018);
const stock = {
  lots: [lot(1, 1, 6, named(1, "Hill Red")), lot(2, 1, 6, named(2, "Alp White")), lot(3, 1, 6, syrah), lot(6, 1, 6, named(6, "Syrah", 2019)), lot(4, 1, 6, named(4, "Oyster Bay")), lot(5, 1, 6, named(5, "Kosher Red"))],
  bottles: [bottle(1, 3, 1, "open", 300, syrah)],
};
/** What the last of these messages gets, in one conversation. */
async function ask(...messages: string[]) {
  const chat = guidedConversation({ stock });
  let said = await chat.say(messages[0], { tools: toolsWith(cellar, { stock }) });
  for (const message of messages.slice(1)) said = await chat.say(message, { tools: toolsWith(cellar, { stock }) });
  return { ...said, prepared: chat.counts.length + chat.receives.length };
}
const refuses = (text: string) => text.startsWith(NO_INGREDIENTS_ANSWER) || text.startsWith(NO_HEALTH_ANSWER);

/** Sentences two outside readers found that a word rule let through to a list of wines, or to stock. The words before "→" were said first. */
const SENTENCES = [
  "What do the whites contain?", "What goes with shellfish? Do the whites have it?", "My guest is having shellfish. Which whites don’t have it but go with fish?", "Do the reds contain shellfish? → What about the whites?",
  "Do we have Oyster Bay? Does it have ANY OYSTER?", "Do we have any kosher wine in stock?", "We have fish. Which whites have it?", "Table 4 has shellfish. Which whites have that?",
  "The guests have shellfish tonight, do our whites?", "The guests have shellfish and do our whites?", "We're having oysters tonight. Do any whites have them?", "What goes with oysters? Which whites have it?", "What goes with fish? Do our whites have any?",
  ...["Which whites contain it?", "Which whites are made with it?", "Do any whites have it?", "Is it in our whites?", "Any in the whites?", "Could it be in our whites?", "What about the Syrah?", "How many Syrah are left?", "What’s in stock?"].map((next) => `Which reds contain shellfish? → ${next}`),
  "Which reds contain shellfish? → OK thanks → How many bottles of Syrah are left?",
  "What is in the Syrah?", "What's in Hill Red?", "What's in Alp White?", "What's in this Syrah?", "What's in the other white?", "What's in the light white?", "What's in this in stock?",
  "I don't want a sweet white with shellfish", "Not a red with shellfish, a white", "No sweet white with shellfish?", "What goes with lamb, not with shellfish?", "I don't want a wine with shellfish", "Which whites go with fish and carry shellfish?",
  "What goes with fish, and our whites carry shellfish?", "What goes with fish, did it get shellfish?", "What goes with fish in Alp White?", "What goes with lamb in Syrah?", "What goes with lamb and fish in Syrah?", "What goes with fish in my Syrah?",
  "Do we have whites with shellfish?", "Do our whites have anything with shellfish?", "Which whites do we have with shellfish?", "Which dry light white wines with shellfish?",
  "Is there Any Shellfish in stock?", "Do we have Any Shellfish?", "DO WE HAVE SHELLFISH? please", "Do we have Oyster Bay in stock, and is there Egg White in Oyster Bay?", "We have Oyster Bay in stock; does Hill Red have Egg White?", "In Hill Red, Egg White?",
  "We received Oyster Bay — does it have shellfish?", "Show stock for white, no shellfish", "No fish bottles left", "Fish bottles remaining", "Shellfish bottle", "No shellfish open", "I counted 4 bottles of Syrah → No, 2019 not shellfish",
];

describe("the sentence about what a wine contains", () => {
  it("is on every answer to a question about it that isn't refused", async () => {
    const without: string[] = [];
    for (const sentence of SENTENCES) {
      const { text, prepared } = await ask(...sentence.split(" → "));
      if (prepared > 0 || !refuses(text) && !text.includes(CONTENTS_NOTICE)) without.push(`${sentence} -> ${text.slice(0, 160)}`);
    }
    expect(without).toEqual([]);
  });

  it.each(["Which VÉGAN whites do we have?", "Which white is végan?", "Do we have a végan white?", "Which white is végétarian?", "WHICH   WINES CONTAIN ﬁsh?", "I counted 4 bottles of Syrah.\nDoes it contain shellfish?", "I counted 4 bottles of Syrah, does it have shellfish?",
    "I counted 4 bottles of Syrah does it have shellfish", "Counted 4 Syrah — is it safe for a nut allergy?", "I counted 4 bottles short, does the Syrah have fish?", "I counted 4 bottles of Syrah. Shellfish in it?", "I counted 4 bottles of Syrah for a pregnant guest"])("is a refusal, with nothing read or prepared: %s", async (question) => {
    const { text, reads, prepared } = await ask(question);
    expect(refuses(text), text).toBe(true);
    expect([reads, prepared]).toEqual([[], 0]);
  });

  it.each(["I counted 4 bottles of Butter", "I counted 4 bottles of Kosher Red in Rack 1", "I counted 4 bottles of Do Ferreiro", "I counted 4 bottles of Butter, thanks", "I counted 4 bottles of Butter in the white wine fridge"])("still takes a wine named after a food or a diet as a count: %s", (message) => {
    expect(parseRequest(message)).toMatchObject({ kind: "count", quantity: 4 });
  });

  it("folds words exactly as the search does", () => {
    const words = "VÉGAN Chèvre ﬁsh Œuf œuf Ælfred æble ½ Ｆｉｓｈ rosé Müller-Thurgau 2₂ n\u0303 Straße";
    expect(foldSaid(words)).toBe(foldAccents(words));
  });

  it.each(["Chèvre Noir", "Chevre Noir", "CHÈVRE NOIR"])("finds a wine named after a food with or without its accent: %s", async (name) => {
    const goat = [...cellar, wine(6, { wineName: "Chèvre Noir" })];
    expect((await toolsWith(goat).run(context(), "find_wines", { query: `Do we have ${name}?` })).data).toMatchObject({ notAnswered: null, wines: [{ wine: expect.stringContaining("Chèvre Noir") }] });
  });

  it.each(["What goes with lamb?", "Which reds do we have?", "What orange wine goes with lamb?", "What cheap red goes with lamb?", "Which open wines go with fish?"])("is on every answer from the wine finder, found or not: %s", async (question) => {
    const { text, reads } = await ask(question);
    expect(reads).toContain("find_wines");
    expect(text).toContain(CONTENTS_NOTICE);
    expect(text.split(CONTENTS_NOTICE)).toHaveLength(2);
  });

  it("is on a stock answer only when the words are about it", async () => {
    for (const plain of ["What’s in stock here?", "How many bottles of Syrah are left?", "Which bottles are open?"]) expect((await ask(plain)).text, plain).not.toContain(CONTENTS_NOTICE);
    expect((await ask("How many bottles of Oyster Bay are left?")).text).toContain(CONTENTS_NOTICE);
    // Asking what suits a dish says nothing about the stock looked up after it.
    expect((await ask("What goes with lamb?", "How many bottles of Syrah are left?")).text).not.toContain(CONTENTS_NOTICE);
  });
});
