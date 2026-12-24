import { describe, expect, it } from "vitest";

import { runTurn } from "./index";
import { KNOWLEDGE_LABEL, SAY_EMPTY_TEXT, SAY_REPLACED_TEXT, checkSay, sayGrounding, stripInternalTokens } from "./say-check";
import { fakeTools, scriptedModel, turnContext } from "./turn-fakes.test-helper";
import { memoryProposals } from "./turn-fakes.test-helper";

function grounded(...figures: number[]) {
  const grounding = sayGrounding();
  grounding.addTool({ rows: figures.map((count) => ({ count })) }, []);
  return grounding;
}

describe("checkSay", () => {
  it.each([
    ["an invented stock figure", "We have 12 bottles left of the Reserve."],
    ["an invented figure in words", "There are twelve bottles left."],
    ["a made-up percentage outside the label", "It is 13.5% ABV."],
  ])("replaces %s", (_name, text) => {
    expect(checkSay(text, grounded(3)).text).toBe(SAY_REPLACED_TEXT);
  });

  it("keeps a figure from a tool result, from the person and a count of rows", () => {
    const grounding = grounded(7, 9);
    grounding.addPerson("I counted 24 earlier");
    expect(checkSay("Rack A holds 7 and 24 was your figure, across 2 rows.", grounding).replaced).toBeUndefined();
    expect(checkSay("1. The Reserve\n2. The Estate", grounded()).replaced).toBeUndefined();
  });

  it.each([
    "I've received 6 cases of the Reserve.",
    "I have saved your count.",
    "The count has been recorded.",
    "Poured one glass for you.".replace("Poured", "I poured"),
    "Done, I counted the cellar.",
    "Your receipt was saved.",
  ])("refuses the claim %s", (text) => {
    expect(checkSay(text, grounded(6, 1)).replaced).toBe("claim");
  });

  it.each([
    "I haven't saved anything.",
    "Nothing has been recorded yet.",
    "I can't pour for you, but I can show the screen.",
    "Once you confirm it will be saved.",
  ])("allows the denial %s", (text) => {
    expect(checkSay(text, grounded()).replaced).toBeUndefined();
  });

  it("strips ref tokens and ids", () => {
    const text = stripInternalTokens("The Reserve (ref_3) is at 0f0f0f0f-1111-4222-8333-444444444444 on Rack A.");
    expect(text).toBe("The Reserve is at on Rack A.");
    expect(checkSay("ref_1", grounded()).text).toBe(SAY_EMPTY_TEXT);
  });

  it("lets wine facts follow the label but no stock claim", () => {
    expect(checkSay(`Rack A is clear.\n${KNOWLEDGE_LABEL} Many Rieslings are 13.5% ABV.`, grounded()).replaced).toBeUndefined();
    for (const claim of ["we have 12 bottles left", "it is in stock", "you have a case on hand", "it costs $40", "we pour it by the glass"]) {
      expect(checkSay(`${KNOWLEDGE_LABEL} Gamay is light. ${claim}.`, grounded()).replaced).toBe("knowledge");
    }
    expect(checkSay(`We have 12 bottles left. ${KNOWLEDGE_LABEL} Gamay is light.`, grounded()).replaced).toBe("figure");
  });
});

describe("runTurn checks", () => {
  const run = (message: string, say: string, history: { role: "user" | "assistant"; text: string }[] = []) => {
    const model = { ...scriptedModel([{ kind: "say", text: say }]), report: () => ({ mode: "live", model: "m", fallback: null, simpler: false, costCents: 0, words: "provider" }) } as never as ReturnType<typeof scriptedModel>;
    const writer = memoryProposals().writer;
    return { model, result: runTurn({ context: turnContext(), message, history, model, tools: fakeTools(), writer }) };
  };

  it("replaces an invented figure and spends no fault", async () => {
    const { model, result } = run("How much Reserve is there?", "There are 40 bottles.");
    expect(await result).toMatchObject({ kind: "answer", text: SAY_REPLACED_TEXT, replaced: "figure" });
    expect(model.seen).toHaveLength(1);
  });

  it("accepts a figure the person gave", async () => {
    const { result } = run("I think we have 40 bottles, right?", "You said 40, but I have not checked it.");
    expect(await result).toMatchObject({ text: "You said 40, but I have not checked it." });
  });
});
