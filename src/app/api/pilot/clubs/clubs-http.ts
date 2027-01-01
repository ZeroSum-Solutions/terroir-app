import type { z } from "zod";

import { createClubsCommands, WRITE_CLUB } from "@/adapters/pilot/clubs/clubs-commands";
import { createEventsCommands, WRITE_EVENT } from "@/adapters/pilot/clubs/events-commands";
import { clubsRequestSchema, eventsRequestSchema } from "@/domains/pilot/clubs/port";
import type { PeopleResult } from "@/domains/pilot/people/port";
import { pinSession, type NoSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { callsAs } from "@/lib/pilot/member-calls";
import { MemberCallFailed, type MemberRpc } from "@/lib/pilot/member-rpc";
import { notReady } from "@/lib/pilot/not-ready";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, unavailable, words } from "./clubs-answers";

/** What is different between clubs and their tastings. `write` is the function that `commands` call. */
type Part<Asked> = {
  asks: z.ZodType<Asked>; invalid: "CLUBS_REQUEST_INVALID" | "EVENTS_REQUEST_INVALID"; write: string;
  commands: (person: { accountId: string; rpc: MemberRpc }) => { run: (asked: Asked) => Promise<PeopleResult<object, string>> };
};
/** The longest request is a club with full words and every photo described. With every letter escaped it stays below this. */
const BODY_LIMIT = 32768;
/** Only about this try: an earlier one with the same key may have gone through, and its answer been lost. */
const NOTHING_DONE = "Terroir can't answer right now, and this try changed nothing. Try again in a moment.";
/** It doesn't promise that a retry does nothing twice: closing the profile in between erases the keys. */
const MAYBE_DONE = "We don't know if this went through. Try again in a moment.";

/** The API found no such function, so nothing ran. The app is ahead of its migration; a hint that names this very function means other arguments, a fault. */
function neverRan(error: unknown, name: string): Response | null {
  const cause = error instanceof MemberCallFailed ? error.cause as { code?: unknown; hint?: unknown } | undefined : undefined;
  if (cause?.code !== "PGRST202") return null;
  return String(cause.hint).includes(`public.${name}(`) ? unavailable(error, NOTHING_DONE) : notReady();
}

/** POST /api/pilot/clubs. */
export const commandClubs = (request: Request) =>
  command(request, { asks: clubsRequestSchema, invalid: "CLUBS_REQUEST_INVALID", write: WRITE_CLUB, commands: createClubsCommands });
/** POST /api/pilot/clubs/events. */
export const commandEvents = (request: Request) =>
  command(request, { asks: eventsRequestSchema, invalid: "EVENTS_REQUEST_INVALID", write: WRITE_EVENT, commands: createEventsCommands });

/** The body never says who is asking: that is the owner of the session, as Auth names them now. */
async function command<Asked>(request: Request, part: Part<Asked>): Promise<Response> {
  if (!isSameOrigin(request)) return words("NOT_ALLOWED", "Request not allowed.", 403);
  const asked = await readRequest(request, part);
  if (asked instanceof Response) return asked;
  let session: PinnedSession | NoSession;
  try {
    session = await pinSession();
  } catch (error) {
    return unavailable(error, NOTHING_DONE);
  }
  if (!("user" in session)) return session.ended ? refuse("SETUP_AUTH_REQUIRED") : unavailable(session.error, NOTHING_DONE);
  try {
    const result = await part.commands({ accountId: session.user.id, rpc: callsAs(session.accessToken) }).run(asked);
    return result.ok ? Response.json(result.value, { headers: NO_STORE }) : refuse(result.code);
  } catch (error) {
    const missing = neverRan(error, part.write);
    if (missing) return missing;
    if (error instanceof MemberCallFailed && error.nothingDone) return unavailable(error, NOTHING_DONE);
    return unavailable(error, MAYBE_DONE, "CLUBS_UNCONFIRMED");
  }
}

async function readRequest<Asked>(request: Request, { asks, invalid }: Part<Asked>): Promise<Asked | Response> {
  try {
    const { data } = asks.safeParse(await readPilotJson(request, BODY_LIMIT));
    return data ?? refuse(invalid);
  } catch (error) {
    if (!(error instanceof PilotBodyError)) return unavailable(error, NOTHING_DONE);
    return error.reason === "timeout" ? words("REQUEST_TIMEOUT", "The request didn't finish sending, and this try changed nothing. Try again.", 408) : refuse(invalid);
  }
}
