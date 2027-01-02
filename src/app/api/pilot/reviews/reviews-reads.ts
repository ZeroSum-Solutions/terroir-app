import type { z } from "zod";

import { REVIEWS_REFUSALS, reviewsQuerySchema, reviewsViewAnswerSchema, type ReviewsQuery } from "@/domains/pilot/reviews/port";
import { openAccountReader, openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { words } from "./reviews-answers";

type Answer = z.infer<ReturnType<typeof reviewsViewAnswerSchema>>;
type Read = { value: Answer } | Response;

/** A read saves nothing, so its words don't speak of saving. */
const INVALID = { status: REVIEWS_REFUSALS.REVIEWS_REQUEST_INVALID.status, message: "Something in this request isn't right." };
const REFUSALS = { ...REVIEWS_REFUSALS, REVIEWS_REQUEST_INVALID: INVALID };

/** An answer for another account, another view, another person or wines that nobody asked for is no answer. A wine page can answer under the id of the page it became. */
function answerFor(query: ReviewsQuery, accountId: string | null): z.ZodType<Answer> {
  if (query.view === "person") return reviewsViewAnswerSchema("person").refine((answer) => answer.accountId === accountId && answer.body.memberId === query.memberId);
  if (query.view === "totals") {
    return reviewsViewAnswerSchema("totals").refine((answer) => answer.accountId === accountId && answer.body.rows.every(({ wineId }) => query.wineIds.includes(wineId)));
  }
  return reviewsViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId);
}

/** All that this person wrote, for a copy of their data. It is their own, so nobody asks their age, and there is nothing here for a visitor. */
async function readRecords(query: Extract<ReviewsQuery, { view: "records" }>): Promise<Read> {
  const account = await openAccountReader();
  return account instanceof Response ? account
    : account.read<Answer>("read_wine_review_records", { p_after: query.after ?? null }, answerFor(query, account.accountId), REFUSALS);
}

async function read(request: Request, query: Exclude<ReviewsQuery, { view: "records" }>): Promise<Read> {
  const args = { p_query: query }, reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  if (reader.member) return reader.member.read<Answer>("read_wine_reviews", args, answerFor(query, reader.member.accountId), REFUSALS);
  const answer = await reader.readPublic<Answer>("public_wine_reviews", args, answerFor(query, null), REFUSALS);
  // The function knows no account. The page has to know that this one is signed in, joined or not.
  return answer instanceof Response ? answer : { value: { ...answer.value, accountId: reader.account?.accountId ?? null } };
}

/** GET /api/pilot/reviews. */
export async function readReviews(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = reviewsQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return words("REVIEWS_REQUEST_INVALID", INVALID.message, INVALID.status);
  const answer = await (query.view === "records" ? readRecords(query) : read(request, query));
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
