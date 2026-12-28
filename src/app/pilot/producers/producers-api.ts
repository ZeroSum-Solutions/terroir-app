import { z } from "zod";

import {
  isProducerRefusal, matchesProducerResult, PRODUCER_REFUSALS, producerResultSchema, producerViewAnswerSchema, type ProducerQuery, type ProducerRead,
  type ProducerRefusalCode, type ProducerRequest, type ProducerResult,
} from "@/domains/pilot/producers/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const PRODUCERS_API = "/api/pilot/producers";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;

/**
 * `unknown`: no answer, or one that this page can't read. A read can be tried again. What was sent may have been saved, and
 * the same request, with its key, can be sent again without doing it twice. `refused`: not carried out, for no reason we know.
 */
export type Refused = { ok: false; code: ProducerRefusalCode | typeof AGE_NEEDED | "not_ready" | "refused" | "unknown"; words: string };
/** `accountId` is the signed-in account the answer was made for, and null when it is the same for everyone. */
export type Answered<T> = { ok: true; accountId: string | null; value: T } | Refused;

const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const MAYBE_SAVED: Refused = {
  ok: false, code: "unknown",
  words: "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.",
};
const NOT_SAVED: Refused = { ok: false, code: "refused", words: "Terroir didn’t accept this, so nothing was saved. Reload the page and try again." };
/** The sign-in has ended. Some 401s name no code, and what is on the page must go all the same. */
const SIGNED_OUT: Refused = { ok: false, code: "SETUP_AUTH_REQUIRED", words: PRODUCER_REFUSALS.SETUP_AUTH_REQUIRED.message };
const refusalSchema = z.object({ code: z.string(), message: z.string().min(1) });

function refusedWith(status: number, body: unknown): Refused | null {
  if (status === 401) return SIGNED_OUT;
  const { data } = refusalSchema.safeParse(body);
  // The route's own words: some codes are said differently for a read than for something that was not saved.
  return data && (isProducerRefusal(data.code) || data.code === AGE_NEEDED || data.code === "not_ready") ? { ok: false, code: data.code, words: data.message } : null;
}

/** A read as the route takes it: `view`, then what that view asks for. */
export function producerQueryUrl(query: ProducerQuery): string {
  const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return `${PRODUCERS_API}?${new URLSearchParams(given)}`;
}

/** Never throws, except for the caller's own stop. */
export async function readProducers<Q extends ProducerQuery>(query: Q, signal: AbortSignal): Promise<Answered<ProducerRead<Q["view"]>>> {
  try {
    const response = await readFetch(producerQueryUrl(query), { cache: "no-store", signal });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) return refusedWith(response.status, payload) ?? NOT_READ;
    const { accountId, body } = producerViewAnswerSchema(query.view).parse(payload);
    return { ok: true, accountId, value: body as ProducerRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}

/** Never throws. An answer that doesn't prove the request was carried out counts as unknown. */
export async function sendProducers(request: ProducerRequest): Promise<{ ok: true; value: ProducerResult } | Refused> {
  try {
    const response = await fetch(PRODUCERS_API, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) return refusedWith(response.status, payload) ?? (response.status === 408 || response.status === 429 || response.status >= 500 ? MAYBE_SAVED : NOT_SAVED);
    const result = producerResultSchema.safeParse(payload);
    return result.success && matchesProducerResult(request, result.data) ? { ok: true, value: result.data } : MAYBE_SAVED;
  } catch {
    return MAYBE_SAVED;
  }
}

/** Typed or pasted words as the port takes them: a tab is a space, and control characters and half letters go. Null when nothing is left. */
export function tidyWords(typed: string): string | null {
  return typed.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, "").trim() || null;
}
