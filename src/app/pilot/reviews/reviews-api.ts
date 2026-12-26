import { z } from "zod";

import {
  matchesReviewResult, REVIEW_REFUSALS, REVIEW_VIEWS, reviewResultSchema, type ReviewCommand, type ReviewQuery, type ReviewRead, type ReviewResult,
} from "@/domains/pilot/reviews/port";
import { ACCOUNT_CHANGED, gateRefusalSchema, NOT_ALLOWED } from "@/lib/pilot/account-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const REVIEWS_API = "/api/pilot/reviews";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;
/** No answer, or one that proves nothing. A command may have been carried out: sent again with its key, it is done once. */
export const UNKNOWN = "UNKNOWN";

/** The part is not built yet. See `src/lib/pilot/not-ready.ts`. */
const NOT_READY = "not_ready";

export type Refused = { ok: false; code: string; words: string };
export type Sent<T> = { ok: true; value: T } | Refused;

const MAYBE_SAVED: Refused = {
  ok: false, code: UNKNOWN,
  words: "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.",
};
const MAYBE_DELETED: Refused = {
  ok: false, code: UNKNOWN, words: "We didn’t get a clear answer, so we don’t know if your review was deleted. Check the connection and delete it again.",
};
const NOT_READ: Refused = { ok: false, code: UNKNOWN, words: "We couldn’t load this. Check the connection, then try again." };
/** Several lanes can refuse here, each in its own words, so the server's words are the ones to show. */
const refusalSchema = z.object({ code: z.string().min(1), message: z.string().min(1) });

/** A 401 without a code. The command may have been carried out before the sign-in ended, so it keeps its key. */
const SIGNED_OUT: Refused = { ok: false, code: "SETUP_AUTH_REQUIRED", words: REVIEW_REFUSALS.SETUP_AUTH_REQUIRED.message };

/** What the server refused on purpose, or null when the answer says nothing for sure. */
async function refusalIn(response: Response): Promise<Refused | null> {
  const body: unknown = await response.json().catch(() => null);
  const refusal = refusalSchema.safeParse(body).data;
  if (refusal) return { ok: false, code: refusal.code, words: refusal.message };
  if (response.status === 401) return SIGNED_OUT;
  // The app's own gate answers with words and no code, before the route runs.
  return response.status === 403 && gateRefusalSchema.safeParse(body).success ? { ok: false, code: "NOT_ALLOWED", words: NOT_ALLOWED } : null;
}

export type ResultOf<C extends ReviewCommand> = Extract<ReviewResult, { kind: C["kind"] }>;

/** Never throws. An answer that doesn't prove the command was carried out counts as unknown. */
export async function sendReview<C extends ReviewCommand>(accountId: string, operationKey: string, command: C): Promise<Sent<ResultOf<C>>> {
  const request = { version: 1 as const, accountId, operationKey, command }, unknown = command.kind === "delete" ? MAYBE_DELETED : MAYBE_SAVED;
  try {
    const response = await fetch(REVIEWS_API, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    if (!response.ok) return await refusalIn(response) ?? unknown;
    const result = reviewResultSchema.safeParse(await response.json());
    return result.success && matchesReviewResult(request, result.data) ? { ok: true, value: result.data as ResultOf<C> } : unknown;
  } catch {
    return unknown;
  }
}

/**
 * Never throws, except for the caller's own stop. `accountId` is the account the page was read for. An answer made for someone
 * else is never shown. One made for a visitor is: that is how an account reads that hasn't joined.
 */
export async function readReviews<Q extends ReviewQuery>(query: Q, accountId: string | null, signal: AbortSignal): Promise<Sent<ReviewRead<Q["view"]>>> {
  try {
    const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const response = await readFetch(`${REVIEWS_API}?${new URLSearchParams(given)}`, { cache: "no-store", signal });
    if (!response.ok) {
      const refused = await refusalIn(response);
      // A fault can carry a code too. It passes, so the page offers to try again. "Not ready" is no fault: that stays so.
      const isFault = response.status >= 500 || response.status === 408 || response.status === 429;
      return refused && (!isFault || refused.code === NOT_READY) ? refused : NOT_READ;
    }
    const value = REVIEW_VIEWS[query.view].parse(await response.json());
    if ("accountId" in value && value.accountId !== null && value.accountId !== accountId) {
      return { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
    }
    return { ok: true, value: value as ReviewRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}

/** A typed or pasted note as the port takes it: a tab is a space, and control characters and half letters go. Null when nothing is left. */
export function tidyNote(typed: string): string | null {
  return typed.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, "").trim() || null;
}
