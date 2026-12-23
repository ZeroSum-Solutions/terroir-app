import { canonicalId, type AgentContext } from "@/domains/agents/context";
import { wineFactReplies } from "@/domains/agents/conversation/read-labels";
import type { ModelInput, ModelMessage, ModelToolSpec } from "@/domains/agents/model";
import { DEFAULT_MAX_OUTBOUND_CHARS, type AllowedDataClass, type TenantProviderPolicy } from "./policy";
import {
  createRefRegistry,
  ENTITY_ID_KEYS,
  normalizeKey,
  resolveTurnRefs,
  UnknownTurnRefError,
  type RefRegistry,
  type TurnRefEntry,
  type TurnRefMap,
} from "./ref-map";
import { collectToolRefs, isToolPermitted, projectToolPayload, requiredDataClassForTool } from "./tool-projection";

export { resolveTurnRefs, UnknownTurnRefError, type TurnRefEntry, type TurnRefMap };

const UUID_GLOBAL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL_GLOBAL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SECRET_GLOBAL = /\b(?:sk-[a-zA-Z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,})\b/gi;

const MAX_FIELD_STRING = 400;
const MESSAGE_FRAMING_CHARS = 24;

const ALLOWED_TOOL_INPUT_KEYS = new Set([
  "query", "volumeml", "vintage", "packagekind", "days", "openingat", "cutoff", "limit",
  ...ENTITY_ID_KEYS,
]);

export type RedactedMessage = Readonly<{ role: ModelMessage["role"]; text: string; callId?: string }>;
export type RedactedToolOffer = Readonly<{ name: string; description: string; inputJsonSchema: Record<string, unknown> }>;

export type RedactedOutboundPayload = Readonly<{
  systemPrompt: string;
  messages: readonly RedactedMessage[];
  tools: readonly RedactedToolOffer[];
  refMap: TurnRefMap;
  totalChars: number;
  truncatedHistory: boolean;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function contextPrivateIds(context: AgentContext): Set<string> {
  const ids = [
    context.actor?.userId, context.actor?.memberId, context.actor?.grantRevision,
    context.place?.businessId, context.place?.venueId, context.conversation?.id, context.policyRevision,
  ];
  return new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0).map(canonicalId));
}

function scrubString(text: string, registry: RefRegistry, privateIds: ReadonlySet<string>, maxLen = MAX_FIELD_STRING): string {
  let out = text.replace(EMAIL_GLOBAL, "[redacted-email]").replace(SECRET_GLOBAL, "[redacted-secret]");
  out = out.replace(UUID_GLOBAL, (match) => {
    const canon = canonicalId(match);
    if (privateIds.has(canon)) return "[redacted-id]";
    return registry.lookupToken(canon) ?? "[redacted-id]";
  });
  for (const priv of privateIds) {
    if (priv.length >= 6 && out.includes(priv)) out = out.split(priv).join("[redacted-id]");
  }
  return out.length > maxLen ? `${out.slice(0, Math.max(0, maxLen - 3))}...` : out;
}

function sanitizeToolInput(input: unknown, registry: RefRegistry, privateIds: ReadonlySet<string>): Record<string, unknown> {
  if (!isRecord(input)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(input)) {
    const norm = normalizeKey(key);
    if (!ALLOWED_TOOL_INPUT_KEYS.has(norm)) continue;
    if (ENTITY_ID_KEYS.has(norm)) {
      if (typeof entry === "string") {
        const token = registry.lookupToken(entry);
        if (token) out[key] = token;
      }
      continue;
    }
    if (typeof entry === "string") out[key] = scrubString(entry, registry, privateIds);
    else if (typeof entry === "number" && Number.isFinite(entry)) out[key] = entry;
    else if (typeof entry === "boolean") out[key] = entry;
  }
  return out;
}

