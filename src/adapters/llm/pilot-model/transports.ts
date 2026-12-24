import { parseModelStep, type ModelStep } from "@/domains/agents/model";
import { PROPOSE_TOOL_NAME, type RedactedToolOffer } from "./offered-tools";
import { DEFAULT_DEADLINE_MS, type ServerProviderConfig } from "./policy";
import type { RedactedMessage, RedactedOutboundPayload } from "./redact-payload";

const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 1024;

/** Every tool in the request. `terroir_propose` is there only when this person may have something prepared. */
const toolsOf = (payload: RedactedOutboundPayload): RedactedToolOffer[] =>
  (payload.proposeTool ? [...payload.tools, payload.proposeTool] : [...payload.tools]);
export type ProviderTransportErrorCode =
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "malformed_response"
  | "multi_tool_response"
  | "unoffered_tool";

export class ProviderTransportError extends Error {
  readonly code: ProviderTransportErrorCode;
  readonly status?: number;
  constructor(code: ProviderTransportErrorCode, message: string, status?: number) {
    super(message);
    this.name = "ProviderTransportError";
    this.code = code;
    this.status = status;
  }
}

export type ExecuteProviderStepInput = Readonly<{
  config: ServerProviderConfig;
  payload: RedactedOutboundPayload;
  deadlineMs: number;
  fetchImpl?: typeof fetch;
  /** The person's Stop. It cancels the request and rejects with its own reason, never as a timeout. */
  signal?: AbortSignal;
}>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function buildEndpoint(baseUrl: string, suffix: "/messages" | "/chat/completions"): string {
  const cleaned = baseUrl.replace(/\/+$/, "");
  return cleaned.endsWith("/v1") ? `${cleaned}${suffix}` : `${cleaned}/v1${suffix}`;
}

function parseAssistantToolCall(message: RedactedMessage): { tool: string; input: Record<string, unknown> } | null {
  if (message.role !== "assistant" || !message.callId) return null;
  try {
    const parsed: unknown = JSON.parse(message.text);
    if (!isPlainObject(parsed) || typeof parsed.tool !== "string" || !isPlainObject(parsed.input)) return null;
    return { tool: parsed.tool, input: parsed.input };
  } catch {
    return null;
  }
}

function buildAnthropicBody(config: ServerProviderConfig, payload: RedactedOutboundPayload): Record<string, unknown> {
  const seen = new Set<string>();
  const messages: Array<{ role: "user" | "assistant"; content: unknown }> = [];
  for (const msg of payload.messages) {
    const call = parseAssistantToolCall(msg);
    if (call && msg.callId) {
      seen.add(msg.callId);
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: msg.callId, name: call.tool, input: call.input }] });
    } else if (msg.role === "tool") {
      messages.push(msg.callId && seen.has(msg.callId)
        ? { role: "user", content: [{ type: "tool_result", tool_use_id: msg.callId, content: msg.text }] }
        : { role: "user", content: `[tool output] ${msg.text}` });
    } else {
      messages.push({ role: msg.role, content: msg.text });
    }
  }
  const tools = toolsOf(payload).map((t) => ({ name: t.name, description: t.description, input_schema: t.inputJsonSchema }));
  return {
    model: config.model, max_tokens: DEFAULT_MAX_TOKENS, system: payload.systemPrompt, messages,
    // One step is one decision, so the model may call one tool at most. A choice without tools is refused by the provider.
    ...(tools.length > 0 ? { tools, tool_choice: { type: "auto", disable_parallel_tool_use: true } } : {}),
  };
}

function buildOpenAiBody(config: ServerProviderConfig, payload: RedactedOutboundPayload): Record<string, unknown> {
  const seen = new Set<string>();
  const messages: Array<Record<string, unknown>> = [{ role: "system", content: payload.systemPrompt }];
  for (const msg of payload.messages) {
    const call = parseAssistantToolCall(msg);
    if (call && msg.callId) {
      seen.add(msg.callId);
      messages.push({
        role: "assistant",
        content: null,
        tool_calls: [{ id: msg.callId, type: "function", function: { name: call.tool, arguments: JSON.stringify(call.input) } }],
      });
    } else if (msg.role === "tool") {
      messages.push(msg.callId && seen.has(msg.callId)
        ? { role: "tool", tool_call_id: msg.callId, content: msg.text }
        : { role: "user", content: `[tool output] ${msg.text}` });
    } else {
      messages.push({ role: msg.role, content: msg.text });
    }
  }
  const tools = toolsOf(payload).map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.inputJsonSchema },
  }));
  return { model: config.model, max_tokens: DEFAULT_MAX_TOKENS, messages, ...(tools.length > 0 ? { tools, parallel_tool_calls: false } : {}) };
}

