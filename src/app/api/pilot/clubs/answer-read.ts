import type { z } from "zod";

import { CLUBS_REFUSALS } from "@/domains/pilot/clubs/port";
import { openAccountReader, openConsumerReader, type ConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, words } from "./clubs-answers";

type Refusals = Readonly<Record<string, { status: number; message: string }>>;
/** What is different between reading clubs and reading their tastings. */
type Part<Query, Answer> = {
  asks: z.ZodType<Query>; invalid: string; refusals: Refusals;
  /** Whether signed-out people may read this view too, once they said their age. */
  isOpen: (query: Query) => boolean;
  /** The function for a member. */
  own: string;
  /** Calls the one for everybody else. Its name stands in that call, where a contract test looks for the public functions. */
  everyones: (reader: ConsumerReader, args: Record<string, unknown>, answer: z.ZodType<Answer>, refusals: Refusals) => Promise<Read<Answer>>;
  /** The answers to this query for this account, or for everybody with null. */
  answerFor: (query: Query, accountId: string | null) => z.ZodType<Answer>;
};
type Read<Answer> = { value: Answer } | Response;

/** A read saves nothing, so its words don't speak of saving. */
const INVALID = { status: CLUBS_REFUSALS.CLUBS_REQUEST_INVALID.status, message: "Something in this request isn't right." };

async function read<Query, Answer extends { accountId: string | null }>(request: Request, query: Query, part: Part<Query, Answer>): Promise<Read<Answer>> {
  const args = { p_query: query }, refusals = { ...part.refusals, [part.invalid]: INVALID };
  if (!part.isOpen(query)) {
    const account = await openAccountReader();
    // Its 401 names no code, and the page has to know this one from a fault: what it shows is for one person.
    if (account instanceof Response) return account.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : account;
    return account.read(part.own, args, part.answerFor(query, account.accountId), refusals);
  }
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  if (reader.member) return reader.member.read(part.own, args, part.answerFor(query, reader.member.accountId), refusals);
  const answer = await part.everyones(reader, args, part.answerFor(query, null), refusals);
  // The page has to know that somebody is signed in who hasn't joined, or whose account is turned off.
  return answer instanceof Response ? answer : { value: { ...answer.value, accountId: reader.account?.accountId ?? null } };
}

/** Answers a GET. Anything in the address that the query doesn't know, or twice, is refused before anybody is asked. */
export async function answerRead<Query extends object, Answer extends { accountId: string | null }>(request: Request, part: Part<Query, Answer>): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = part.asks.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return words(part.invalid, INVALID.message, INVALID.status);
  const answer = await read(request, query, part);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
