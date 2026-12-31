import { z } from "zod";

import {
  matchesReviewsResult, REVIEWS_REFUSALS, reviewsResultSchema, reviewsViewAnswerSchema, type ReviewsCommand, type ReviewsQuery, type ReviewsRead, type ReviewsRequest, type ReviewsResult,
} from "@/domains/pilot/reviews/port";
import { ACCOUNT_CHANGED, gateRefusalSchema, NOT_ALLOWED } from "@/lib/pilot/account-contract";
import { sendSetup, type Sent } from "../setup/setup-api";

export const REVIEWS_API = "/api/pilot/reviews";
const refusalSchema = z.object({ code: z.string(), message: z.string().min(1) });
/** Without an end, a dead connection would keep the person on the page. */
const GIVE_UP_MS = 30_000;
export const READ_FAILED = "We couldn't load this. Check the connection, then try again.";
const MAYBE_SAVED = "We didn't get an answer, so we don't know if this was saved. Check the connection and try again. Nothing is saved twice.";

type Answer = z.infer<ReturnType<typeof reviewsViewAnswerSchema>>;

/** Never throws. `accountId` is whose page it is, null for a visitor's: an answer made for anyone else is never shown. */
export async function readReviews<Q extends ReviewsQuery>(query: Q, accountId: string | null, signal: AbortSignal): Promise<Sent<ReviewsRead<Q["view"]>>> {
  const given = Object.entries(query).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)]]));
  const sent = await sendSetup<Answer>(`${REVIEWS_API}?${new URLSearchParams(given)}`, reviewsViewAnswerSchema(query.view) as unknown as z.ZodType<Answer>, { signal });
  if (sent.ok) {
    if (sent.data.accountId !== accountId) return { ok: false, status: 409, code: ACCOUNT_CHANGED, message: REVIEWS_REFUSALS.ACCOUNT_CHANGED.message };
    return { ok: true, data: sent.data.body as ReviewsRead<Q["view"]> };
  }
  // The route's shared reader asks for a sign-in with a status and words, and no code.
  return sent.status === 401 ? { ...sent, code: "SETUP_AUTH_REQUIRED" } : sent;
}

/**
 * Sends one command, once, and never throws. A refusal keeps the server's own words. No answer, or one that doesn't prove that
 * this command was done, is a 502 or 0: "we don't know", never "it was not saved".
 */
export async function sendReviews(accountId: string, operationKey: string, command: ReviewsCommand): Promise<Sent<ReviewsResult>> {
  const unknown = (status: 0 | 502): Sent<ReviewsResult> => ({ ok: false, status, code: "NO_ANSWER", message: MAYBE_SAVED });
  const request: ReviewsRequest = { version: 1, accountId, operationKey, command };
  try {
    const response = await fetch(REVIEWS_API, {
      method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(GIVE_UP_MS),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const answer = reviewsResultSchema.safeParse(payload);
      return answer.success && matchesReviewsResult(request, answer.data) ? { ok: true, data: answer.data } : unknown(502);
    }
    const refusal = refusalSchema.safeParse(payload);
    if (refusal.success) return { ok: false, status: response.status, ...refusal.data };
    // The app's own gate answers with words and no code, before the route runs.
    return response.status === 403 && gateRefusalSchema.safeParse(payload).success ? { ok: false, status: 403, code: "NOT_ALLOWED", message: NOT_ALLOWED } : unknown(502);
  } catch {
    return unknown(0);
  }
}