function validateToolDecision(callId: string, name: string, input: unknown, offeredNames: ReadonlySet<string>): ModelStep {
  if (!callId.trim() || !isPlainObject(input)) {
    throw new ProviderTransportError("malformed_response", "Provider tool call is missing a valid id or object input.");
  }
  if (!offeredNames.has(name)) throw new ProviderTransportError("unoffered_tool", "Provider called a tool it was not offered.");
  if (name === PROPOSE_TOOL_NAME) {
    if (!isPlainObject(input.intent) || Object.keys(input.intent).length === 0) {
      throw new ProviderTransportError("malformed_response", "Provider proposal step is missing an intent object.");
    }
    return parseModelStep({ kind: "propose", intent: input.intent });
  }
  return parseModelStep({ kind: "tool", callId, name, input });
}

/**
 * A refusal, an empty reply and a reply that ran out of room are each answered with
 * one plain sentence. A cut-off reply may be missing the part that matters, so it is
 * never shown; none of the three spends the turn's fault budget or is tried again.
 */
export const PROVIDER_REFUSED_TEXT = "The model declined to answer that. Try asking it another way, or open the screen for the exact figures.";
export const PROVIDER_EMPTY_TEXT = "I didn’t get an answer to that. Please ask again.";
export const PROVIDER_CUT_OFF_TEXT = "The answer ran too long and was cut off, so I’m not showing it. Try a narrower question.";
const said = (text: string): ModelStep => parseModelStep({ kind: "say", text });
const NOTICES: ReadonlySet<string> = new Set([PROVIDER_REFUSED_TEXT, PROVIDER_EMPTY_TEXT, PROVIDER_CUT_OFF_TEXT]);
/** Whether a say step is one of the three sentences above, which the code wrote about the provider, not the provider about the records. */
export const isProviderNotice = (step: ModelStep): boolean => step.kind === "say" && NOTICES.has(step.text);

function parseAnthropicResponse(body: unknown, offeredNames: ReadonlySet<string>): ModelStep {
  if (!isPlainObject(body)) throw new ProviderTransportError("malformed_response", "Anthropic response missing content blocks.");
  // The ending is read first: a refusal may carry no content at all.
  if (body.stop_reason === "refusal") return said(PROVIDER_REFUSED_TEXT);
  if (body.stop_reason === "max_tokens") return said(PROVIDER_CUT_OFF_TEXT);
  if (!Array.isArray(body.content)) throw new ProviderTransportError("malformed_response", "Anthropic response missing content blocks.");
  const toolBlocks: Array<Record<string, unknown>> = [];
  const texts: string[] = [];
  for (const block of body.content) {
    if (!isPlainObject(block) || typeof block.type !== "string") {
      throw new ProviderTransportError("malformed_response", "Anthropic response contains an invalid content block.");
    }
    if (block.type === "tool_use") toolBlocks.push(block);
    else if (block.type === "text") {
      if (typeof block.text !== "string") throw new ProviderTransportError("malformed_response", "Anthropic text block has no text.");
      texts.push(block.text);
    }
  }
  if (toolBlocks.length > 1) throw new ProviderTransportError("multi_tool_response", "Provider returned multiple tool calls.");
  if (toolBlocks.length === 1) {
    const block = toolBlocks[0];
    if (typeof block.id !== "string" || typeof block.name !== "string") {
      throw new ProviderTransportError("malformed_response", "Anthropic tool_use block missing id or name.");
    }
    return validateToolDecision(block.id, block.name, block.input, offeredNames);
  }
  const text = texts.join("\n").trim();
  if (!text) return said(PROVIDER_EMPTY_TEXT);
  return parseModelStep({ kind: "say", text });
}

/** The text parts of a structured OpenAI content array, joined; any other part kind is ignored, a part with no text is malformed. */
function openAiParts(parts: readonly unknown[]): string {
  const texts: string[] = [];
  for (const part of parts) {
    if (!isPlainObject(part) || typeof part.type !== "string") throw new ProviderTransportError("malformed_response", "OpenAI content part is invalid.");
    if (part.type !== "text") continue;
    if (typeof part.text !== "string") throw new ProviderTransportError("malformed_response", "OpenAI text part has no text.");
    texts.push(part.text);
  }
  return texts.join("\n").trim();
}

