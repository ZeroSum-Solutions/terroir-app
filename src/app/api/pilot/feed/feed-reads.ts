import { z } from "zod";

import { FEED_REFUSALS, feedQuerySchema, feedViewAnswerSchema, type FeedQuery, type FeedView } from "@/domains/pilot/feed/port";
import { openConsumerReader, readOwnFirst, type AccountReader, type ConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse } from "./feed-answers";

type Answer = { version: 1; accountId: string | null; view: FeedView; body: unknown };
type Read = { value: Answer } | Response;

/** The views that have a database function, for members and for everyone else. The lists are for the function itself to open: what it can't find yet, such as years, it refuses with SAFETY_NOT_OPEN. */
const VIEWS = ["latest", "wine", "producer", "post", "comments"] as const;
type Connected = Extract<FeedQuery, { view: (typeof VIEWS)[number] }>;
const isConnected = (query: FeedQuery): query is Connected => (VIEWS as readonly string[]).includes(query.view);

/** `read_…` asks for a member, `public_…` for nobody. They take and answer the same. */
function callFor(query: Connected): [name: "feed" | "post" | "comments", args: Record<string, unknown>] {
  switch (query.view) {
    case "post": return ["post", { p_post_id: query.id }];
    case "comments": return ["comments", { p_post_id: query.id, p_after: query.after ?? null }];
    default: return ["feed", { p_query: query }];
  }
}

/**
 * An answer for another account, another view, another post or another producer is no answer. The comments name their post beside
 * the page, only for this. A wine can answer under the id of the page it became, so there is nothing to compare.
 */
function answerFor(query: Connected, accountId: string | null): z.ZodType<Answer> {
  if (query.view === "comments") {
    return z.looseObject({ body: z.looseObject({ postId: z.literal(query.id) }) })
      .transform(({ body: { postId: _checked, ...body }, ...answer }) => ({ ...answer, body }))
      .pipe(feedViewAnswerSchema("comments").refine((answer) => answer.accountId === accountId));
  }
  if (query.view !== "post") {
    return feedViewAnswerSchema(query.view).refine(({ accountId: owner, body: { rows } }) =>
      owner === accountId && (query.view !== "producer" || rows.every(({ author }) => author.state === "page" && author.pageId === query.id)));
  }
  return feedViewAnswerSchema("post").refine(({ accountId: owner, body }) => owner === accountId && (body.state === "shown" ? body.post.postId : body.postId) === query.id);
}

function readAs({ accountId, read }: AccountReader, query: Connected): Promise<Read> {
  const [name, args] = callFor(query);
  return read<Answer>(`read_${name}`, args, answerFor(query, accountId), FEED_REFUSALS);
}

/** For a visitor, and an account that has not joined or is turned off: what is open to everyone. Never for a member, because this can't know who blocked them. */
async function readAsVisitor(reader: ConsumerReader, query: Connected): Promise<Read> {
  const [name, args] = callFor(query);
  const answer = await reader.readPublic<Answer>(`public_${name}`, args, answerFor(query, null), FEED_REFUSALS);
  // The function knows no account. The page has to know that this one is signed in, joined or not.
  return answer instanceof Response ? answer : { value: { ...answer.value, accountId: reader.account?.accountId ?? null } };
}

async function read(request: Request, query: Connected): Promise<Read> {
  // A post can be the reader's own.
  if (query.view === "post") return readOwnFirst(request, (account) => readAs(account, query), (reader) => readAsVisitor(reader, query));
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  return reader.member ? readAs(reader.member, query) : readAsVisitor(reader, query);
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
