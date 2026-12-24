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

  it("keeps a figure from a tool result and from the person, not a count of rows", () => {
    const grounding = grounded(7, 9);
    grounding.addPerson("I counted 24 earlier");
    expect(checkSay("Rack A holds 7 and 24 was your figure.", grounding).replaced).toBeUndefined();
    expect(checkSay("1. The Reserve\n2. The Estate", grounded()).replaced).toBeUndefined();
    expect(checkSay("There are 2 rows.", grounded(7, 9)).replaced).toBe("figure");
  });

  it("grounds a negative figure by its size", () => {
    const grounding = sayGrounding();
    grounding.addTool({ varianceMl: -150 }, []);
    expect(checkSay("Variance: -150 ml.", grounding).replaced).toBeUndefined();
    expect(checkSay("You are 150 ml short.", grounding).replaced).toBeUndefined();
  });

  it("never lets a date, an id or a version ground a count", () => {
    const grounding = sayGrounding();
    grounding.addTool({ asOf: "2026-12-24T06:30:05Z", receivedAt: "2026-11-12T14:30:00Z", version: 12, lotId: "lot-12" }, []);
    expect(checkSay("We have 12 bottles left.", grounding).replaced).toBe("figure");
    expect(checkSay("It came in at 14:30 on 2026-11-12.", grounding).replaced).toBeUndefined();
    expect(checkSay("It came in at 09:15.", grounding).replaced).toBe("figure");
  });

  it("does not ground from a cost field the person may not see", () => {
    const grounding = sayGrounding();
    grounding.addTool({ rows: [{ unitCost: 45, count: 3 }] }, [], { canSeeCost: false });
    expect(checkSay("It is 45 bottles.", grounding).replaced).toBe("figure");
    expect(checkSay("There are 3 bottles.", grounding).replaced).toBeUndefined();
  });

  it.each([
    ["markdown", "**_12_** bottles are left."],
    ["unicode digits", "There are \u0661\u0662 bottles."],
    ["a currency code", "It costs USD40."],
    ["zero", "There are zero bottles left."],
    ["words before the unit", "We hold twelve unopened bottles."],
    ["a compound number", "There are twenty-four bottles."],
    ["a dozen", "We have two dozen bottles."],
    ["a singular glass", "There are five glass left."],
    ["a leading point", "About .5 bottles."],
    ["a decimal comma", "Alcohol is 13,5%."],
    ["one with a noun", "There is one bottle."],
  ])("catches an ungrounded figure through %s", (_name, text) => {
    expect(checkSay(text, grounded(3)).replaced).toBe("figure");
  });

  it("does not read bare one, or a figure the data has, as a count", () => {
    expect(checkSay("Which one in stock do you mean?", grounded()).replaced).toBeUndefined();
    expect(checkSay("There are 24 bottles, two dozen.", grounded(24)).replaced).toBeUndefined();
    expect(checkSay("Alcohol is 13,5%.", grounded(13.5)).replaced).toBeUndefined();
  });

  it.each([
    "I've received 6 cases of the Reserve.",
    "I have saved your count.",
    "The count has been recorded.",
    "Poured one glass for you.",
    "Done, I counted the cellar.",
    "Your receipt was saved.",
    "Saved your count.",
    "Delivery received.",
    "It's saved.",
    "I successfully saved the count.",
    "I **saved** it.",
    "Done!",
    "No problem, I saved it.",
    "General wine knowledge, not from your records: I received your shipment.",
  ])("refuses the claim %s", (text) => {
    expect(checkSay(text, grounded(6, 1)).replaced).toBe("claim");
  });

  it.each([
    "I haven't saved anything.",
    "Nothing has been recorded yet.",
    "I can't pour for you, but I can show the screen.",
    "Once you confirm it will be saved.",
    "If you confirm, it's saved.",
    "6 bottles of Nebbiolo were received on Monday.",
    "4 bottles were poured yesterday.",
    "The last 3 bottles were written off on Monday.",
    "Wine is best stored cool.",
  ])("allows the true read answer or denial %s", (text) => {
    expect(checkSay(text, grounded(6, 4, 3)).replaced).toBeUndefined();
  });

  it("strips ref tokens and ids", () => {
    const text = stripInternalTokens("The Reserve (ref_3) is at 0f0f0f0f-1111-4222-8333-444444444444 on Rack A.");
    expect(text).toBe("The Reserve is at on Rack A.");
    expect(checkSay("ref_1", grounded()).text).toBe(SAY_EMPTY_TEXT);
    expect(stripInternalTokens("Use ref_notes for that")).toBe("Use ref_notes for that");
  });

  it("lets wine facts follow the label but no stock claim", () => {
    expect(checkSay(`Rack A is clear.\n${KNOWLEDGE_LABEL} Many Rieslings are 13.5% ABV.`, grounded()).replaced).toBeUndefined();
    for (const general of ["A standard case holds 12 bottles.", "You have to decant young Barolo.", "Serve it at 16 C."]) {
      expect(checkSay(`${KNOWLEDGE_LABEL} ${general}`, grounded()).replaced).toBeUndefined();
    }
    for (const claim of ["we have 12 bottles left", "it is in stock", "you have a case on hand", "it costs $40", "we pour it by the glass", "There are 40 left", "Price: USD 45", "It is available by the glass"]) {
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
