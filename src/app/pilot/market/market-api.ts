import { z } from "zod";

import {
  isMarketRefusal, MARKET_REFUSALS, marketResultSchema, marketViewAnswerSchema, matchesMarketResult, type MarketCommand, type MarketQuery, type MarketRead,
  type MarketRefusalCode, type MarketResult,
} from "@/domains/pilot/market/port";
import { AGE_RULE } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED, gateRefusalSchema, NOT_ALLOWED } from "@/lib/pilot/account-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const MARKET_API = "/api/pilot/market";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;

/** `unknown`: no answer, or one that proves nothing. A command may have been carried out then. Sent again with its key, it is done once. */
export type Refused = { ok: false; code: MarketRefusalCode | "not_ready" | "refused" | "unknown"; words: string };
export type Sent<T> = { ok: true; value: T } | Refused;

const NOT_READY: Refused = { ok: false, code: "not_ready", words: "This part of Terroir is not ready yet." };
const MAYBE_SAVED: Refused = {
  ok: false, code: "unknown", words: "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.",
};
/** For a refused second try when the first got no clear answer. */
export const STILL_UNSURE = "This try was refused, and we still don’t know if the first one was saved. Look at this page again before you send it once more.";
const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
export const SIGNED_OUT: Refused = { ok: false, code: "SETUP_AUTH_REQUIRED", words: MARKET_REFUSALS.SETUP_AUTH_REQUIRED.message };
/** For an answer that was made for another account. */
export const NOT_THEIRS: Refused = { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
/** What a read can be refused with, in words for a read: those of the port also speak of what was not saved. */
const READ_WORDS: Partial<Record<MarketRefusalCode, string>> = {
  SETUP_AUTH_REQUIRED: MARKET_REFUSALS.SETUP_AUTH_REQUIRED.message,
  SETUP_ACTOR_DISABLED: "This account is turned off, so we can’t show this.",
  PEOPLE_NOT_JOINED: MARKET_REFUSALS.PEOPLE_NOT_JOINED.message,
  PEOPLE_AGE_NEEDED: `Confirm that you are ${AGE_RULE.minimumAge} or older to see this.`,
  MARKET_REQUEST_INVALID: "This address isn’t right, so there is nothing to show.",
  MARKET_NOT_FOUND: MARKET_REFUSALS.MARKET_NOT_FOUND.message,
  SAFETY_NOT_OPEN: "Listing a bottle isn’t open yet.",
};

/** The code of a refusal, or null when the answer says nothing for sure. A 401 needs none. */
async function codeIn(response: Response): Promise<MarketRefusalCode | "not_ready" | "not_allowed" | null> {
  const body: unknown = await response.json().catch(() => null);
  const code = z.object({ code: z.string() }).safeParse(body).data?.code ?? (response.status === 401 ? "SETUP_AUTH_REQUIRED" : "");
  if (code === "not_ready" || isMarketRefusal(code)) return code;
  // The app's own gate answers without a code, before the route runs.
  return response.status === 403 && (code === "NOT_ALLOWED" || gateRefusalSchema.safeParse(body).success) ? "not_allowed" : null;
}

export type ResultOf<C extends MarketCommand> = Extract<MarketResult, { kind: C["kind"] }>;

/** Never throws. An answer that doesn't prove that this very command was carried out counts as unknown. */
export async function sendMarket<C extends MarketCommand>(accountId: string, operationKey: string, command: C): Promise<Sent<ResultOf<C>>> {
  const request = { version: 1 as const, accountId, operationKey, command };
  try {
    const response = await fetch(MARKET_API, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    if (!response.ok) {
      const code = await codeIn(response);
      if (code === "not_ready") return { ...NOT_READY, words: `${NOT_READY.words} Nothing was saved.` };
      if (code === "not_allowed") return { ok: false, code: "refused", words: NOT_ALLOWED };
      return code === null ? MAYBE_SAVED : { ok: false, code, words: `${MARKET_REFUSALS[code].message}${code === "MARKET_NOT_FOUND" ? " Nothing was saved." : ""}` };
    }
    const result = marketResultSchema.safeParse(await response.json());
    return result.success && matchesMarketResult(request, result.data) ? { ok: true, value: result.data as ResultOf<C> } : MAYBE_SAVED;
  } catch {
    return MAYBE_SAVED;
  }
}

/** Never throws, except for the caller's own stop. An answer that was made for another account is never shown. */
export async function loadMarket<Q extends MarketQuery>(query: Q, accountId: string, signal: AbortSignal): Promise<Sent<MarketRead<Q["view"]>>> {
  try {
    const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const response = await readFetch(`${MARKET_API}?${new URLSearchParams(given)}`, { cache: "no-store", signal });
    if (!response.ok) {
      const code = await codeIn(response);
      signal.throwIfAborted();
      if (code === "not_ready") return NOT_READY;
      const words = code === null || code === "not_allowed" ? undefined : READ_WORDS[code];
      return words === undefined ? NOT_READ : { ok: false, code: code as MarketRefusalCode, words };
    }
    const answer = marketViewAnswerSchema(query.view).safeParse(await response.json());
    if (!answer.success) return NOT_READ;
    if (answer.data.accountId !== accountId) return NOT_THEIRS;
    return { ok: true, value: answer.data.body as MarketRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
