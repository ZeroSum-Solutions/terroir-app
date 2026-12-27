import { callsAs } from "@/adapters/pilot/people/people-calls";
import { PeopleUnavailable } from "@/adapters/pilot/people/people-rpc";
import { createContact } from "@/adapters/pilot/safety/contact";
import { safetyRequestSchema, type SafetyRequest } from "@/domains/pilot/safety/port";
import { pinSession, type NoSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { notReady } from "@/lib/pilot/not-ready";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { closed, refuse, unavailable, words } from "./safety-answers";

const BODY_LIMIT = 16384;
const NOTHING_SAVED = "Terroir can't answer right now, so nothing was saved. Try again in a moment.";
const MAYBE_SAVED = "We don't know if this was saved. Send it again in a moment. Nothing is saved twice.";

/** The database has no such function, so nothing ran. */
const isMissing = (error: unknown): boolean => error instanceof PeopleUnavailable && (error.cause as { code?: unknown } | undefined)?.code === "PGRST202";

/** POST /api/pilot/safety. The body never says who is asking: that is the owner of the session, as Auth names them now. */
export async function commandSafety(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return words("NOT_ALLOWED", "Request not allowed.", 403);
  const asked = await readRequest(request);
  if (asked instanceof Response) return asked;
  const early = await closed(NOTHING_SAVED);
  if (early) return early;
  let session: PinnedSession | NoSession;
  try {
    session = await pinSession();
  } catch (error) {
    return unavailable(error, NOTHING_SAVED);
  }
  if (!("user" in session)) return session.ended ? refuse("SETUP_AUTH_REQUIRED") : unavailable(session.error, NOTHING_SAVED);
  try {
    const result = await createContact({ accountId: session.user.id, rpc: callsAs(session.accessToken) }).run(asked);
    return result.ok ? Response.json(result.value, { headers: NO_STORE }) : refuse(result.code);
  } catch (error) {
    const missing = isMissing(error);
    // Reports come with migration 0203 and decisions with 0204, and the app may reach a server before them. Any other function that is missing is a fault.
    if (missing && (asked.command.kind === "report" || asked.command.kind === "decide")) return notReady();
    return unavailable(error, missing || (error instanceof PeopleUnavailable && error.nothingDone) ? NOTHING_SAVED : MAYBE_SAVED);
  }
}

async function readRequest(request: Request): Promise<SafetyRequest | Response> {
  try {
    const { data } = safetyRequestSchema.safeParse(await readPilotJson(request, BODY_LIMIT));
    return data ?? refuse("SAFETY_REQUEST_INVALID");
  } catch (error) {
    if (!(error instanceof PilotBodyError)) return unavailable(error, NOTHING_SAVED);
    return error.reason === "timeout" ? words("REQUEST_TIMEOUT", "The request didn't finish sending, so nothing was saved. Try again.", 408) : refuse("SAFETY_REQUEST_INVALID");
  }
}
