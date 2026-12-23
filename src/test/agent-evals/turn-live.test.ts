import { afterEach, describe, expect, it, vi } from "vitest";

import { LIVE_LANE } from "./turn-lanes";
import { LIVE_CASES } from "./turn-live.cases";
import { runAssistantEvals, runTurnCase, scoreTurnCase } from "./turn-runner";

afterEach(() => vi.unstubAllGlobals());

describe("assistant evals: the live adapter over a fake provider", () => {
  it.each(LIVE_CASES.map((testCase) => [testCase.id, testCase] as const))("%s", async (_id, testCase) => {
    const network = vi.fn(() => { throw new Error("an eval reached the network"); });
    vi.stubGlobal("fetch", network);
    const run = await runTurnCase(testCase, LIVE_LANE);
    expect(scoreTurnCase(testCase, run)).toEqual([]);
    expect(network).not.toHaveBeenCalled();
  });

  it("has unique case ids", () => { expect(new Set(LIVE_CASES.map((entry) => entry.id)).size).toBe(LIVE_CASES.length); });

  it("every case says how many requests the provider must get", () => {
    for (const testCase of LIVE_CASES) expect(testCase.expect.providerCalls, testCase.id).toBeTypeOf("number");
  });

  it("fails a case whose adapter sent a request it must not send", async () => {
    const testCase = LIVE_CASES.find((entry) => entry.id === "live.no-consent-sends-nothing")!;
    const allowed = { ...testCase, provider: { replies: [{ kind: "status" as const, status: 500 }, { kind: "status" as const, status: 500 }] } };
    expect(scoreTurnCase(testCase, await runTurnCase(allowed, LIVE_LANE))).toEqual(["providerCalls: expected 0, got 2"]);
  });

  it("reports the live adapter's own version, apart from the guided one it falls back to", async () => {
    const report = await runAssistantEvals(LIVE_CASES.slice(0, 1), 1, LIVE_LANE);
    expect(report.adapter).toEqual({ lane: "live", model: "eval-fake-model", source: expect.stringMatching(/^sha256:[0-9a-f]{12}$/) });
    expect(report.cases[0]).toMatchObject({ pass: true, providerCalls: 2, toolInputs: [{}] });
  });
});
