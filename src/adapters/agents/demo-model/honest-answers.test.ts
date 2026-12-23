import { describe, expect, it } from "vitest";

import type { ModelInput } from "@/domains/agents/model";
import { fitReply } from "./fit-reply";
import { createGuidedDemoModel } from "./index";

/** The guided model may only call something empty, whole or finished when everything was read. */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = "2026-12-20T12:00:00.000000Z";

function ask(question: string, tool: string, reply: string): Promise<string> {
  const callId = "call-1";
  const input: ModelInput = {
    context: {
      version: 1,
      actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_view_catalog", "can_receive", "can_reconcile_pos"], grantRevision: "g1" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/today" },
      conversation: { id: id(90), turn: 1 }, limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false }, policyRevision: "p1",
    },
    tools: [{ name: tool, description: tool, inputJsonSchema: {} }],
    messages: [{ role: "user", text: question }, { role: "assistant", callId, text: JSON.stringify({ tool, input: {} }) }, { role: "tool", callId, text: reply }],
  };
  return createGuidedDemoModel().next(input).then((step) => {
    if (step.kind !== "say") throw new Error(`asked again instead of answering: ${step.kind}`);
    return step.text;
  });
}

const at = (n: number, place: string) => ({ packageId: id(201), wineId: id(101), wine: "Reserve Barolo 2020, 750 ml", locationId: id(n), place, evidenceIds: [`stock_lot:${id(301)}@${id(n)}`] });
const whole = (n: number, place: string, sealedPackages: number, openBottles = 0, openRemainingMl = 0) => ({ ...at(n, place), coverage: "complete", sealedPackages, openBottles, openRemainingMl });
const partial = (n: number, place: string, extra: object) => ({ ...at(n, place), coverage: "partial", reason: "More records exist than this answer can cite.", ...extra });
const stock = (question: string, groups: object[], extra: object = {}, truncated = false) =>
  ask(question, "stock_on_hand", JSON.stringify({ truncated, data: { asOf: NOW, coverageScope: "active_places", groups, ...extra } }));

describe("stock answers never claim more than was read", () => {
  it("keeps a place it could only partly read in the list of open bottles", async () => {
    const text = await stock("Which bottles are open?", [whole(401, "Bar", 3), partial(402, "Cellar", { sealedPackagesAtLeast: 7 })], {}, true);
    expect(text).toContain("Cellar\n- Reserve Barolo 2020, 750 ml: not all of it could be read");
    expect(text).not.toContain("No bottles are open");
    expect(text).toContain("This isn’t everything");
  });

  it("says no open bottles are here only when all stock was read", async () => {
    expect(await stock("Which bottles are open?", [whole(401, "Bar", 3)])).toBe("No bottles are open here.");
    const unseen = await stock("Which bottles are open?", [whole(401, "Bar", 3)], { uncountedBottles: { count: 2 } }, true);
    expect(unseen).toContain("No open bottles turned up in the places this could read.");
    expect(unseen).toContain("2 more bottles are at places that aren’t covered here.");
    expect(await stock("Which bottles are open?", [whole(401, "Bar", 3)], {}, true)).toContain("Some records didn’t fit in this lookup, so there may be more.");
    expect(await stock("What's in stock?", [], { uncountedBottles: { count: null } }, true)).toContain("No stock turned up in the places this could read.");
    expect(await stock("How many bottles of Rosso are left?", [whole(401, "Bar", 3)], {}, true)).toContain("Nothing this could read matches “Rosso”.");
  });

  it("adds up one wine only when every bottle is covered, and never says none are left in all", async () => {
    const two = [whole(401, "Bar", 3), whole(402, "Cellar", 4)];
    expect(await stock("How many bottles of Barolo are left?", two)).toContain("7 sealed in all.");
    expect(await stock("How many bottles of Barolo are left?", two, { uncountedBottles: { count: 1 } })).not.toContain("in all");
    expect(await stock("How many bottles of Barolo are left?", [whole(401, "Bar", 0), whole(402, "Cellar", 0)])).not.toContain("in all");
  });
});

describe("an answer that can't be followed ends the turn", () => {
  it.each([
    ["What's in stock?", "stock_on_hand"],
    ["Why are we short?", "explain_variance"],
    ["Received 6 bottles of Barolo", "catalog_search"],
  ])("says so for %s instead of asking again", async (question, tool) => {
    for (const reply of ["null", "42", "not json"]) expect(await ask(question, tool, reply)).toMatch(/just now|couldn’t/);
  });
});

describe("fitReply", () => {
  it("cuts the answer, never the notes that say what is missing", () => {
    const text = fitReply("x".repeat(200), ["This isn’t everything."], 80);
    expect(text).toHaveLength(80);
    expect(text.endsWith("…\n\nThis isn’t everything.")).toBe(true);
    expect(fitReply("Short.", [], 80)).toBe("Short.");
  });
});
