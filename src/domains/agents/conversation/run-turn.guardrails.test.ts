import { describe, expect, it, vi } from "vitest";

import { turnResultMessage } from "./messages";
import { MODEL_FAULT_CODES, ModelStepFault, TurnTimedOut, type ModelTurnReport, type TurnModel } from "./ports";
import { SIMPLER_NOTICE } from "./read-labels";
import { runTurn } from "./run-turn";
import { APPROVAL, PACKAGE, fakeTools, memoryProposals, turnContext } from "./turn-fakes.test-helper";

type Step = Awaited<ReturnType<TurnModel["next"]>> | Error;
const LOOKUP: Step = { kind: "tool", callId: "c1", name: "catalog.find", input: {} };
const PROPOSE: Step = { kind: "propose", intent: { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" } };

function play(steps: Step[], report?: Partial<ModelTurnReport>) {
  let index = 0;
  const next = vi.fn<TurnModel["next"]>(async () => {
    const step = steps[Math.min(index++, steps.length - 1)];
    if (step instanceof Error) throw step;
    return step;
  });
  return { next, ...(report ? { report: () => ({ mode: "live", model: null, fallback: null, simpler: false, costCents: 0, ...report }) as ModelTurnReport } : {}) };
}
const run = (model: TurnModel, signal?: AbortSignal, desk = memoryProposals()) =>
  runTurn({ context: turnContext(), message: "Receive six.", history: [], model, tools: fakeTools(), writer: desk.writer, signal });

describe("runTurn: a model whose reply can't be used", () => {
  it.each(MODEL_FAULT_CODES)("feeds %s back once and goes on", async (code) => {
    const model = play([new ModelStepFault(code), { kind: "say", text: "Six." }]);
    expect(await run(model)).toMatchObject({ kind: "answer", text: "Six." });
    expect(model.next.mock.calls[1][0].messages.at(-1)).toEqual({ role: "tool",
      text: JSON.stringify({ error: code === "unoffered_tool" ? "unknown_tool" : "invalid_step", code }) });
  });

  it("fails on a second unknown ref", async () => {
    const model = play([new ModelStepFault("unknown_ref")]);
    expect(await run(model)).toEqual({ kind: "failed", reason: "invalid_step" });
    expect(model.next).toHaveBeenCalledTimes(2);
  });

  it("shares the one fault with every other kind of fault", async () => {
    const model = play([{ kind: "tool", callId: "c1", name: "no.such.tool", input: {} }, new ModelStepFault("malformed_step")]);
    expect(await run(model)).toEqual({ kind: "failed", reason: "invalid_step" });
  });

  it("treats any other error as a model that can't be reached", async () => {
    expect(await run(play([new Error("down")]))).toEqual({ kind: "failed", reason: "model_unavailable" });
  });
});

describe("runTurn: out of time", () => {
  it("ends as timed out, not stopped, and says nothing was prepared", async () => {
    const controller = new AbortController();
    const result = runTurn({ context: turnContext(), message: "Receive six.", history: [], tools: fakeTools(), writer: memoryProposals().writer,
      model: { next: () => { controller.abort(new TurnTimedOut()); return new Promise(() => {}); } }, signal: controller.signal });
    expect(await result).toEqual({ kind: "failed", reason: "timed_out" });
    expect(turnResultMessage(await result)).toContain("That took too long");
  });

  it("sends no proposal once time is up", async () => {
    const controller = new AbortController();
    const desk = memoryProposals();
    const model = play([LOOKUP, PROPOSE]);
    const late: TurnModel = { next: async (input) => { const step = await model.next(input); if (step.kind === "propose") queueMicrotask(() => controller.abort(new TurnTimedOut())); return step; } };
    const writer = { propose: vi.fn(desk.writer.propose) };
    const result = await runTurn({ context: turnContext(), message: "Receive six.", history: [], model: late, tools: fakeTools(), writer, signal: controller.signal });
    expect(result).toEqual({ kind: "failed", reason: "timed_out" });
    expect(writer.propose).not.toHaveBeenCalled();
  });
});

describe("runTurn: the simpler assistant", () => {
  it("marks an answer and a proposal it made, and the person is told", async () => {
    const answer = await run(play([{ kind: "say", text: "Six." }], { simpler: true }));
    expect(answer).toMatchObject({ kind: "answer", text: "Six.", simpler: true });
    expect(turnResultMessage(answer)).toBe(`Six.\n\nNothing was looked up for this answer. ${SIMPLER_NOTICE}`);
    const proposal = await run(play([LOOKUP, PROPOSE], { simpler: true }));
    expect(proposal).toMatchObject({ kind: "proposal", simpler: true });
    expect(turnResultMessage(proposal)).toMatch(new RegExp(`\\n\\n${SIMPLER_NOTICE}$`));
  });

  it("says nothing when the main model answered, has no report, or its report breaks", async () => {
    const say: Step = { kind: "say", text: "Six." };
    const broken: TurnModel = { ...play([say]), report: () => { throw new Error("no"); } };
    for (const model of [play([say], { simpler: false }), play([say]), broken]) {
      const result = await run(model);
      expect(result).not.toHaveProperty("simpler");
      expect(turnResultMessage(result)).not.toContain(SIMPLER_NOTICE);
    }
  });
});