function buildMessageToolMap(messages: readonly ModelMessage[]): Map<number, string> {
  const byCallId = new Map<string, string>();
  const byIndex = new Map<number, string>();
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (message.role === "assistant" && message.callId) {
      const parsed = safeJsonParse(message.text);
      if (isRecord(parsed) && typeof parsed.tool === "string" && parsed.tool.trim().length > 0) {
        byCallId.set(message.callId, parsed.tool.trim());
      }
    } else if (message.role === "tool" && message.callId) {
      const resolved = byCallId.get(message.callId);
      if (resolved) byIndex.set(i, resolved);
    }
  }
  return byIndex;
}

function buildSystemPrompt(context: AgentContext, allowedClasses: ReadonlySet<AllowedDataClass>, registry: RefRegistry): string {
  const lines = [
    "You are the Terroir inventory assistant. Choose exactly one action per step: reply with text, call one offered read-only tool, or call terroir_propose with a proposal intent.",
    "Use only opaque ref_N tokens from this turn for entity IDs. Never invent IDs, quantities, or costs.",
  ];
  if (allowedClasses.has("screen_route") && typeof context.screen?.route === "string") {
    lines.push(`Screen route: ${context.screen.route.split("?")[0].replace(UUID_GLOBAL, "[id]").slice(0, 120)}`);
  }
  if (allowedClasses.has("entity_ref") && context.screen?.entity) {
    const token = registry.lookupToken(context.screen.entity.id);
    if (token) lines.push(`Focused entity: ${context.screen.entity.kind} (${token})`);
  }
  return lines.join("\n");
}

const WITHHELD_WINE_ANSWER = "This answer was about recorded wine facts, which are not shared here.";

function redactMessage(
  message: ModelMessage,
  index: number,
  registry: RefRegistry,
  privateIds: ReadonlySet<string>,
  allowedClasses: ReadonlySet<AllowedDataClass>,
  messageToolMap: ReadonlyMap<number, string>,
  withheld: ReadonlySet<number>,
): RedactedMessage | null {
  if (message.role === "tool") {
    const parsed = safeJsonParse(message.text);
    const parsedObj = isRecord(parsed) ? parsed : null;
    const toolName = messageToolMap.get(index);
    if (!toolName || !parsedObj || !isToolPermitted(toolName, allowedClasses)) return null;
    const scrub = (text: string, maxLen?: number) => scrubString(text, registry, privateIds, maxLen);
    const cleanText = JSON.stringify(projectToolPayload(toolName, parsedObj, registry, scrub));
    return message.callId ? { role: "tool", text: cleanText, callId: message.callId } : { role: "tool", text: cleanText };
  }
  if (message.role === "assistant" && message.callId) {
    const parsed = safeJsonParse(message.text);
    if (isRecord(parsed) && typeof parsed.tool === "string") {
      const toolName = parsed.tool.trim();
      if (!isToolPermitted(toolName, allowedClasses)) return null;
      const cleanInput = sanitizeToolInput(parsed.input, registry, privateIds);
      return { role: "assistant", text: JSON.stringify({ tool: toolName, input: cleanInput }), callId: message.callId };
    }
  }
  if (!allowedClasses.has("conversation_text")) return null;
  // Data a venue keeps here stays here after it was said in an earlier answer too.
  const cleanText = withheld.has(index) ? WITHHELD_WINE_ANSWER : scrubString(message.text, registry, privateIds, 2000);
  return message.callId ? { role: message.role, text: cleanText, callId: message.callId } : { role: message.role, text: cleanText };
}

/** A tool whose results this policy would drop is not offered, or the model would keep asking for what it can't see. */
const isOfferable = (toolName: string, allowed: ReadonlySet<AllowedDataClass>) => requiredDataClassForTool(toolName) === null || isToolPermitted(toolName, allowed);

