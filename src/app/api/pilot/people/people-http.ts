import { after } from "next/server";

import { createDoor } from "@/adapters/pilot/people/new-account";
import { createMember, isConnected } from "@/adapters/pilot/people/member";
import { callsAs } from "@/adapters/pilot/people/people-calls";
import { PeopleUnavailable } from "@/adapters/pilot/people/people-rpc";
import { peopleCommandSchema, type PeopleCommand, type PeopleResult } from "@/domains/pilot/people/port";
import { consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";
import { pinSession, type NoSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { notReady } from "@/lib/pilot/not-ready";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { closed, refuse, unavailable, words } from "./people-answers";

const BODY_LIMIT = 16384;

const NOTHING_SAVED = "Terroir can't answer right now, so nothing was saved. Try again in a moment.";
const MAYBE_SAVED = "We don't know if this was saved. Send it again in a moment. Nothing is saved twice.";
const MAYBE_MADE = "We don't know if your account was made. Send the form again in a moment. Sending it twice does no harm.";
const answer = <T>(result: PeopleResult<T, string>): Response => result.ok ? Response.json(result.value, { headers: NO_STORE }) : refuse(result.code);

/** POST /api/pilot/people. The body never says who is asking: that is the owner of the session, as Auth names them now. */
export async function commandPeople(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return words("NOT_ALLOWED", "Request not allowed.", 403);
  const command = await readCommand(request);
  if (command instanceof Response) return command;
  if (command.kind !== "create_account" && !isConnected(command)) return notReady();
  const early = await closed(NOTHING_SAVED);
  if (early) return early;
  let session: PinnedSession | NoSession;
  try {
    session = await pinSession();
  } catch (error) {
    return unavailable(error, NOTHING_SAVED);
  }
  try {
    if (command.kind === "create_account") return await createAccount(request, command, session);
    if (!("user" in session)) return session.ended ? refuse("SETUP_AUTH_REQUIRED") : unavailable(session.error, NOTHING_SAVED);
    return answer(await createMember({ accountId: session.user.id, rpc: callsAs(session.accessToken) }).run(command));
  } catch (error) {
    if (error instanceof PeopleUnavailable && error.nothingDone) return unavailable(error, NOTHING_SAVED);
    return unavailable(error, command.kind === "create_account" ? MAYBE_MADE : MAYBE_SAVED);
  }
}

async function readCommand(request: Request): Promise<PeopleCommand | Response> {
  try {
    const { data } = peopleCommandSchema.safeParse(await readPilotJson(request, BODY_LIMIT));
    return data ?? refuse("PEOPLE_REQUEST_INVALID");
  } catch (error) {
    if (error instanceof PilotBodyError && error.reason === "timeout") {
      return words("REQUEST_TIMEOUT", "The request didn't finish sending, so nothing was saved. Try again.", 408);
    }
    if (error instanceof PilotBodyError) return refuse("PEOPLE_REQUEST_INVALID");
    return unavailable(error, NOTHING_SAVED);
  }
}

/** Two people sharing a device must not mix: whoever is signed in joins with that account or signs out first. */
async function createAccount(request: Request, form: Extract<PeopleCommand, { kind: "create_account" }>, session: PinnedSession | NoSession): Promise<Response> {
  if ("user" in session) return refuse("PEOPLE_ALREADY_SIGNED_IN");
  if (!session.ended) return unavailable(session.error, NOTHING_SAVED);
  const attempt = consumeAuthAttempt(request.headers, "join-attempt");
  if (!attempt.ok) return refuse("PEOPLE_TOO_MANY_ATTEMPTS", { "Retry-After": String(attempt.retryAfterSeconds) });
  return answer(await createDoor(after).createAccount(form));
}
