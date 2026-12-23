import { z, type ZodType } from "zod";

import type { ModelMessage } from "@/domains/agents/model";

/** What one read tool answered in this turn. Nothing before the latest user message is ever looked at. */
export type CurrentTurnRead<T> =
  | { status: "none" }
  | { status: "ok"; output: T; truncated: boolean }
  | { status: "refused"; code: string; note?: string }
  | { status: "error"; error: string };

export function latestUserIndex(messages: readonly ModelMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === "user") return i;
  return -1;
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The calls made to `tool` since the latest user message. */
export function callsTo(messages: readonly ModelMessage[], tool: string): ReadonlySet<string> {
  return new Set(messages.slice(latestUserIndex(messages) + 1).flatMap((message) =>
    (message.role === "assistant" && message.callId && parseJson(message.text)?.tool === tool ? [message.callId] : [])));
}

/** Reads the latest outcome of `tool` produced after the latest user message. */
export function readCurrentTurn<T>(messages: readonly ModelMessage[], tool: string, data: ZodType<T>): CurrentTurnRead<T> {
  const envelope = z.object({ data, truncated: z.boolean() });
  const turn = messages.slice(latestUserIndex(messages) + 1);
  const callIds = callsTo(messages, tool);
  let latest: CurrentTurnRead<T> = { status: "none" };
  for (const message of turn) {
    if (message.role !== "tool") continue;
    const matched = message.callId !== undefined && callIds.has(message.callId);
    const record = parseJson(message.text);
    const ok = envelope.safeParse(record);
    if (ok.success && (matched || callIds.size === 0)) {
      latest = { status: "ok", output: ok.data.data, truncated: ok.data.truncated };
      continue;
    }
    if (!matched) continue;
    if (typeof record?.refused === "string") {
      latest = { status: "refused", code: record.refused, ...(typeof record.note === "string" ? { note: record.note } : {}) };
    } else {
      // An answer this reader can't follow is still an answer: asking again would only return it again.
      latest = { status: "error", error: typeof record?.error === "string" ? record.error : "unreadable" };
    }
  }
  return latest;
}
