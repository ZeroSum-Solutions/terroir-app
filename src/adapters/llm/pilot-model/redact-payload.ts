import { canonicalId, type AgentContext } from "@/domains/agents/context";
import { wineFactReplies } from "@/domains/agents/conversation/read-labels";
import { MODEL_FAULT_CODES, type ModelFaultCode, type TurnFailure } from "@/domains/agents/conversation/ports";
import type { ModelInput, ModelMessage } from "@/domains/agents/model";
import type { ToolRefusalCode } from "@/domains/agents/tools";
import { fitMessages, type OutboundItem, type RedactedMessage } from "./fit-messages";
import { offeredProposeTool, offeredReadTools, type RedactedToolOffer } from "./offered-tools";
import { DEFAULT_MAX_OUTBOUND_CHARS, type AllowedDataClass, type TenantProviderPolicy } from "./policy";
import {
  collectShownTokens,
  createRefRegistry,
  ENTITY_ID_KEYS,
  normalizeKey,
  onlyTokens,
  resolveTurnRefs,
  UnknownTurnRefError,
  type RefRegistry,
  type TurnRefEntry,
  type TurnRefMap,
} from "./ref-map";
import { buildSystemPrompt, placeLines } from "./system-prompt";
import { collectToolRefs, isToolPermitted, projectToolPayload } from "./tool-projection";

export { resolveTurnRefs, UnknownTurnRefError, type RedactedMessage, type RedactedToolOffer, type TurnRefEntry, type TurnRefMap };

const UUID_GLOBAL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL_GLOBAL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SECRET_GLOBAL = /\b(?:sk-[a-zA-Z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,})\b/gi;

const MAX_FIELD_STRING = 400;
const MAX_HISTORY_TEXT = 2000;

const ALLOWED_TOOL_INPUT_KEYS = new Set([
  "query", "volumeml", "vintage", "packagekind", "days", "openingat", "cutoff", "limit", "openonly",
  ...ENTITY_ID_KEYS,
]);

