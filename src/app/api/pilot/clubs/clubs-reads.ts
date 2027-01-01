import type { z } from "zod";

import { CLUBS_REFUSALS, clubsQuerySchema, clubsViewAnswerSchema, type ClubsQuery, type ClubsView } from "@/domains/pilot/clubs/port";
import { answerRead } from "./answer-read";

type Answer = z.infer<ReturnType<typeof clubsViewAnswerSchema>>;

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

/** GET /api/pilot/clubs. */
export const readClubs = (request: Request) => answerRead(request, {
  asks: clubsQuerySchema, invalid: "CLUBS_REQUEST_INVALID", refusals: CLUBS_REFUSALS, isOpen: ({ view }) => OPEN.includes(view),
  own: "read_clubs", everyones: (reader, ...asked) => reader.readPublic("public_clubs", ...asked), answerFor,
});
