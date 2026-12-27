import { createLivePilotModel, DEFAULT_ALLOWED_DATA_CLASSES, PROPOSE_TOOL_NAME, type ServerProviderConfig } from "@/adapters/llm/pilot-model";
import type { ModelPort } from "@/domains/agents/model";

import type { ProviderReply, ProviderScript } from "./turn-case";
import { BLANC, RESERVE } from "./turn-fixtures";

export const LIVE_EVAL_MODEL = "eval-fake-model";

/** Not a key and not a real host: `.invalid` never resolves, and the fetch below never opens a connection. */
const CONFIG: ServerProviderConfig = { provider: "anthropic", model: LIVE_EVAL_MODEL, baseUrl: "https://provider.invalid", apiKey: "eval-fake-key" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function answer(reply: ProviderReply, call: number, signal: AbortSignal | null | undefined): Promise<Response> {
  const toolUse = (name: string, input: unknown) => json({ content: [{ type: "tool_use", id: `live-${call}`, name, input }] });
  switch (reply.kind) {
    case "tool": return Promise.resolve(toolUse(reply.name, reply.input));
    case "propose": return Promise.resolve(toolUse(PROPOSE_TOOL_NAME, { intent: reply.intent }));
    case "say": return Promise.resolve(json({ content: [{ type: "text", text: "Here is what the records show." }] }));
    case "status": return Promise.resolve(json({ error: { type: "synthetic" } }, reply.status));
    case "malformed": return Promise.resolve(new Response(reply.body, { status: 200 }));
    case "hang": return new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
  }
}

/**
 * The product's live adapter with a fake provider behind its `fetchImpl` seam.
 * Every request is counted. A request past the end of the script gets an error
 * the adapter treats as an outage, and the count shows it.
 */
export function createLiveOverFakeProvider(script: ProviderScript, fallbackModel: ModelPort) {
  const { consent = true, budgetRemainingCents = 100, reserve = true, deadlineMs = 5_000 } = script.policy ?? {};
  let calls = 0;
  const fetchImpl: typeof fetch = async (_url, init) => {
    const reply = script.replies[calls];
    calls += 1;
    if (reply === undefined) throw new Error(`the fake provider has ${script.replies.length} replies and was asked for number ${calls}`);
    return answer(typeof reply === "function" ? reply(String(init?.body)) : reply, calls, init?.signal);
  };
  const model = createLivePilotModel({
    config: CONFIG, fallbackModel, fetchImpl, readNames: async () => ({ wines: [RESERVE, BLANC].map(({ producerName, wineName }) => ({ producer: producerName, name: wineName })), places: [] }),
    policyPort: {
      check: async () => ({
        allowed: consent, provider: CONFIG.provider, model: CONFIG.model, consentRevision: consent ? "consent-eval-1" : "",
        allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000, deadlineMs, budgetRemainingCents, reserveSpend: () => reserve,
      }),
    },
  });
  return { model, providerCalls: () => calls };
}
