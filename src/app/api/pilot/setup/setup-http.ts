import type { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupRefusal, SetupUnavailable } from "@/adapters/pilot/setup/onboarding";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";
import { createClient } from "@/lib/supabase/server";
import { noteFailure } from "@/lib/observability/note-failure";

/** Setup and team bodies: the largest is 200 wine lines. */
export const SETUP_BODY_LIMIT = 131072;

type Session = { client: ReceivingDb; userId: string };

async function signedInUser(client: ReceivingDb): Promise<{ userId: string } | { response: Response }> {
  const authenticated = await client.auth.getUser();
  if (authenticated.error || !authenticated.data.user) {
    noteFailure(authenticated.error);
    const status = authenticated.error?.status;
    const unavailable = status === 0 || (status ?? 0) >= 500;
    return { response: pilotJson(unavailable ? "Setup is temporarily unavailable. Try again." : "Sign in again to continue.", unavailable ? 503 : 401) };
  }
  return { userId: authenticated.data.user.id };
}

/**
 * One setup or team request: the signed-in user is verified with Auth before the work and again after it, so an
 * answer is never returned to a session that changed in between. The database functions read the caller only from
 * the verified token; nothing in the body names an account.
 */
export async function setupRoute<T>(work: (session: Session) => Promise<T>, respond: (value: T) => Response = (value) => Response.json(value, { headers: NO_STORE })): Promise<Response> {
  try {
    const client: ReceivingDb = await createClient();
    const before = await signedInUser(client);
    if ("response" in before) return before.response;
    const value = await work({ client, userId: before.userId });
    const after = await signedInUser(client);
    if ("response" in after) return after.response;
    if (after.userId !== before.userId) return pilotJson("Your session changed. Sign in again.", 401);
    return respond(value);
  } catch (error) {
    return setupErrorResponse(error);
  }
}

export function setupErrorResponse(error: unknown): Response {
  noteFailure(error);
  if (error instanceof PilotBodyError) {
    // The same codes and headers as every other setup answer; never the submitted body.
    const [status, code, message] = error.reason === "too_large"
      ? [413, "SETUP_REQUEST_TOO_LARGE", "That is too much to send at once. Send up to 200 wines at a time."] as const
      : error.reason === "timeout"
        ? [408, "SETUP_REQUEST_TIMEOUT", "The request did not finish sending. Try again."] as const
        : [400, "SETUP_REQUEST_INVALID", SETUP_REFUSALS.SETUP_REQUEST_INVALID.message] as const;
    return Response.json({ code, message }, { status, headers: NO_STORE });
  }
  if (error instanceof SetupInputError) return Response.json({ code: "SETUP_REQUEST_INVALID", message: SETUP_REFUSALS.SETUP_REQUEST_INVALID.message }, { status: 400, headers: NO_STORE });
  if (error instanceof SetupRefusal) {
    const refusal = SETUP_REFUSALS[error.code];
    return Response.json({ code: error.code, message: refusal.message }, { status: refusal.status, headers: NO_STORE });
  }
  if (error instanceof SetupUnavailable && error.retryable) {
    return Response.json({ code: "SETUP_BUSY", message: "The restaurant was busy for a moment. Send it again; nothing is saved twice." }, { status: 503, headers: { ...NO_STORE, "Retry-After": "1" } });
  }
  return Response.json({ code: "SETUP_UNAVAILABLE", message: "We couldn't confirm that change. Reload to see what was saved, then try again." }, { status: 503, headers: NO_STORE });
}

export class SetupInputError extends Error {
  constructor() {
    super("setup_input_invalid");
    this.name = "SetupInputError";
  }
}

/** Reads and validates a JSON body; a body that does not parse is refused before the database is reached. */
export async function setupBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await readPilotJson(request, SETUP_BODY_LIMIT));
  if (!parsed.success) throw new SetupInputError();
  return parsed.data;
}

export function noQuery(request: Request): boolean {
  return new URL(request.url).searchParams.size === 0;
}