function sanitizeTools(tools: readonly ModelToolSpec[], allowed: ReadonlySet<AllowedDataClass>): RedactedToolOffer[] {
  return tools.filter((tool) => isOfferable(tool.name, allowed)).slice(0, 24).map((tool) => ({
    name: tool.name.slice(0, 128),
    description: tool.description.slice(0, 400),
    inputJsonSchema: isRecord(tool.inputJsonSchema)
      ? tool.inputJsonSchema
      : { type: "object", properties: {} },
  }));
}

/**
 * Builds an explicit, bounded outbound LLM payload from `ModelInput`. Enforces
 * tenant data-class consent by originating tool, projects permitted fields
 * explicitly, strips private costs/receipts/invoices/emails/secrets, and maps
 * authorized entity IDs to turn-local `ref_N` tokens.
 */
export function buildRedactedOutboundPayload(
  input: ModelInput,
  policy: Pick<TenantProviderPolicy, "allowedDataClasses" | "maxOutboundChars">,
): RedactedOutboundPayload {
  const maxChars = Math.max(1, Math.floor(policy.maxOutboundChars || DEFAULT_MAX_OUTBOUND_CHARS));
  const allowedClasses = new Set<AllowedDataClass>(policy.allowedDataClasses);
  const privateIds = contextPrivateIds(input.context);
  const registry = createRefRegistry();
  const messageToolMap = buildMessageToolMap(input.messages);

  if (allowedClasses.has("entity_ref") && input.context.screen?.entity?.id) {
    const canon = canonicalId(input.context.screen.entity.id);
    if (!privateIds.has(canon)) registry.register(canon);
  }
  for (let i = 0; i < input.messages.length; i += 1) {
    const message = input.messages[i];
    if (message.role !== "tool") continue;
    const parsed = safeJsonParse(message.text);
    const parsedObj = isRecord(parsed) ? parsed : null;
    const toolName = messageToolMap.get(i);
    if (toolName && parsedObj && isToolPermitted(toolName, allowedClasses)) {
      collectToolRefs(toolName, parsedObj, registry, privateIds);
    }
  }

  let systemPrompt = buildSystemPrompt(input.context, allowedClasses, registry);
  if (systemPrompt.length > maxChars) systemPrompt = systemPrompt.slice(0, maxChars);

  const withheld = allowedClasses.has("wine_facts") ? new Set<number>() : wineFactReplies(input.messages);
  const allRedacted = input.messages
    .map((m, i) => redactMessage(m, i, registry, privateIds, allowedClasses, messageToolMap, withheld))
    .filter((m): m is RedactedMessage => m !== null);

  const budgetForMessages = Math.max(0, maxChars - systemPrompt.length);
  const keptReversed: RedactedMessage[] = [];
  let usedChars = 0;
  let truncatedHistory = false;

  for (let i = allRedacted.length - 1; i >= 0; i -= 1) {
    const msg = allRedacted[i];
    const cost = msg.text.length + MESSAGE_FRAMING_CHARS;
    if (usedChars + cost <= budgetForMessages) {
      keptReversed.push(msg);
      usedChars += cost;
      continue;
    }
    if (keptReversed.length === 0 && budgetForMessages > 0) {
      const avail = Math.max(0, budgetForMessages - MESSAGE_FRAMING_CHARS);
      const clipped = avail >= 4 ? `${msg.text.slice(0, avail - 3)}...` : msg.text.slice(0, avail);
      keptReversed.push(msg.callId ? { role: msg.role, text: clipped, callId: msg.callId } : { role: msg.role, text: clipped });
    }
    truncatedHistory = true;
    break;
  }

  const messages = keptReversed.reverse();
  const totalChars = systemPrompt.length + messages.reduce((sum, m) => sum + m.text.length, 0);
  return Object.freeze({
    systemPrompt,
    messages: Object.freeze(messages),
    tools: Object.freeze(sanitizeTools(input.tools, allowedClasses)),
    refMap: registry.freeze(),
    totalChars,
    truncatedHistory,
  });
}
