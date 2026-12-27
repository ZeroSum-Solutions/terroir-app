import { describe, expect, it } from "vitest";
import { sampleCellar } from "../../sample/sample-cellar";
import { ASK_PERSONAS, askPersona, aboutPour, aboutWindow, nextMove, opening, PERSONA_ORDER, reply, suggestions } from "./ask-model";

const YEAR = 2026;
const wines = sampleCellar(YEAR);
const name = (id: string) => wines.find((wine) => wine.id === id)!;

describe("who is asking", () => {
  it("maps each starting point to its experience mode and to what it may see", () => {
    expect(PERSONA_ORDER.map((id) => [id, ASK_PERSONAS[id].mode, ASK_PERSONAS[id].serviceRole, ASK_PERSONAS[id].role])).toEqual([
      ["serve", "service", "server", "staff"], ["run", "service", "owner", "owner"], ["collect", "collector", undefined, "collector"], ["discover", "discovery", undefined, "staff"],
    ]);
  });
  it.each([undefined, "", "owner", "toString", ["serve"]])("falls back to the first screen for %j", (value) => expect(askPersona(value)).toBeNull());
  it("keeps every heading to six words", () => {
    for (const id of PERSONA_ORDER) expect(ASK_PERSONAS[id].title.split(" ").length).toBeLessThanOrEqual(6);
  });
});

describe("answers", () => {
  it.each(["serve", "discover"] as const)("never gives cost to %s", (persona) => {
    for (const question of ["What is the stock worth at cost?", "What did it cost?", "What is my margin?", `What did the ${wines[0].name} cost?`, "How much did we spend?"]) {
      const said = reply(question, wines, persona, YEAR);
      expect(said.money, question).toBeUndefined();
      expect(`${said.lead} ${said.detail ?? ""}`, question).not.toContain("$");
    }
  });
  it.each(PERSONA_ORDER)("answers every idea it offers to %s", (persona) => {
    for (const idea of suggestions(persona, wines, YEAR)) {
      const said = reply(idea, wines, persona, YEAR);
      expect(said.piece, idea).not.toBe("words");
      expect(said.wines.length, idea).toBeGreaterThan(0);
    }
  });
  it.each(PERSONA_ORDER)("opens with bottles for %s", (persona) => expect(opening(persona, wines, YEAR).wines.length).toBeGreaterThan(0));
  it("shows cost to the person who runs the program", () => expect(reply("What is the stock worth at cost?", wines, "run", YEAR)).toMatchObject({ piece: "rows", money: true }));
  it("offers a pour only from an open bottle with enough left", () => {
    const open = wines.find((wine) => wine.remaining > 0)!;
    expect(aboutPour(open, open.remaining)).toMatchObject({ piece: "pour", amount: open.remaining });
    expect(aboutPour(open, open.remaining + 1)).toEqual({ lead: `Only ${open.remaining} ml is left.`, piece: "pour", wines: [open.id] });
    expect(aboutPour(wines.find((wine) => wine.remaining === 0)!).piece).toBe("place");
  });
  it("reads a bare dish as a pairing, and says when nothing matches", () => {
    expect(reply("goat cheese", wines, "discover", YEAR).lead).toBe("Try this one.");
    expect(reply("pizza", wines, "discover", YEAR)).toMatchObject({ lead: "No exact match for that dish.", piece: "match" });
  });
  it("says so when it cannot answer", () => expect(reply("tell me a joke", wines, "run", YEAR)).toMatchObject({ piece: "words", wines: [] }));
});

