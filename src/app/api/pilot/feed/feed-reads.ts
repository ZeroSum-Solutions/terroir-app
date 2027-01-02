import { z } from "zod";

import { FEED_REFUSALS, feedQuerySchema, feedViewAnswerSchema, SIGNED_OUT_VIEWS, type FeedQuery, type FeedView, type Post } from "@/domains/pilot/feed/port";
import { openAccountReader, openConsumerReader, readOwnFirst, type AccountReader, type ConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse } from "./feed-answers";

type Answer = { version: 1; accountId: string | null; view: FeedView; body: unknown };
type Read = { value: Answer } | Response;

/**
 * `read_…` asks for a member, `public_…` for nobody. They take and answer the same. Only the first three have a `public_…`. What a function
 * can't find yet, such as years, it refuses itself with SAFETY_NOT_OPEN.
 */
function callFor(query: FeedQuery): [name: "feed" | "post" | "comments" | "person_comments" | "followed_pages" | "feed_records", args: Record<string, unknown>] {
  switch (query.view) {
    case "post": return ["post", { p_post_id: query.id }];
    case "comments": return ["comments", { p_post_id: query.id, p_after: query.after ?? null }];
    case "person_comments": return ["person_comments", { p_member_id: query.id, p_after: query.after ?? null }];
    case "follow": case "follows": return ["followed_pages", { p_query: query }];
    case "records": return ["feed_records", { p_after: query.after ?? null }];
    default: return ["feed", { p_query: query }];
  }
}

/** What a page of comments names beside its rows, only to be checked here: their post, or the person who wrote them all. */
const NAMED_BESIDE = { comments: "postId", person_comments: "memberId" } as const;

/** Whether a list of one person's or one producer's posts may hold this one. A wine can answer under the id of the page it became, so there is nothing to compare. */
function belongs({ author }: Post, { view, id }: { view: FeedView; id?: string }): boolean {
  if (view === "producer") return author.state === "page" && author.pageId === id;
  return view !== "person" || ("memberId" in author && author.memberId === id);
}

/** An answer for another account, another view, or another post, person or producer is no answer. */
function answerFor(query: FeedQuery, accountId: string | null): z.ZodType<Answer> {
  if (query.view === "comments" || query.view === "person_comments") {
    const name = NAMED_BESIDE[query.view];
    return z.looseObject({ body: z.looseObject({}).refine((body) => body[name] === query.id) })
      .transform(({ body: { [name]: _checked, ...body }, ...answer }) => ({ ...answer, body }))
      .pipe(feedViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId));
  }
  if (query.view === "follow") {
    return feedViewAnswerSchema("follow").refine(({ accountId: owner, body: { target } }) => owner === accountId && target.kind === query.kind && target.id === query.id);
  }
  // The person's own, and no other person is named in it.
  if (query.view === "records" || query.view === "follows") return feedViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId);
  if (query.view !== "post") {
    return feedViewAnswerSchema(query.view).refine(({ accountId: owner, body: { rows } }) => owner === accountId && rows.every((post) => belongs(post, query)));
  }
  return feedViewAnswerSchema("post").refine(({ accountId: owner, body }) => owner === accountId && (body.state === "shown" ? body.post.postId : body.postId) === query.id);
}

function readAs({ accountId, read }: AccountReader, query: FeedQuery): Promise<Read> {
  const [name, args] = callFor(query);
  return read<Answer>(`read_${name}`, args, answerFor(query, accountId), FEED_REFUSALS);
}

/** For a visitor, and an account that has not joined or is turned off: what is open to everyone. Never for a member, because this can't know who blocked them. */
async function readAsVisitor(reader: ConsumerReader, query: FeedQuery): Promise<Read> {
  const [name, args] = callFor(query);
  const answer = await reader.readPublic<Answer>(`public_${name}`, args, answerFor(query, null), FEED_REFUSALS);
  // The function knows no account. The page has to know that this one is signed in, joined or not.
  return answer instanceof Response ? answer : { value: { ...answer.value, accountId: reader.account?.accountId ?? null } };
}

async function read(request: Request, query: FeedQuery): Promise<Read> {
  if (!(SIGNED_OUT_VIEWS as readonly FeedView[]).includes(query.view)) {
    const account = await openAccountReader();
    return account instanceof Response ? account : readAs(account, query);
  }
  // A post can be the reader's own, and so can one person's posts.
  if (query.view === "post" || query.view === "person") return readOwnFirst(request, (account) => readAs(account, query), (reader) => readAsVisitor(reader, query));
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  return reader.member ? readAs(reader.member, query) : readAsVisitor(reader, query);
}

/** GET /api/pilot/feed. */
export async function readFeed(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = feedQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return refuse("FEED_REQUEST_INVALID");
  const answer = await read(request, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