function parseOpenAiResponse(body: unknown, offeredNames: ReadonlySet<string>): ModelStep {
  if (!isPlainObject(body) || !Array.isArray(body.choices) || body.choices.length === 0) {
    throw new ProviderTransportError("malformed_response", "OpenAI response missing choices.");
  }
  const first = body.choices[0];
  if (!isPlainObject(first)) throw new ProviderTransportError("malformed_response", "OpenAI response missing choice message.");
  // The ending is read first: a filtered reply may carry no message at all.
  if (first.finish_reason === "content_filter") return said(PROVIDER_REFUSED_TEXT);
  if (first.finish_reason === "length") return said(PROVIDER_CUT_OFF_TEXT);
  if (!isPlainObject(first.message)) throw new ProviderTransportError("malformed_response", "OpenAI response missing choice message.");
  const message = first.message;
  if (typeof message.refusal === "string" && message.refusal.trim().length > 0) return said(PROVIDER_REFUSED_TEXT);
  const rawCalls = message.tool_calls;
  if (rawCalls !== undefined && rawCalls !== null) {
    if (!Array.isArray(rawCalls)) throw new ProviderTransportError("malformed_response", "OpenAI tool_calls must be an array.");
    if (rawCalls.length > 1) throw new ProviderTransportError("multi_tool_response", "Provider returned multiple tool calls.");
    if (rawCalls.length === 1) {
      const call = rawCalls[0];
      if (!isPlainObject(call) || typeof call.id !== "string" || !isPlainObject(call.function) || typeof call.function.name !== "string") {
        throw new ProviderTransportError("malformed_response", "OpenAI tool call missing id or function.");
      }
      let parsedArgs: unknown;
      try {
        parsedArgs = typeof call.function.arguments === "string" ? JSON.parse(call.function.arguments) : call.function.arguments;
      } catch {
        throw new ProviderTransportError("malformed_response", "OpenAI tool call arguments are not valid JSON.");
      }
      return validateToolDecision(call.id, call.function.name, parsedArgs, offeredNames);
    }
  }
  const content = message.content;
  if (content !== undefined && content !== null && typeof content !== "string" && !Array.isArray(content)) {
    throw new ProviderTransportError("malformed_response", "OpenAI message content is not text.");
  }
  const text = Array.isArray(content) ? openAiParts(content) : (content ?? "").trim();
  if (!text) return said(PROVIDER_EMPTY_TEXT);
  return parseModelStep({ kind: "say", text });
}

function isAbortError(signal: AbortSignal, error: unknown): boolean {
  return signal.aborted || (error instanceof Error && error.name === "AbortError");
}

function readResponseTextWithAbort(response: Response, signal: AbortSignal): Promise<string> {
  if (signal.aborted) return Promise.reject(new ProviderTransportError("timeout", "Provider request exceeded deadline."));
  return new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      void response.body?.cancel().catch(() => {});
      reject(new ProviderTransportError("timeout", "Provider request exceeded deadline."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    response.text().then(
      (text) => { signal.removeEventListener("abort", onAbort); resolve(text); },
      (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

/**
 * Executes one server-side outbound model step over Anthropic Messages API or
 * OpenAI-compatible Chat Completions API with redirect denial, an AbortController
 * deadline active through body read, and strict single-decision validation.
 */
export async function executeProviderStep(input: ExecuteProviderStepInput): Promise<ModelStep> {
  const { config, payload } = input;
  const fetchFn = input.fetchImpl ?? fetch;
  const deadlineMs = Math.max(1, Math.floor(input.deadlineMs || DEFAULT_DEADLINE_MS));
  const isAnthropic = config.provider === "anthropic";
  const url = buildEndpoint(config.baseUrl, isAnthropic ? "/messages" : "/chat/completions");
  const headers: Record<string, string> = isAnthropic
    ? { "content-type": "application/json", "x-api-key": config.apiKey, "anthropic-version": ANTHROPIC_VERSION }
    : { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` };
  const requestBody = isAnthropic ? buildAnthropicBody(config, payload) : buildOpenAiBody(config, payload);

  input.signal?.throwIfAborted();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadlineMs);
  const stop = () => controller.abort();
  input.signal?.addEventListener("abort", stop, { once: true });
  let rawText: string;
  try {
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: "POST", headers, body: JSON.stringify(requestBody), signal: controller.signal, redirect: "error",
      });
    } catch (error) {
      if (isAbortError(controller.signal, error)) throw new ProviderTransportError("timeout", "Provider request exceeded deadline.");
      throw new ProviderTransportError("unavailable", "Provider transport request failed.");
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 429) throw new ProviderTransportError("rate_limited", "Provider rate limited the request.", 429);
      throw new ProviderTransportError("unavailable", `Provider responded with HTTP ${response.status}.`, response.status);
    }
    try {
      rawText = await readResponseTextWithAbort(response, controller.signal);
    } catch (error) {
      if (error instanceof ProviderTransportError) throw error;
      if (isAbortError(controller.signal, error)) throw new ProviderTransportError("timeout", "Provider request exceeded deadline.");
      throw new ProviderTransportError("unavailable", "Provider response body stream failed.");
    }
  } catch (error) {
    input.signal?.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", stop);
  }

  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    throw new ProviderTransportError("malformed_response", "Provider response body was not valid JSON.");
  }
  const offeredNames = new Set(toolsOf(payload).map((tool) => tool.name));
  return isAnthropic ? parseAnthropicResponse(json, offeredNames) : parseOpenAiResponse(json, offeredNames);
}
