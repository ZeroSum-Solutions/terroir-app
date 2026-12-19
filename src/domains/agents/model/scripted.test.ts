import { describe, expect, it } from "vitest";

import type { AgentContext } from "../context/contract";
import { parseModelStep, type ModelInput, type ModelStep } from "./port";
import { ScriptedModel, ScriptExhaustedError } from "./scripted";

const context: AgentContext = {
  version: 1,
  actor: { userId: "user-1", memberId: "member-1", role: "staff", capabilities: [], grantRevision: "grants-1" },
  place: { businessId: "business-1", venueId: "venue-1", timezone: "UTC" },
  screen: { route: "/pilot" },
  conversation: { id: "conversation-1", turn: 1 },
  limits: { maxToolCalls: 6, maxRows: 100, canSeeCost: false },
  policyRevision: "policy-1",
};

const input = (text: string): ModelInput => ({ context, messages: [{ role: "user", text }], tools: [] });

describe("ScriptedModel", () => {
  it("replays steps in order and records what it was asked", async () => {
    const steps: ModelStep[] = [
      { kind: "tool", callId: "call-1", name: "stock.list", input: { limit: 5 } },
      { kind: "say", text: "Done." },
    ];
    const model = new ScriptedModel(steps);
    expect(await model.next(input("first"))).toEqual(steps[0]);
    expect(await model.next(input("second"))).toEqual(steps[1]);
    expect(model.calls.map((call) => call.messages[0].text)).toEqual(["first", "second"]);
    expect(model.remaining).toBe(0);
  });

  it("keeps copies, so later mutation by the caller does not rewrite history", async () => {
    const steps: ModelStep[] = [{ kind: "say", text: "one" }];
    const model = new ScriptedModel(steps);
    const asked = input("hello");
    const step = await model.next(asked);
    asked.messages[0].text = "changed";
    (step as { text: string }).text = "changed";
    (steps[0] as { text: string }).text = "changed";
    expect(model.calls[0].messages[0].text).toBe("hello");
    expect(new ScriptedModel([{ kind: "say", text: "one" }]).remaining).toBe(1);
  });

  it("throws clearly when the script runs out", async () => {
    const model = new ScriptedModel([]);
    await expect(model.next(input("hello"))).rejects.toBeInstanceOf(ScriptExhaustedError);
    await expect(model.next(input("again"))).rejects.toThrow("asked for step 2 but has only 0");
  });
});

describe("parseModelStep", () => {
  it("accepts the three step kinds and refuses anything else", () => {
    expect(parseModelStep({ kind: "say", text: "hi" })).toEqual({ kind: "say", text: "hi" });
    expect(parseModelStep({ kind: "propose", intent: { packageId: "p" } })).toEqual({ kind: "propose", intent: { packageId: "p" } });
    expect(() => parseModelStep({ kind: "tool", callId: "", name: "x", input: {} })).toThrow();
    expect(() => parseModelStep({ kind: "write", sql: "drop" })).toThrow();
    expect(() => parseModelStep({ kind: "say", text: "hi", extra: true })).toThrow();
  });
});
