import { z } from "zod";

import { FEED_REFUSALS, feedQuerySchema, feedViewAnswerSchema, type FeedQuery } from "@/domains/pilot/feed/port";
import { openConsumerReader, readOwnFirst, type AccountReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse } from "./feed-answers";

type Read = { value: unknown } | Response;
type Connected = Extract<FeedQuery, { view: "latest" | "post" | "comments" }>;

/** The views that have a database function: migrations 0213 and 0214. A year looks for wines, which posts don't have yet. */
const isConnected = (query: FeedQuery): query is Connected =>
  query.view === "post" || query.view === "comments" || (query.view === "latest" && query.fromYear === undefined && query.toYear === undefined);

function callFor(query: Connected): [name: string, args: Record<string, unknown>] {
  switch (query.view) {
    case "latest": return ["read_feed", { p_query: query }];
    case "post": return ["read_post", { p_post_id: query.id }];
    case "comments": return ["read_comments", { p_post_id: query.id, p_after: query.after ?? null }];
  }
}

/** An answer for another account, another view or another post is no answer. `read_comments` names its post beside the page, only for this. */
function answerFor(query: Connected, accountId: string): z.ZodType {
  if (query.view === "comments") {
    return z.looseObject({ body: z.looseObject({ postId: z.literal(query.id) }) })
      .transform(({ body: { postId: _checked, ...body }, ...answer }) => ({ ...answer, body }))
      .pipe(feedViewAnswerSchema("comments").refine((answer) => answer.accountId === accountId));
  }
  if (query.view !== "post") return feedViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId);
  return feedViewAnswerSchema("post").refine(({ accountId: owner, body }) => owner === accountId && (body.state === "shown" ? body.post.postId : body.postId) === query.id);
}

function readAs({ accountId, read }: AccountReader, query: Connected): Promise<Read> {
  const [name, args] = callFor(query);
  return read<unknown>(name, args, answerFor(query, accountId), FEED_REFUSALS);
}

/** Only a member's own function knows who blocked them. Whoever has not joined reads as a visitor, and that part is not open yet. */
async function read(request: Request, query: Connected): Promise<Read> {
  if (query.view === "post") return readOwnFirst<unknown>(request, (account) => readAs(account, query), async () => refuse("SAFETY_NOT_OPEN"));
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  return reader.member ? readAs(reader.member, query) : refuse("SAFETY_NOT_OPEN");
}

/** GET /api/pilot/feed. */
export async function readFeed(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = feedQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return refuse("FEED_REQUEST_INVALID");
  if (!isConnected(query)) return refuse("SAFETY_NOT_OPEN");
  const answer = await read(request, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
