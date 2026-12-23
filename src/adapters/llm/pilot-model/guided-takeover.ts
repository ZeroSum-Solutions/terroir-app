import type { ModelMessage, ModelPort, ModelStep, ModelInput } from "@/domains/agents/model";

/**
 * What the guided model sees when it takes a step in the live model's place.
 *
 * The guided model reads the turn's latest result of each tool as the answer to
 * its own request. A lookup the live model made may have been about another
 * wine, so the guided model gets only the lookups it asked for itself. When it
 * asks for exactly what was already looked up, it gets that outcome instead of
 * a second lookup.
 */
export type GuidedTakeover = { next(input: ModelInput, signal?: AbortSignal): Promise<ModelStep> };

type Call = { index: number; tool: string; input: string };

/** JSON with its keys in one order, so two equal inputs read the same. */
function canonical(value: unknown): string {
  return JSON.stringify(value ?? {}, (_key, entry: unknown) => (typeof entry === "object" && entry !== null && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : entry));
}

/** The calls of this turn that have an outcome. Each outcome is the message right after its call. */
function callsOf(messages: readonly ModelMessage[], start: number): Call[] {
  return messages.flatMap((message, index): Call[] => {
    const outcome = messages[index + 1];
    if (index < start || message.role !== "assistant" || !message.callId || outcome?.role !== "tool" || outcome.callId !== message.callId) return [];
    try {
      const body = JSON.parse(message.text) as { tool?: unknown; input?: unknown } | null;
      return typeof body?.tool === "string" ? [{ index, tool: body.tool, input: canonical(body.input) }] : [];
    } catch {
      return [];
    }
  });
}

export function createGuidedTakeover(model: ModelPort): GuidedTakeover {
  /** Where in the turn's messages the guided model's own calls are, with their ids. A place, since ids can repeat. */
  const own = new Map<number, string>();
  return {
    async next(input, signal) {
      const start = input.messages.findLastIndex((message) => message.role === "user") + 1;
      const calls = callsOf(input.messages, start);
      const shown = new Set(calls.filter((call) => own.get(call.index) === input.messages[call.index].callId).map((call) => call.index));
      // Each pass returns or shows one more call, so this ends.
      for (;;) {
        const messages = input.messages.filter((_, index) => index < start || shown.has(index) || shown.has(index - 1));
        const step = await model.next({ ...input, messages }, signal);
        if (step.kind !== "tool") return step;
        const asked = canonical(step.input);
        const known = calls.findLast((call) => !shown.has(call.index) && call.tool === step.name && call.input === asked);
        if (!known) {
          own.set(input.messages.length, step.callId);
          return step;
        }
        signal?.throwIfAborted();
        shown.add(known.index);
      }
    },
  };
}