it("gives someone choosing a wine nothing to change", () => {
  for (const wine of wines) for (const piece of ["pour", "window", "count", "place", "match"] as const) expect(nextMove(piece, wine, "discover", YEAR)).toBeNull();
});
describe("what the reviews caught", () => {
  const by = (title: string) => wines.find((wine) => wine.name === title)!;
  const open = wines.filter((wine) => wine.remaining > 0).map((wine) => wine.id).sort();
  it.each(PERSONA_ORDER)("answers which bottles are open with only those to %s", (persona) => {
    for (const question of ["Which bottles are open?", "What is open right now?", "Open bottles"]) expect([...reply(question, wines, persona, YEAR).wines].sort(), question).toEqual(open);
  });
  it.each(PERSONA_ORDER)("says nothing is open, not what is sealed, to %s", (persona) => {
    expect(reply("Which bottles are open?", wines.map((wine) => ({ ...wine, remaining: 0 })), persona, YEAR)).toMatchObject({ lead: "Nothing is open.", wines: [] });
  });
  it("answers whether one bottle is open", () => {
    expect(reply("Is Tamquill open?", wines, "serve", YEAR)).toMatchObject({ lead: "Yes, it’s open.", piece: "pour", wines: [by("Tamquill").id] });
    expect(reply("Is Brisolet open?", wines, "serve", YEAR)).toMatchObject({ lead: "No, it isn’t open.", piece: "place" });
    expect(reply("Is Brisolet ready to open?", wines, "collect", YEAR).piece).toBe("window");
  });
  it.each([["Pour 5 ml of Fennomar", 5], ["Pour 12 cl of Fennomar", 120], ["Pour 150ml Fennomar", 150]])("reads the amount in %s", (question, amount) => {
    expect(reply(question, wines, "serve", YEAR)).toMatchObject({ piece: "pour", amount });
  });
  it.each(["Pour -20 ml of Fennomar", "Pour 12.5 ml of Fennomar", "Pour 0 ml of Fennomar"])("asks again instead of guessing for %s", (question) => {
    const said = reply(question, wines, "serve", YEAR);
    expect(said.lead).toBe("How many ml?");
    expect(said.amount).toBeUndefined();
  });
  it("says a large amount is more than is left", () => expect(reply("Pour 1500 ml of Fennomar", wines, "serve", YEAR).lead).toBe("Only 300 ml is left."));
  it("does not call a wine out while a bottle of it is open", () => {
    const wine = { ...by("Fennomar"), bottles: 0 };
    const said = reply("How many Fennomar do I have?", [wine], "run", YEAR);
    expect(said.lead).toBe("No sealed Fennomar 2024 left.");
    expect(said.detail).toBe("One is open, with 300 ml.");
    expect(nextMove("place", wine, "serve", YEAR)).toMatchObject({ action: "pour" });
  });
  it("never recommends a finished wine", () => {
    const gone = wines.map((wine) => wine.name === "Fennomar" ? { ...wine, bottles: 0, remaining: 0 } : wine);
    for (const question of ["goat cheese", "Fennomar", "What is good to drink now?"]) expect(reply(question, gone, "discover", YEAR).wines, question).not.toContain(by("Fennomar").id);
    expect(reply("Fennomar", gone, "discover", YEAR).lead).toBe("The Fennomar 2024 is finished.");
  });
  it("gives no stock count to someone choosing a wine", () => {
    const said = reply("How many Brisolet do you have?", wines, "discover", YEAR);
    expect(`${said.lead} ${said.detail ?? ""}`).not.toMatch(/\d+ (sealed )?bottle/);
  });
  it("leaves the year alone when a bottle is already open", () => {
    expect(nextMove("window", by("Fennomar"), "serve", YEAR)).toBeNull();
    expect(aboutWindow(by("Fennomar"), YEAR).detail).toContain("One is open, with 300 ml.");
  });
});
it("never offers to open a bottle that is not there", () => {
  const out = wines.find((wine) => wine.bottles === 0)!;
  expect(nextMove("place", name(out.id), "collect", YEAR)).toBeNull();
});

