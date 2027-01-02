import type { z } from "zod";

import { EVENTS_REFUSALS, eventsQuerySchema, eventsViewAnswerSchema, isIn, type EventsQuery, type EventsRead, type EventsView } from "@/domains/pilot/clubs/port";
import { answerRead } from "../answer-read";

type Answer = z.infer<ReturnType<typeof eventsViewAnswerSchema>>;

/** What signed-out people may read too, once they said their age. */
const OPEN: readonly EventsView[] = ["event", "club_events", "wine_events"];
const isForEveryone = ({ audience }: { audience: string }) => audience === "everyone";

/** What one person may find in the answer about one tasting, as far as it says so itself. Somebody outside the club has a place too: `none`. */
function isForThem({ me, address, audience, state, wines }: EventsRead<"event">): boolean {
  if (me === null) return false;
  const isOrganiser = me.place === "organiser";
  return (audience === "everyone" || isIn(me.place))
    && (address === null || (state !== "cancelled" && (isOrganiser || (me.place === "member" && me.seat === "going"))))
    && (isOrganiser || keepsCovered(wines));
}
/** Which wine is in a covered glass is for organisers alone. */
const keepsCovered = (wines: EventsRead<"event">["wines"]) => wines.every(({ shownAt, wine }) => shownAt !== null || wine === null);

/**
 * An answer for another account, another view, another tasting or another club is no answer. Nor is one for everybody
 * (`accountId` null) that names a person or an address, or holds a tasting for the club alone: the server's own key reads it,
 * and no row rule stands behind that. What an answer doesn't show is for the database alone: whether the club is private,
 * closed or hidden, and in `guests`, `notes` and `my_notes` which tasting it is and what is covered. So is whether a tasting
 * is over, after which a guest no longer reads the address: that is for one clock to say, and this server has another.
 */
function answerFor(query: EventsQuery, accountId: string | null): z.ZodType<Answer> {
  switch (query.view) {
    case "event": return eventsViewAnswerSchema("event").refine(({ accountId: owner, body }) => owner === accountId && body.eventId === query.eventId
      && (accountId === null ? body.me === null && body.address === null && isForEveryone(body) && keepsCovered(body.wines) : isForThem(body)));
    case "club_events": return eventsViewAnswerSchema("club_events").refine(({ accountId: owner, body }) => owner === accountId
      && body.rows.every((row) => row.clubId === query.clubId && (accountId !== null || isForEveryone(row))));
    case "wine_events": return eventsViewAnswerSchema("wine_events").refine(({ accountId: owner, body }) => owner === accountId
      && (accountId !== null || body.rows.every(({ event }) => isForEveryone(event))));
    case "my_events": case "guests": case "notes": case "my_notes": return eventsViewAnswerSchema(query.view).refine((answer) => answer.accountId === accountId);
  }
}

/** GET /api/pilot/clubs/events. */
export const readEvents = (request: Request) => answerRead(request, {
  asks: eventsQuerySchema, invalid: "EVENTS_REQUEST_INVALID", refusals: EVENTS_REFUSALS, isOpen: ({ view }) => OPEN.includes(view),
  own: "read_club_events", everyones: (reader, ...asked) => reader.readPublic("public_club_events", ...asked), answerFor,
});
