import type { AgentContext } from "@/domains/agents/context";
import { openDemoLedger, type DemoLedger } from "./demo-ledger";
import {
  DEFAULT_ALLOWED_DATA_CLASSES,
  DEFAULT_DEADLINE_MS,
  DEFAULT_MAX_OUTBOUND_CHARS,
  createFailClosedPolicyPort,
  type ProviderPolicyPort,
  type ServerProviderConfig,
  type TenantProviderPolicy,
} from "./policy";

/** The one provider, model and host of the private demo (provider docs: api-docs.deepseek.com, pricing page). */
export const DEMO_MODEL = "deepseek-flash";
export const DEMO_BASE_URL = "https://api.deepseek.com";
export const DEMO_HOSTS: readonly string[] = ["api.deepseek.com"];
export const DEMO_OPT_IN = "deepseek";
/** Whole-call output cap. The request's own max_tokens is lowered to this when higher. */
export const DEMO_MAX_OUTPUT_TOKENS = 1024;
/** Peak rates, all input counted as cache miss: 0.3 and 1.2 US dollars per million tokens, in millionths of a cent per token. */
export const INPUT_MICRO_PER_TOKEN = 30;
export const OUTPUT_MICRO_PER_TOKEN = 120;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_VENUES = 20;

/** The exact venue ids, or null when the list is missing, empty or has any entry that is not an id. */
export function parseDemoVenues(raw: string | undefined): ReadonlySet<string> | null {
  if (typeof raw !== "string") return null;
  const entries = raw.split(",").map((entry) => entry.trim().toLowerCase());
  if (entries.length === 0 || entries.length > MAX_VENUES || !entries.every((entry) => UUID.test(entry))) return null;
  return new Set(entries);
}

export function createDemoPolicyPort(venues: ReadonlySet<string>, ledger: DemoLedger): ProviderPolicyPort {
  const denied = createFailClosedPolicyPort("private_demo_refused");
  return {
    async check(context: AgentContext): Promise<TenantProviderPolicy> {
      const remaining = venues.has(context.place.venueId.toLowerCase()) ? ledger.remainingCents() : null;
      if (remaining === null) return denied.check(context);
      return {
        allowed: true,
        provider: "openai",
        model: DEMO_MODEL,
        consentRevision: "private-demo-1",
        allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES,
        maxOutboundChars: DEFAULT_MAX_OUTBOUND_CHARS,
        deadlineMs: DEFAULT_DEADLINE_MS,
        budgetRemainingCents: remaining,
        // The real reservation is made per request, from its size, in the fetch below.
        reserveSpend: () => ledger.remainingCents() !== null,
      };
    },
  };
}

/** Statuses the provider documents as errors with no generation behind them. Any other failure keeps the reservation. */
const NEVER_BILLED: ReadonlySet<number> = new Set([400, 401, 402, 403, 404, 422]);

const isLoopback = (hostname: string) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

/** Output tokens priced in full, input priced at one token per byte: both are upper bounds. */
export function worstCaseMicro(bodyBytes: number, maxTokens: number): number {
  return bodyBytes * INPUT_MICRO_PER_TOKEN + maxTokens * OUTPUT_MICRO_PER_TOKEN;
}

function usedMicro(text: string): number | null {
  try {
    const usage = (JSON.parse(text) as { usage?: Record<string, unknown> }).usage;
    const prompt = usage?.prompt_tokens;
    const completion = usage?.completion_tokens;
    // A reply that read nothing cannot be a real answer to a non-empty prompt: keep the reservation.
    if (!Number.isSafeInteger(prompt) || !Number.isSafeInteger(completion) || (prompt as number) < 1 || (completion as number) < 0) return null;
    const micro = (prompt as number) * INPUT_MICRO_PER_TOKEN + (completion as number) * OUTPUT_MICRO_PER_TOKEN;
    return Number.isSafeInteger(micro) ? micro : null;
  } catch {
    return null;
  }
}

