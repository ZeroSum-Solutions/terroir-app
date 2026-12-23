import { describe, expect, it } from "vitest";
import { sampleCellar } from "../../tour/sample-cellar";
import { ASK_PERSONAS, askPersona, aboutPour, nextMove, opening, PERSONA_ORDER, reply, suggestions } from "./ask-model";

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
    expect(reply("goat cheese", wines, "discover", YEAR).lead).toMatch(/^Try the /);
    expect(reply("pizza", wines, "discover", YEAR)).toMatchObject({ lead: "No exact match for that dish.", piece: "match" });
  });
  it("says so when it cannot answer", () => expect(reply("tell me a joke", wines, "run", YEAR)).toMatchObject({ piece: "words", wines: [] }));
});

it("gives someone choosing a wine nothing to change", () => {
  for (const wine of wines) for (const piece of ["pour", "window", "count", "place", "match"] as const) expect(nextMove(piece, wine, "discover")).toBeNull();
});
it("never offers to open a bottle that is not there", () => {
  const out = wines.find((wine) => wine.bottles === 0)!;
  expect(nextMove("place", name(out.id), "collect")).toBeNull();
});
