import type { z } from "zod";

import { CLUBS_REFUSALS, clubsQuerySchema, clubsViewAnswerSchema, type ClubsQuery, type ClubsView } from "@/domains/pilot/clubs/port";
import { openAccountReader, openConsumerReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, words } from "./clubs-answers";

type Answer = z.infer<ReturnType<typeof clubsViewAnswerSchema>>;
type Read = { value: Answer } | Response;

/** A read saves nothing, so its words don't speak of saving. */
const INVALID = { status: CLUBS_REFUSALS.CLUBS_REQUEST_INVALID.status, message: "Something in this request isn't right." };
const REFUSALS = { ...CLUBS_REFUSALS, CLUBS_REQUEST_INVALID: INVALID };
/** What signed-out people may read too, once they said their age. */
const OPEN: readonly ClubsView[] = ["club", "clubs"];
const isForEveryone = ({ access, closed }: { access: string; closed: boolean }) => access !== "private" && !closed;

/**
 * An answer for another account, another view, another club or another person is no answer. Nor is one for everybody
 * (`accountId` null) that names a person, or holds a private or closed club: the server's own key reads it, and no row rule
 * stands behind that. A member reads such a club only with a place in it, and no list names a private one.
 */
function answerFor(query: ClubsQuery, accountId: string | null): z.ZodType<Answer> {
  switch (query.view) {
    case "club": return clubsViewAnswerSchema("club").refine(({ accountId: owner, body }) => owner === accountId && body.clubId === query.clubId
      && (accountId === null ? body.me === null && body.organisers === null && isForEveryone(body) : body.me !== null && (isForEveryone(body) || body.me.place !== "none")));
    case "clubs": return clubsViewAnswerSchema("clubs").refine(({ accountId: owner, body }) => owner === accountId
      && body.rows.every((club) => (accountId === null ? isForEveryone(club) : club.access !== "private")));
    case "people": return clubsViewAnswerSchema("people").refine(({ accountId: owner, body }) => owner === accountId
      && (query.memberId === undefined || body.rows.every(({ person }) => person.state !== "former" && person.memberId === query.memberId)));
    case "mine": return clubsViewAnswerSchema("mine").refine((answer) => answer.accountId === accountId);
  }
}

async function read(request: Request, query: ClubsQuery): Promise<Read> {
  const args = { p_query: query };
  if (!OPEN.includes(query.view)) {
    const account = await openAccountReader();
    // Its 401 names no code, and the page has to know this one from a fault: what it shows is for one person.
    if (account instanceof Response) return account.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : account;
    return account.read<Answer>("read_clubs", args, answerFor(query, account.accountId), REFUSALS);
  }
  const reader = await openConsumerReader(request);
  if (reader instanceof Response) return reader;
  if (reader.member) return reader.member.read<Answer>("read_clubs", args, answerFor(query, reader.member.accountId), REFUSALS);
  const answer = await reader.readPublic<Answer>("public_clubs", args, answerFor(query, null), REFUSALS);
  // The page has to know that somebody is signed in who hasn't joined, or whose account is turned off.
  return answer instanceof Response ? answer : { value: { ...answer.value, accountId: reader.account?.accountId ?? null } };
}

/** GET /api/pilot/clubs. */
export async function readClubs(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = clubsQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return words("CLUBS_REQUEST_INVALID", INVALID.message, INVALID.status);
  const answer = await read(request, query);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