describe("tour answers", () => {
  const by = (title: string) => wines.find((wine) => wine.name === title)!;
  it.each(["Pour - 20 ml of Fennomar", "Pour \u2212 20 ml of Fennomar", "Pour \u2013 20 ml of Fennomar", "Pour \u2014 20 ml of Fennomar", "Pour -  20ml Fennomar"])("asks again for a spaced minus in %s", (question) => {
    const said = reply(question, wines, "serve", YEAR);
    expect(said.lead).toBe("How many ml?");
    expect(said.amount).toBeUndefined();
  });
  it.each(["Pour fennomar,-20 ml", "Pour fennomar 2024-20 ml", "Pour 20-30 ml of Fennomar", "Pour 100\u2212150 ml of Fennomar"])("asks again for an unspaced minus or range in %s", (question) => {
    const said = reply(question, wines, "serve", YEAR);
    expect(said.lead).toBe("How many ml?");
    expect(said.amount).toBeUndefined();
  });
  it.each(["Pour 20ml - 30 ml of Fennomar", "Pour 2 cl - 3 cl of Fennomar", "Pour 20 to 30 ml of Fennomar", "Pour -1/2 cl of Fennomar", "Pour minus 20 ml of Fennomar", "Pour \u2011 20 ml of Fennomar", "Pour \uFF0D20 ml of Fennomar", "Pour \u201020 ml of Fennomar"])("asks again for a range, two amounts or a worded minus in %s", (question) => {
    const said = reply(question, wines, "serve", YEAR);
    expect(said.lead).toBe("How many ml?");
    expect(said.amount).toBeUndefined();
  });
  it("still reads centilitres", () => expect(reply("Pour 1.5 cl of Fennomar", wines, "serve", YEAR)).toMatchObject({ piece: "pour", amount: 15 }));
  it("offers no Open one for a bottle that is too young, and keeps it for a ready one", () => {
    const young = by("Pexalune");
    expect(nextMove("window", young, "collect", YEAR)).toBeNull();
    expect(nextMove("place", young, "serve", YEAR)).toBeNull();
    expect(nextMove("place", young, "run", YEAR)).toBeNull();
    expect(nextMove("place", by("Brisolet"), "collect", YEAR)).toMatchObject({ words: "Open one" });
    expect(nextMove("place", by("Brisolet"), "serve", YEAR)).toMatchObject({ words: "Open one" });
  });
  it("keeps the glass action for a ready wine and offers none for a young one", () => {
    const young = { ...by("Pexalune"), remaining: 0, bottles: 2, glass: 1 };
    const ready = { ...by("Brisolet"), remaining: 0, bottles: 2, glass: 1 };
    expect(nextMove("place", young, "serve", YEAR)).toBeNull();
    expect(nextMove("place", ready, "serve", YEAR)).not.toBeNull();
    expect(nextMove("pour", by("Fennomar"), "serve", YEAR)).toMatchObject({ action: "pour" });
    expect(nextMove("count", by("Brisolet"), "run", YEAR)).not.toBeNull();
  });
  it("promises no price that the screen does not show", () => {
    const said = reply("What did it cost?", wines, "discover", YEAR);
    expect(`${said.lead} ${said.detail ?? ""}`).not.toMatch(/shows its list|list price/);
  });
  it("leaves the open-bottle amount out of what someone choosing a wine reads", () => {
    const wine = by("Fennomar");
    expect(wine.remaining).toBeGreaterThan(0);
    const said = reply("When is the Fennomar ready?", wines, "discover", YEAR);
    expect(`${said.lead} ${said.detail ?? ""}`).not.toMatch(/\bml\b/);
    expect(reply("When is the Fennomar ready?", wines, "collect", YEAR).detail).toContain(`${wine.remaining} ml`);
  });
  it.each(["is the Fennomar safe for a shellfish allergy", "sulfite free wines", "anything gluten free", "Is the Brisolet vegan?", "Is the Brisolet safe for vegans?", "safe for celiacs", "is fennomar glutenfree", "is it sulfitefree", "good for coeliacs", "Is it ok if I am pregnant", "I have an intolerance"])("refuses to judge %s and shows no wine", (question) => {
    for (const persona of PERSONA_ORDER) {
      expect(reply(question, wines, persona, YEAR), persona).toMatchObject({ lead: "Terroir can\u2019t say what is safe for an allergy. Ask the producer or the label.", piece: "words", wines: [] });
    }
  });
});
