import { peopleIsOpen } from "@/adapters/pilot/people/is-open";
import { isPeopleRefusal, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { isSafetyRefusal, SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { noteFailure } from "@/lib/observability/note-failure";
import { notReady } from "@/lib/pilot/not-ready";
import { NO_STORE } from "@/lib/pilot/scope-context";

/** What both halves of the People route say when they don't answer the question. */
export const words = (code: string, message: string, status: number, headers: Record<string, string> = {}) =>
  Response.json({ code, message }, { status, headers: { ...NO_STORE, ...headers } });

export function refuse(code: string, headers?: Record<string, string>): Response {
  const refusal = isPeopleRefusal(code) ? PEOPLE_REFUSALS[code] : isSafetyRefusal(code) ? SAFETY_REFUSALS[code] : null;
  if (!refusal) throw new TypeError("Not a refusal.");
  return words(code, refusal.message, refusal.status, headers);
}

/** A fault. `message` says what is known about the request: a command that got no answer may have been done. */
export function unavailable(cause: unknown, message: string): Response {
  noteFailure(cause);
  return words("PEOPLE_UNAVAILABLE", message, 503);
}

/** The answer to everyone until the database is ready for people to join, and while nobody can tell. Null after that. */
export async function closed(message: string): Promise<Response | null> {
  try {
    return await peopleIsOpen() ? null : notReady();
  } catch (error) {
    return unavailable(error, message);
  }
}
