import { createProducerCommands, WRITE_PRODUCER } from "@/adapters/pilot/producers/producer-commands";
import { producerRequestSchema, type ProducerRequest } from "@/domains/pilot/producers/port";
import { pinSession, type NoSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { callsAs } from "@/lib/pilot/member-calls";
import { MemberCallFailed } from "@/lib/pilot/member-rpc";
import { notReady } from "@/lib/pilot/not-ready";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, unavailable, words } from "./producers-answers";

/** The longest request there can be is a page with a full `about`: about 1,300 letters. Each letter can be sent as six bytes, which makes about 8,000. */
const BODY_LIMIT = 16384;
/** Only about this try: an earlier one with the same key may have gone through, and its answer been lost. */
const NOTHING_DONE = "Terroir can't answer right now, and this try changed nothing. Try again in a moment.";
/** It doesn't promise that a retry does nothing twice: closing the profile in between erases the keys. */
const MAYBE_DONE = "We don't know if this went through. Try again in a moment.";

/** The API found no such function, so nothing ran. The app may be ahead of migration 0218; a hint that names this very function means other arguments, a fault. */
function neverRan(error: unknown, name: string): Response | null {
  const cause = error instanceof MemberCallFailed ? error.cause as { code?: unknown; hint?: unknown } | undefined : undefined;
  if (cause?.code !== "PGRST202") return null;
  return String(cause.hint).includes(`public.${name}(`) ? unavailable(error, NOTHING_DONE) : notReady();
}

/** POST /api/pilot/producers. The body never says who is asking: that is the owner of the session, as Auth names them now. */
export async function commandProducers(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return words("NOT_ALLOWED", "Request not allowed.", 403);
  const asked = await readRequest(request);
  if (asked instanceof Response) return asked;
  let session: PinnedSession | NoSession;
  try {
    session = await pinSession();
  } catch (error) {
    return unavailable(error, NOTHING_DONE);
  }
  if (!("user" in session)) return session.ended ? refuse("SETUP_AUTH_REQUIRED") : unavailable(session.error, NOTHING_DONE);
  try {
    const result = await createProducerCommands({ accountId: session.user.id, rpc: callsAs(session.accessToken) }).run(asked);
    return result.ok ? Response.json(result.value, { headers: NO_STORE }) : refuse(result.code);
  } catch (error) {
    const missing = neverRan(error, WRITE_PRODUCER);
    if (missing) return missing;
    if (error instanceof MemberCallFailed && error.nothingDone) return unavailable(error, NOTHING_DONE);
    return unavailable(error, MAYBE_DONE, "PRODUCER_UNCONFIRMED");
  }
}

async function readRequest(request: Request): Promise<ProducerRequest | Response> {
  try {
    const { data } = producerRequestSchema.safeParse(await readPilotJson(request, BODY_LIMIT));
    return data ?? refuse("PRODUCER_REQUEST_INVALID");
  } catch (error) {
    if (!(error instanceof PilotBodyError)) return unavailable(error, NOTHING_DONE);
    return error.reason === "timeout" ? words("REQUEST_TIMEOUT", "The request didn't finish sending, and this try changed nothing. Try again.", 408) : refuse("PRODUCER_REQUEST_INVALID");
  }
}
