import { z } from "zod";

import {
  isSafetyRefusal, matchesSafetyResult, SAFETY_REFUSALS, SAFETY_VIEWS, safetyResultSchema, type SafetyQuery, type SafetyRead, type SafetyRefusalCode,
  type SafetyRequest, type SafetyResult,
} from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const SAFETY_API = "/api/pilot/safety";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;

/** `unknown`: it may have been saved. The same request, with its key, can be sent again without doing it twice. */
export type Refused = { ok: false; code: SafetyRefusalCode | "not_ready" | "refused" | "unknown"; words: string };
/** Whether the same read may be answered another way soon. The other refusals are about the person, and stay. */
export const mayPass = (code: Refused["code"]) => code === "unknown" || code === "SETUP_AUTH_REQUIRED" || code === ACCOUNT_CHANGED;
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

const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const readAnswerSchema = z.strictObject({ version: z.literal(1), accountId: z.string(), view: z.string(), body: z.unknown() });

/** A read as the route takes it: `view`, then what that view asks for. A case is asked for by the `kind` and `id` of its item. */
export function safetyQueryUrl(query: SafetyQuery): string {
  const { item, ...rest } = "item" in query ? query : { ...query, item: null };
  const given = Object.entries({ ...rest, ...item }).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return `${SAFETY_API}?${new URLSearchParams(given)}`;
}

/** Never throws, except for the caller's own stop. An answer made for another account is never shown. */
export async function readSafety<Q extends SafetyQuery>(query: Q, accountId: string, signal: AbortSignal): Promise<Sent<SafetyRead<Q["view"]>>> {
  try {
    const response = await readFetch(safetyQueryUrl(query), { cache: "no-store", signal });
    if (!response.ok) {
      const refused = refusedWith(response.status, await response.json().catch(() => null));
      // The shared words are also for what was sent. A read saves nothing, so it doesn't speak of that.
      return refused.code === "unknown" || refused.code === "refused" ? NOT_READ : { ...refused, words: refused.words.replace(" Nothing was saved.", "").replace(", so nothing was changed", "") };
    }
    const answer = readAnswerSchema.parse(await response.json());
    if (answer.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
    if (answer.view !== query.view) return NOT_READ;
    return { ok: true, value: SAFETY_VIEWS[query.view].parse(answer.body) as SafetyRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}

/** A typed or pasted note as the port takes it: a tab is a space, and control characters and half letters go. Null when nothing is left. */
export function tidyNote(typed: string): string | null {
  return typed.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, "").trim() || null;
}
