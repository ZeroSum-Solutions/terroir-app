import type { z } from "zod";

import { PRODUCER_REFUSALS, producerQuerySchema, producerViewAnswerSchema, type ProducerQuery, type ProducerView } from "@/domains/pilot/producers/port";
import { openAccountReader, openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, words } from "./producers-answers";

type Answer = z.infer<ReturnType<typeof producerViewAnswerSchema>>;
type Read = { value: Answer } | Response;

/** A read saves nothing, so its words don't speak of saving. */
const INVALID = { status: PRODUCER_REFUSALS.PRODUCER_REQUEST_INVALID.status, message: "Something in this request isn't right." };
const REFUSALS = { ...PRODUCER_REFUSALS, PRODUCER_REQUEST_INVALID: INVALID };
/** What signed-out people may read too, once they said their age. */
const OPEN: readonly ProducerView[] = ["directory", "page", "wines", "of_wine"];

/** An answer for another account, another view or another page is no answer. */
function answerFor(query: ProducerQuery, accountId: string | null): z.ZodType<Answer> {
  if (query.view === "page") return producerViewAnswerSchema("page").refine(({ accountId: owner, body }) => owner === accountId && body.page.pageId === query.id && (accountId !== null || body.me === null));
  if (query.view === "team") return producerViewAnswerSchema("team").refine(({ accountId: owner, body }) => owner === accountId && body.page.pageId === query.id);
  return producerViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId);
}

async function read(request: Request, query: ProducerQuery): Promise<Read> {
  const args = { p_query: query };
  if (!OPEN.includes(query.view)) {
    const account = await openAccountReader();
    // Its 401 names no code, and the page has to know this one from a fault: what it shows is for one person.
    if (account instanceof Response) return account.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : account;
    return account.read<Answer>("read_producers", args, answerFor(query, account.accountId), REFUSALS);
  }
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  const answer = reader.member
    ? await reader.member.read<Answer>("read_producers", args, answerFor(query, reader.member.accountId), REFUSALS)
    : await reader.readPublic<Answer>("public_producers", args, answerFor(query, null), REFUSALS);
  if (answer instanceof Response) return answer;
  // Only the page itself says something about its reader. It has to know that this one is signed in, joined or not. The lists are the same for everyone.
  return { value: { ...answer.value, accountId: query.view === "page" ? reader.account?.accountId ?? null : null } };
}

/** GET /api/pilot/producers. */
export async function readProducers(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = producerQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return words("PRODUCER_REQUEST_INVALID", INVALID.message, INVALID.status);
  const answer = await read(request, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
