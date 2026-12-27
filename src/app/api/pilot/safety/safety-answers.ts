import { peopleIsOpen } from "@/adapters/pilot/people/is-open";
import { isSafetyRefusal, SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { noteFailure } from "@/lib/observability/note-failure";
import { notReady } from "@/lib/pilot/not-ready";
import { NO_STORE } from "@/lib/pilot/scope-context";

/** What both halves of the Safety route say when they don't answer the question. */
export const words = (code: string, message: string, status: number) => Response.json({ code, message }, { status, headers: NO_STORE });

export function refuse(code: string): Response {
  if (!isSafetyRefusal(code)) throw new TypeError("Not a refusal.");
  return words(code, SAFETY_REFUSALS[code].message, SAFETY_REFUSALS[code].status);
}

/** A fault. `message` says what is known about the request: a command that got no answer may have been done. */
export function unavailable(cause: unknown, message: string): Response {
  noteFailure(cause);
  return words("SAFETY_UNAVAILABLE", message, 503);
}

/** Nobody can block anyone before people can join. The migration that opens joining (0202) comes after the one with blocks (0201). */
export async function closed(message: string): Promise<Response | null> {
  try {
    return await peopleIsOpen() ? null : notReady();
  } catch (error) {
    return unavailable(error, message);
  }
}
