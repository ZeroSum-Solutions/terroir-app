import type { ModelInput, ModelPort, ModelStep } from "./port";

/** Raised when a scripted model is asked for more steps than it was given. */
export class ScriptExhaustedError extends Error {
  constructor(public readonly asked: number, public readonly scripted: number) {
    super(`ScriptedModel was asked for step ${asked} but has only ${scripted}`);
    this.name = "ScriptExhaustedError";
  }
}

/**
 * A fake model for tests and evaluations: it replays a fixed list of steps in
 * order and records a deep copy of every input it was given, so a test can
 * check exactly what the model would have seen. No network, no key.
 */
export class ScriptedModel implements ModelPort {
  readonly #steps: readonly ModelStep[];
  readonly #calls: ModelInput[] = [];

  constructor(steps: readonly ModelStep[]) {
    this.#steps = structuredClone([...steps]);
  }

  async next(input: ModelInput): Promise<ModelStep> {
    this.#calls.push(structuredClone(input));
    const step = this.#steps[this.#calls.length - 1];
    if (step === undefined) throw new ScriptExhaustedError(this.#calls.length, this.#steps.length);
    return structuredClone(step);
  }

  /** Every input the model was asked with, oldest first (copies). */
  get calls(): readonly ModelInput[] {
    return structuredClone(this.#calls);
  }

  /** Scripted steps not yet returned. */
  get remaining(): number {
    return Math.max(0, this.#steps.length - this.#calls.length);
  }
}
