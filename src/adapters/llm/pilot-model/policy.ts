import type { AgentContext } from "@/domains/agents/context";

export const LIVE_PILOT_MODEL_ID = "live" as const;

export const LLM_PROVIDERS = ["anthropic", "openai"] as const;
export type LlmProviderName = (typeof LLM_PROVIDERS)[number];

export const ALLOWED_DATA_CLASSES = [
  "screen_route",
  "entity_ref",
  "catalog_summary",
  "stock_summary",
  "conversation_text",
  "wine_facts",
  "venue_profile",
] as const;
export type AllowedDataClass = (typeof ALLOWED_DATA_CLASSES)[number];

/**
 * Written out, so a new class is never sent by default. `wine_facts`, a venue's
 * recorded wine facts, and `venue_profile`, the venue's name, leave only when a
 * policy names them.
 */
export const DEFAULT_ALLOWED_DATA_CLASSES: readonly AllowedDataClass[] = [
  "screen_route",
  "entity_ref",
  "catalog_summary",
  "stock_summary",
  "conversation_text",
];
export const DEFAULT_MAX_OUTBOUND_CHARS = 12_000;
export const DEFAULT_DEADLINE_MS = 15_000;
export const DEFAULT_STEP_COST_CENTS = 1;

const DEFAULT_BASE_URLS: Readonly<Record<LlmProviderName, string>> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export type TenantProviderPolicy = Readonly<{
  allowed: boolean;
  reason?: string;
  provider: LlmProviderName;
  model: string;
  consentRevision: string;
  allowedDataClasses: readonly AllowedDataClass[];
  maxOutboundChars: number;
  deadlineMs: number;
  budgetRemainingCents: number;
  reserveSpend(cents: number): Promise<boolean> | boolean;
}>;

export interface ProviderPolicyPort {
  check(context: AgentContext): Promise<TenantProviderPolicy>;
}

export type ServerProviderConfig = Readonly<{
  provider: LlmProviderName;
  model: string;
  baseUrl: string;
  apiKey: string;
}>;

function isProviderName(value: string): value is LlmProviderName {
  return value === "anthropic" || value === "openai";
}

function trimmedNonEmpty(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Validates and normalizes an outbound provider base URL. Allows HTTPS anywhere
 * and HTTP only on loopback hosts for local proxies/tests; rejects credentials.
 */
export function validateProviderBaseUrl(raw: string): string | null {
  const trimmed = trimmedNonEmpty(raw);
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname))) {
    return null;
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${normalizedPath}`;
}

/**
 * Resolves live provider configuration strictly from server environment
 * variables. Fails closed (`null`) if provider, model, destination URL, or API
 * key is missing or invalid. Keys are never defaulted or logged.
 */
export function resolveServerProviderConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ServerProviderConfig | null {
  const rawProvider = trimmedNonEmpty(env.TERROIR_LLM_PROVIDER)?.toLowerCase();
  if (!rawProvider || !isProviderName(rawProvider)) return null;

  const model = trimmedNonEmpty(env.TERROIR_LLM_MODEL);
  if (!model) return null;

  const rawBaseUrl = env.TERROIR_LLM_BASE_URL === undefined
    ? DEFAULT_BASE_URLS[rawProvider]
    : env.TERROIR_LLM_BASE_URL;
  const baseUrl = validateProviderBaseUrl(rawBaseUrl);
  if (!baseUrl) return null;

  const apiKey = rawProvider === "anthropic"
    ? trimmedNonEmpty(env.ANTHROPIC_API_KEY)
    : trimmedNonEmpty(env.OPENAI_API_KEY);
  if (!apiKey) return null;

  return Object.freeze({ provider: rawProvider, model, baseUrl, apiKey });
}

/** Fail-closed default policy used when no tenant consent provider is wired. */
export function createFailClosedPolicyPort(reason = "consent_required"): ProviderPolicyPort {
  const denied: TenantProviderPolicy = Object.freeze({
    allowed: false,
    reason,
    provider: "anthropic",
    model: "",
    consentRevision: "",
    allowedDataClasses: [],
    maxOutboundChars: DEFAULT_MAX_OUTBOUND_CHARS,
    deadlineMs: DEFAULT_DEADLINE_MS,
    budgetRemainingCents: 0,
    reserveSpend: () => false,
  });
  return {
    async check(): Promise<TenantProviderPolicy> {
      return denied;
    },
  };
}