/**
 * The only way the demo reaches the provider. It allows exact hosts, sends the
 * documented path, reserves the worst case before the call and settles from the
 * usage in the reply. A refusal throws before anything leaves the machine.
 */
export function createDemoFetch(options: { ledger: DemoLedger; hosts?: readonly string[]; inner?: typeof fetch }): typeof fetch {
  const hosts = options.hosts ?? DEMO_HOSTS;
  const inner = options.inner ?? fetch;
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url);
    const secure = url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
    const path = url.pathname.replace(/^\/v1(?=\/)/, "");
    if (!secure || url.username || url.password || !hosts.includes(url.host) || path !== "/chat/completions") throw new Error("demo_host_refused");
    let body: Record<string, unknown>;
    try { body = JSON.parse(String(init?.body)) as Record<string, unknown>; } catch { throw new Error("demo_body_refused"); }
    if (body.model !== DEMO_MODEL) throw new Error("demo_model_refused");
    const asked = typeof body.max_tokens === "number" && Number.isSafeInteger(body.max_tokens) && body.max_tokens > 0 ? body.max_tokens : DEMO_MAX_OUTPUT_TOKENS;
    const maxTokens = Math.min(asked, DEMO_MAX_OUTPUT_TOKENS);
    // Only what the reservation prices may go out: one choice, no stream, no second output cap.
    const { parallel_tool_calls: _a, n: _b, stream: _c, stream_options: _d, max_completion_tokens: _e, ...rest } = body;
    // Non-thinking mode: the transport does not return a reasoning trace to the provider on the next step.
    const sent = JSON.stringify({ ...rest, max_tokens: maxTokens, thinking: { type: "disabled" } });
    if (init?.signal?.aborted) throw new Error("demo_aborted");
    const id = await options.ledger.reserve(worstCaseMicro(Buffer.byteLength(sent), maxTokens));
    if (!id) throw new Error("demo_spend_refused");
    let response: Response;
    try {
      response = await inner(`${url.origin}${path}`, { ...init, method: "POST", redirect: "error", body: sent });
    } catch (error) {
      await options.ledger.settle(id, null);
      throw error;
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      await options.ledger.settle(id, NEVER_BILLED.has(response.status) ? 0 : null);
      return response;
    }
    let text: string;
    try { text = await response.text(); } catch (error) {
      await options.ledger.settle(id, null);
      throw error;
    }
    await options.ledger.settle(id, usedMicro(text));
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

export type PrivateDemoLive = Readonly<{ config: ServerProviderConfig | null; policyPort: ProviderPolicyPort; fetchImpl: typeof fetch }>;

/**
 * The live pieces for the private demo, or a null config (the guided answers)
 * when the opt-in, the key, the venue list or the ledger is missing or wrong.
 */
export function resolvePrivateDemo(env: Readonly<Record<string, string | undefined>> = process.env, inner?: typeof fetch): PrivateDemoLive | null {
  if (env.TERROIR_PRIVATE_DEMO_MODEL !== DEMO_OPT_IN) return null;
  const venues = parseDemoVenues(env.TERROIR_DEMO_VENUES);
  const ledger = env.TERROIR_DEMO_LEDGER ? openDemoLedger(env.TERROIR_DEMO_LEDGER) : null;
  const apiKey = env.DEEPSEEK_API_KEY?.trim();
  const refuse = createFailClosedPolicyPort("private_demo_refused");
  const fetchImpl: typeof fetch = async () => { throw new Error("demo_refused"); };
  if (!venues || !ledger || !apiKey) return { config: null, policyPort: refuse, fetchImpl };
  return {
    config: Object.freeze({ provider: "openai", model: DEMO_MODEL, baseUrl: DEMO_BASE_URL, apiKey }),
    policyPort: createDemoPolicyPort(venues, ledger),
    fetchImpl: createDemoFetch({ ledger, inner }),
  };
}
