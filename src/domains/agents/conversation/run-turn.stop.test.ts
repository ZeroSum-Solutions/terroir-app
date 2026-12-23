import { describe, expect, it, vi } from "vitest";

import { turnResultMessage } from "./messages";
import type { ModelMessage, ModelStep, TurnModel, TurnTools } from "./ports";
import { runTurn } from "./run-turn";
import { TurnStopped, stoppableWriter } from "./stop";
import { APPROVAL, PACKAGE, fakeTools, memoryProposals, scriptedModel, turnContext } from "./turn-fakes.test-helper";

const SIX = { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" };
const LOOKUP = { kind: "tool", callId: "call-1", name: "catalog.find", input: { query: "Sample Reserve" } } as ModelStep;
const STOPPED = { kind: "failed", reason: "stopped" };
const never = () => new Promise<never>(() => {});

function start(controller: AbortController, model: TurnModel, tools: TurnTools = fakeTools(), store = memoryProposals()) {
  return { store, run: runTurn({ context: turnContext(), message: "Receive six bottles of Sample Reserve.", history: [], model, tools,
    writer: store.writer, signal: controller.signal }) };
}

/** Plays the steps in order and stops the turn while the model is choosing the one at `at`. */
function stoppingAt(controller: AbortController, steps: ModelStep[], at: number): TurnModel {
  let index = 0;
  return { next: async () => {
    if (index === at) controller.abort();
    return steps[index++];
  } };
}

describe("runTurn: Stop", () => {
  it("does no work when it was stopped before it started", async () => {
    const controller = new AbortController();
    controller.abort();
    const model = scriptedModel([LOOKUP, { kind: "propose", intent: SIX }]);
    const { run, store } = start(controller, model);
    expect(await run).toEqual(STOPPED);
    expect(model.seen).toEqual([]);
    expect(store.calls).toEqual([]);
  });

  it("ends at once when it is stopped while the model is still thinking", async () => {
    const controller = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    const { run, store } = start(controller, { next: (_input: { messages: ModelMessage[] }, signal?: AbortSignal) => {
      signals.push(signal);
      return never();
    } });
    await vi.waitFor(() => expect(signals).toEqual([controller.signal]));
    controller.abort();
    expect(await run).toEqual(STOPPED);
    expect(store.calls).toEqual([]);
  });

  it("runs no lookup when it was stopped while the model chose one", async () => {
    const controller = new AbortController();
    const tools = fakeTools();
    const { run } = start(controller, stoppingAt(controller, [LOOKUP], 0), tools);
    expect(await run).toEqual(STOPPED);
    expect(tools.runs).toEqual([]);
  });

  it("ends at once when it is stopped during a lookup, and asks the model nothing more", async () => {
    const controller = new AbortController();
    const model = scriptedModel([LOOKUP, { kind: "propose", intent: SIX }]);
    const run = vi.fn(never);
    const turn = start(controller, model, { ...fakeTools(), run });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    controller.abort();
    expect(await turn.run).toEqual(STOPPED);
    expect(model.seen).toHaveLength(1);
    expect(turn.store.calls).toEqual([]);
  });

  it("makes no writer call when it was stopped before the proposal is written", async () => {
    const controller = new AbortController();
    const { run, store } = start(controller, stoppingAt(controller, [LOOKUP, { kind: "propose", intent: SIX } as ModelStep], 1));
    expect(await run).toEqual(STOPPED);
    expect(store.calls).toEqual([]);
    expect(store.rows.size).toBe(0);
  });

  it("makes no writer call when Stop comes while the proposal is being put together", async () => {
    const controller = new AbortController();
    const digest = vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async () => {
      controller.abort();
      return new ArrayBuffer(32);
    });
    const { run, store } = start(controller, scriptedModel([LOOKUP, { kind: "propose", intent: SIX }]));
    expect(await run).toEqual(STOPPED);
    digest.mockRestore();
    expect(store.calls).toEqual([]);
  });

  it("ends as stopped when the writer saw the Stop before it sent anything, and as a failure when it did not", async () => {
    const store = memoryProposals();
    store.writer.propose = async () => { throw new TurnStopped(); };
    const steps = () => scriptedModel([LOOKUP, { kind: "propose", intent: SIX }]);
    expect(await start(new AbortController(), steps(), fakeTools(), store).run).toEqual(STOPPED);
    const controller = new AbortController();
    store.writer.propose = async () => { controller.abort(); throw new Error("connection lost"); };
    expect(await start(controller, steps(), fakeTools(), store).run).toEqual({ kind: "failed", reason: "proposal_unavailable" });
  });

  it("returns the proposal when Stop comes after its write began, so nothing prepared is hidden", async () => {
    const controller = new AbortController();
    const store = memoryProposals();
    const propose = store.writer.propose.bind(store.writer);
    store.writer.propose = async (...args) => {
      controller.abort();
      return propose(...args);
    };
    const { run } = start(controller, scriptedModel([LOOKUP, { kind: "propose", intent: SIX }]), fakeTools(), store);
    expect((await run).kind).toBe("proposal");
    expect(store.rows.size).toBe(1);
  });

  it("looks at Stop before a count is written too, and leaves a writer without counts as it is", async () => {
    const proposeCount = vi.fn();
    const stopped = stoppableWriter({ propose: vi.fn(), proposeCount }, AbortSignal.abort());
    await expect(stopped.writer.proposeCount!({} as never, {} as never, "count" as never)).rejects.toBeInstanceOf(TurnStopped);
    expect(proposeCount).not.toHaveBeenCalled();
    expect(stopped.unsent()).toBe(true);
    expect(stoppableWriter({ propose: vi.fn() }, undefined).writer.proposeCount).toBeUndefined();
  });

  it("says plainly that nothing was prepared", () => {
    expect(turnResultMessage({ kind: "failed", reason: "stopped" })).toBe("This was stopped before it was answered. Nothing was prepared or changed.");
  });
});
