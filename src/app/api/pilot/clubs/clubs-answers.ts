import { CLUBS_REFUSALS, EVENTS_REFUSALS, isClubsRefusal, isEventsRefusal } from "@/domains/pilot/clubs/port";
import { isPeopleRefusal, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { isSafetyRefusal, SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE } from "@/lib/pilot/scope-context";

/** What the routes for clubs and for their tastings say when they don't answer the question. */
export const words = (code: string, message: string, status: number) => Response.json({ code, message }, { status, headers: NO_STORE });

/** Whether somebody may write anything at all is for People and Safety to say, in their own words. */
export function refuse(code: string): Response {
  const refusal = isClubsRefusal(code) ? CLUBS_REFUSALS[code] : isEventsRefusal(code) ? EVENTS_REFUSALS[code] : isSafetyRefusal(code) ? SAFETY_REFUSALS[code] : isPeopleRefusal(code) ? PEOPLE_REFUSALS[code] : null;
  if (!refusal) throw new TypeError("Not a refusal.");
  return words(code, refusal.message, refusal.status);
}

/**
 * A fault. `message` says what is known about the request: a command that got no answer may have been done. The codes aren't the
 * port's: CLUBS_UNAVAILABLE and EVENTS_UNAVAILABLE are refusals there, and say that this person can't do it.
 */
export function unavailable(cause: unknown, message: string, code: "CLUBS_NO_ANSWER" | "CLUBS_UNCONFIRMED" = "CLUBS_NO_ANSWER"): Response {
  noteFailure(cause);
  return words(code, message, 503);
}
