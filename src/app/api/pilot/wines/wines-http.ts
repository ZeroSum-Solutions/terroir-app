import { createWineCommands, isConnected } from "@/adapters/pilot/wines/wine-commands";
import { winesRequestSchema, type WinesRequest } from "@/domains/pilot/wines/port";
import { pinSession, type NoSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { callsAs } from "@/lib/pilot/member-calls";
import { MemberCallFailed } from "@/lib/pilot/member-rpc";
import { notReady } from "@/lib/pilot/not-ready";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, unavailable, words } from "./wines-answers";

/** The longest request there can be is a wine with 20 grapes of 100 letters and 100 pages that it is not. */
const BODY_LIMIT = 32768;
/** Only about this try: an earlier one with the same key may have been saved, and its answer lost. */
const NOTHING_SAVED = "Terroir can't answer right now, and this try saved nothing. Try again in a moment.";
const MAYBE_SAVED = "We don't know if this was saved. Look at the wine again before you send another request.";

/** The app may reach a server before the migration that brings the function (0208, 0209 or 0239). Then nothing ran. */
const isMissing = (error: unknown): boolean => error instanceof MemberCallFailed && (error.cause as { code?: unknown } | undefined)?.code === "PGRST202";

/** POST /api/pilot/wines. The body never says who is asking: that is the owner of the session, as Auth names them now. */
export async function commandWines(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return words("NOT_ALLOWED", "Request not allowed.", 403);
  const asked = await readRequest(request);
  if (asked instanceof Response) return asked;
  if (!isConnected(asked)) return notReady();
  let session: PinnedSession | NoSession;
  try {
    session = await pinSession();
  } catch (error) {
    return unavailable(error, NOTHING_SAVED);
  }
  if (!("user" in session)) return session.ended ? refuse("SETUP_AUTH_REQUIRED") : unavailable(session.error, NOTHING_SAVED);
  try {
    const result = await createWineCommands({ accountId: session.user.id, rpc: callsAs(session.accessToken) }).run(asked);
    return result.ok ? Response.json(result.value, { headers: NO_STORE }) : refuse(result.code);
  } catch (error) {
    if (isMissing(error)) return notReady();
    if (error instanceof MemberCallFailed && error.nothingDone) return unavailable(error, NOTHING_SAVED);
    return unavailable(error, MAYBE_SAVED, "WINES_UNCONFIRMED");
  }
}

async function readRequest(request: Request): Promise<WinesRequest | Response> {
  try {
    const { data } = winesRequestSchema.safeParse(await readPilotJson(request, BODY_LIMIT));
    return data ?? refuse("WINES_REQUEST_INVALID");
  } catch (error) {
    if (!(error instanceof PilotBodyError)) return unavailable(error, NOTHING_SAVED);
    return error.reason === "timeout" ? words("REQUEST_TIMEOUT", "The request didn't finish sending, and this try saved nothing. Try again.", 408) : refuse("WINES_REQUEST_INVALID");
  }
}