export type RedactedOutboundPayload = Readonly<{
  systemPrompt: string;
  messages: readonly RedactedMessage[];
  tools: readonly RedactedToolOffer[];
  /** Null when this person may have nothing prepared here. */
  proposeTool: RedactedToolOffer | null;
  /** Only the tokens this payload shows. A token for a row that was read but not sent isn't in it. */
  refMap: TurnRefMap;
  /** False when the question can't be sent whole. Then there are no messages, and nothing may be sent. */
  questionFits: boolean;
  /** The calls of this turn whose results the model doesn't get in full. */
  cutCallIds: readonly string[];
  /** What `maxOutboundChars` limits: the messages and the lines about the screen, as sent. */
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

/** Every word a fault may carry. The turn writes these itself; anything else in their place is never sent. */
const FAULT_REASONS: ReadonlySet<unknown> = new Set<TurnFailure>(["invalid_step", "unknown_tool", "tool_error"]);
const FAULT_CODES: ReadonlySet<unknown> = new Set<ToolRefusalCode | ModelFaultCode>([
  ...MODEL_FAULT_CODES, "unknown_tool", "invalid_input", "invalid_output", "missing_evidence", "stock_changed", "unavailable",
]);

/** A fault the turn told the model about: exactly its reason and code, or null when the message is something else. */
function faultText(parsed: Record<string, unknown> | null): string | null {
  if (!parsed || !FAULT_REASONS.has(parsed.error)) return null;
  return JSON.stringify(FAULT_CODES.has(parsed.code) ? { error: parsed.error, code: parsed.code } : { error: parsed.error });
}

const WITHHELD_WINE_ANSWER = "This answer was about recorded wine facts, which are not shared here.";

function redactMessage(
  message: ModelMessage,
  index: number,
  registry: RefRegistry,
  privateIds: ReadonlySet<string>,
  allowedClasses: ReadonlySet<AllowedDataClass>,
  messageToolMap: ReadonlyMap<number, string>,
  current: boolean,
  wineAnswer: boolean,
): OutboundItem | null {
  const { callId } = message;
  if (message.role === "tool") {
    const parsed = safeJsonParse(message.text);
    const parsedObj = isRecord(parsed) ? parsed : null;
    const toolName = messageToolMap.get(index);
    const sent = toolName !== undefined && isToolPermitted(toolName, allowedClasses);
    const fault = faultText(parsedObj);
    // A fault says nothing about a record, so it is sent even when no call it belongs to was.
    if (fault) return sent && callId ? { kind: "result", message: { role: "tool", text: fault, callId } } : { kind: "fault", message: { role: "tool", text: fault } };
    if (!sent || !parsedObj) return null;
    const scrub = (text: string, maxLen?: number) => scrubString(text, registry, privateIds, maxLen);
    const payload = projectToolPayload(toolName, parsedObj, registry, scrub);
    return { kind: "result", payload, message: { role: "tool", text: JSON.stringify(payload), ...(callId ? { callId } : {}) } };
  }
  if (message.role === "assistant" && callId) {
    const parsed = safeJsonParse(message.text);
    if (isRecord(parsed) && typeof parsed.tool === "string") {
      const toolName = parsed.tool.trim();
      if (!isToolPermitted(toolName, allowedClasses)) return null;
      const cleanInput = sanitizeToolInput(parsed.input, registry, privateIds);
      return { kind: "call", message: { role: "assistant", text: JSON.stringify({ tool: toolName, input: cleanInput }), callId } };
    }
  }
  if (!allowedClasses.has("conversation_text")) return null;
  // Data a venue keeps here stays here after it was said in an earlier answer too.
  const text = wineAnswer ? WITHHELD_WINE_ANSWER : scrubString(message.text, registry, privateIds, current ? Infinity : MAX_HISTORY_TEXT);
  return { kind: "text", message: { role: message.role, text, ...(callId ? { callId } : {}) } };
}

/**
 * Builds an explicit, bounded outbound LLM payload from `ModelInput`. Enforces
 * tenant data-class consent by originating tool, projects permitted fields
 * explicitly, strips private costs/receipts/invoices/emails/secrets, and maps
 * authorized entity IDs to turn-local `ref_N` tokens.
 *
 * `maxOutboundChars` limits everything that comes from the venue or the person,
 * measured as it goes on the wire: the messages and the lines about the screen.
 * The fixed rules and tool definitions are the same for every venue, hold no
 * record, and come on top; counting them would only take room from the answer.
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

  const place = placeLines(input.context, allowedClasses, registry);
  const placeChars = place.reduce((sum, line) => sum + line.length + 1, 0);
  const question = input.messages.findLastIndex((message) => message.role === "user");
  const wineAnswers = allowedClasses.has("wine_facts") ? new Set<number>() : wineFactReplies(input.messages);
  const redacted = input.messages.map((message, i) => redactMessage(message, i, registry, privateIds, allowedClasses, messageToolMap, i === question, wineAnswers.has(i)));
  const items = redacted.filter((item): item is OutboundItem => item !== null);
  const withheld = input.messages.flatMap((message, i) => (i > question && message.role === "tool" && message.callId && !redacted[i] ? [message.callId] : []));
  const fitted = fitMessages(items, Math.max(0, maxChars - placeChars));

  // Every row got its number above, so a token means the same record in each step. Only the ones really shown may be used.
  const shown = new Set<string>();
  for (const message of fitted.messages) if (message.callId !== undefined) collectShownTokens(safeJsonParse(message.text), shown);
  const named = [...(input.messages[question]?.text.match(UUID_GLOBAL) ?? []), ...(allowedClasses.has("entity_ref") ? [input.context.screen?.entity?.id ?? ""] : [])];
  for (const id of named) {
    const token = registry.lookupToken(id);
    if (token) shown.add(token);
  }

  return Object.freeze({
    systemPrompt: buildSystemPrompt(input.context, allowedClasses, place),
    messages: Object.freeze(fitted.messages),
    tools: Object.freeze(offeredReadTools(input.tools, allowedClasses)),
    proposeTool: offeredProposeTool(input.context, allowedClasses),
    refMap: onlyTokens(shown, registry),
    totalChars: fitted.usedChars + placeChars,
    truncatedHistory: fitted.truncatedHistory,
    questionFits: fitted.questionFits,
    cutCallIds: Object.freeze([...new Set([...fitted.cutCallIds, ...withheld])]),
  });
}
