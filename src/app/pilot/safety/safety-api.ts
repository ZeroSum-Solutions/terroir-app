import { z } from "zod";

import {
  isSafetyRefusal, matchesSafetyResult, SAFETY_REFUSALS, safetyResultSchema, type SafetyRefusalCode, type SafetyRequest, type SafetyResult,
} from "@/domains/pilot/safety/port";

export const SAFETY_API = "/api/pilot/safety";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;

/** `unknown`: it may have been saved. The same request, with its key, can be sent again without doing it twice. */
export type Refused = { ok: false; code: SafetyRefusalCode | "not_ready" | "refused" | "unknown"; words: string };
export type Sent<T> = { ok: true; value: T } | Refused;

const UNKNOWN: Refused = {
  ok: false, code: "unknown",
  words: "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.",
};
const refusalSchema = z.object({ code: z.string() });

function refusedWith(status: number, body: unknown): Refused {
  const code = refusalSchema.safeParse(body).data?.code ?? "";
  if (isSafetyRefusal(code)) return { ok: false, code, words: SAFETY_REFUSALS[code].message };
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  if (status === 408 || status >= 500) return UNKNOWN;
  return { ok: false, code: "refused", words: "Terroir didn’t accept this, so nothing was saved. Reload the page and try again." };
}

/** Never throws. An answer that doesn't prove the request was carried out counts as unknown. */
export async function sendSafety(request: SafetyRequest): Promise<Sent<SafetyResult>> {
  try {
    const response = await fetch(SAFETY_API, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    if (!response.ok) return refusedWith(response.status, await response.json().catch(() => null));
    const result = safetyResultSchema.safeParse(await response.json());
    return result.success && matchesSafetyResult(request, result.data) ? { ok: true, value: result.data } : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

/** A typed or pasted note as the port takes it: a tab is a space, and control characters and half letters go. Null when nothing is left. */
export function tidyNote(typed: string): string | null {
  return typed.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, "").trim() || null;
}
