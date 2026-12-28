import type { z } from "zod";

import { storyQuerySchema, STORY_REFUSALS, storyViewAnswerSchema, type StoryQuery } from "@/domains/pilot/story/port";
import { openAccountReader, openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { words } from "./story-answers";

const storyAnswer = storyViewAnswerSchema("story"), watchedAnswer = storyViewAnswerSchema("watched");
type StoryBody = z.infer<typeof storyAnswer>;
type Answer = StoryBody | z.infer<typeof watchedAnswer>;

/** A read saves nothing, so its words don't speak of saving. */
const INVALID = { status: STORY_REFUSALS.STORY_REQUEST_INVALID.status, message: "Something in this request isn't right." };
const REFUSALS = { ...STORY_REFUSALS, STORY_REQUEST_INVALID: INVALID };

/** An answer for another account, or about one vintage when none was asked for, is no answer. The ids themselves can differ after a merge. */
const storyFor = (query: StoryQuery & { view: "story" }, accountId: string | null) => storyAnswer.refine((answer) =>
  answer.accountId === accountId && (answer.body.editionId === null) === (query.editionId === undefined));
/** A visitor watches nothing, so nothing is marked. */
const publicStoryFor = (query: StoryQuery & { view: "story" }) => storyFor(query, null).refine(({ body }) => body.watch === null && body.rows.every(({ own }) => own === null));

async function read(request: Request, query: StoryQuery): Promise<{ value: Answer } | Response> {
  if (query.view === "watched") {
    const account = await openAccountReader();
    return account instanceof Response ? account : account.read<Answer>("read_watched_wines", {}, watchedAnswer.refine((answer) => answer.accountId === account.accountId), REFUSALS);
  }
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const args = { p_wine_id: query.wineId, p_edition_id: query.editionId ?? null, p_after: query.after ?? null };
  if (reader.member) return reader.member.read<Answer>("read_wine_story", { ...args, p_only: query.only ?? null }, storyFor(query, reader.member.accountId), REFUSALS);
  const answer = await reader.readPublic<StoryBody>("public_wine_story", args, publicStoryFor(query), REFUSALS);
  if (answer instanceof Response) return answer;
  // The function knows no account. The page has to know that this one is signed in, joined or not. Nothing is new without a watch.
  const { body } = answer.value;
  return { value: { ...answer.value, accountId: reader.account?.accountId ?? null, body: query.only ? { ...body, rows: [], next: null } : body } };
}

/** GET /api/pilot/story. */
export async function readStory(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = storyQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return words("STORY_REQUEST_INVALID", INVALID.message, INVALID.status);
  const answer = await read(request, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
