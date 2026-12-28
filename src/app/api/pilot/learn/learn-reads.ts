import type { z } from "zod";

import { learnQuerySchema, LEARN_REFUSALS, learnViewAnswerSchema, type LearnQuery } from "@/domains/pilot/learn/port";
import { openAccountReader, openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse } from "./learn-answers";

type Answer = z.infer<ReturnType<typeof learnViewAnswerSchema>>;
type Read = { value: Answer } | Response;

/** An answer for another account, another view or another lesson is no answer. */
function answerFor(query: LearnQuery, accountId: string | null): z.ZodType<Answer> {
  if (query.view !== "lesson") return learnViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId);
  return learnViewAnswerSchema("lesson").refine((answer) => answer.accountId === accountId && answer.body.lessonId === query.id);
}

/** A person's own lists need no age answer. The lessons do, for everyone: a member's own function also says what they finished. */
async function read(request: Request, query: LearnQuery): Promise<Read> {
  const args = { p_query: query };
  if (query.view === "finished" || query.view === "authoring") {
    const account = await openAccountReader();
    return account instanceof Response ? account : account.read<Answer>("read_my_lessons", args, answerFor(query, account.accountId), LEARN_REFUSALS);
  }
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  if (reader.member) return reader.member.read<Answer>("read_lessons", args, answerFor(query, reader.member.accountId), LEARN_REFUSALS);
  const answer = await reader.readPublic<Answer>("public_lessons", args, answerFor(query, null), LEARN_REFUSALS);
  // The function knows no account. The page has to know that this one is signed in, joined or not.
  return answer instanceof Response ? answer : { value: { ...answer.value, accountId: reader.account?.accountId ?? null } };
}

/** GET /api/pilot/learn. */
export async function readLearn(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = learnQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return refuse("LEARN_REQUEST_INVALID");
  const answer = await read(request, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
