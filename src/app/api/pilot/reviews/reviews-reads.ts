import type { z } from "zod";

import { REVIEWS_REFUSALS, reviewsQuerySchema, reviewsViewAnswerSchema, type ReviewsQuery } from "@/domains/pilot/reviews/port";
import { openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, words } from "./reviews-answers";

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

async function read(request: Request, query: ReviewsQuery): Promise<Read> {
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
  // The copy of somebody's data has no function in the database yet.
  if (query.view === "records") return refuse("SAFETY_NOT_OPEN");
  const answer = await read(request, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
