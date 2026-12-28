import type { z } from "zod";

import { createStorageCommands } from "@/adapters/pilot/storage/storage-commands";
import { isMediaRefusal, MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { isPeopleRefusal, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { isSafetyRefusal, SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { isStorageRefusal, STORAGE_REFUSALS, STORAGE_VIEWS, storageQuerySchema, storageRequestSchema, type StorageRequest } from "@/domains/pilot/storage/port";
import { pinSession, type NoSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { noteFailure } from "@/lib/observability/note-failure";
import { callsAs } from "@/lib/pilot/member-calls";
import { MemberCallFailed } from "@/lib/pilot/member-rpc";
import { notReady } from "@/lib/pilot/not-ready";
import { openAccountReader } from "@/lib/pilot/public-read";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";

const words = (code: string, message: string, status: number) => Response.json({ code, message }, { status, headers: NO_STORE });
/** A refusal keeps the words of the lane that names it. `bottleId` is the bottle that stopped an `arrange`. */
function refuse(code: string, bottleId?: string): Response {
  const refusal = isStorageRefusal(code) ? STORAGE_REFUSALS[code] : isMediaRefusal(code) ? MEDIA_REFUSALS[code]
    : isSafetyRefusal(code) ? SAFETY_REFUSALS[code] : isPeopleRefusal(code) ? PEOPLE_REFUSALS[code] : null;
  if (!refusal) throw new TypeError("Not a refusal.");
  return Response.json({ code, message: refusal.message, ...(bottleId ? { bottleId } : {}) }, { status: refusal.status, headers: NO_STORE });
}
/** Only about this try: an earlier one with the same key may have been saved, and its answer lost. */
function nothingSaved(cause: unknown): Response {
  noteFailure(cause);
  return words("STORAGE_UNAVAILABLE", "Terroir can't answer right now, and this try saved nothing. Try again in a moment.", 503);
}
/**
 * The database API found no such function, so nothing ran. It names the function in its hint when that is there and takes other
 * arguments: a fault. Without the hint the app reached a server before the migration that brings the function (0210).
 */
function notRun(error: unknown): "missing" | "mismatch" | null {
  const cause = error instanceof MemberCallFailed ? error.cause as { code?: unknown; hint?: unknown } | undefined : undefined;
  if (cause?.code !== "PGRST202") return null;
  return String(cause.hint).includes("public.run_storage_command(") ? "mismatch" : "missing";
}
/** The unit that was asked for, and among the loose bottles none that has a slot. */
function answers(query: { view: string; id?: string }, body: unknown): boolean {
  if (query.view === "unit") return (body as z.infer<typeof STORAGE_VIEWS.unit>).unit.unitId === query.id;
  return query.view !== "loose" || (body as z.infer<typeof STORAGE_VIEWS.loose>).rows.every(({ spot }) => spot === null);
}

/** GET /api/pilot/storage. The database reads from their token who asks, and checks that the cellar is theirs. */
export async function readStorage(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data } = storageQuerySchema.safeParse(Object.fromEntries(asked));
  if (!data || asked.size !== Object.keys(data).length) return refuse("STORAGE_REQUEST_INVALID");
  const account = await openAccountReader();
  // The screen looks at the sign-in again only when the refusal has this name, which the shared reader doesn't give.
  if (account instanceof Response) return account.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : account;
  const { tenantId, ...query } = data;
  const view: z.ZodType<unknown> = STORAGE_VIEWS[query.view];
  const read = await account.read("read_storage", { p_tenant_id: tenantId, p_query: query }, view.refine((body) => answers(query, body)), STORAGE_REFUSALS);
  return read instanceof Response ? read
    : Response.json({ version: 1, accountId: account.accountId, tenantId, view: query.view, body: read.value }, { headers: NO_STORE });
}

/** POST /api/pilot/storage. The body never says who is asking: that is the owner of the session, as Auth names them now. */
export async function commandStorage(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return words("NOT_ALLOWED", "Request not allowed.", 403);
  const asked = await readRequest(request);
  if (asked instanceof Response) return asked;
  let session: PinnedSession | NoSession;
  try {
    session = await pinSession();
  } catch (error) {
    return nothingSaved(error);
  }
  if (!("user" in session)) return session.ended ? refuse("SETUP_AUTH_REQUIRED") : nothingSaved(session.error);
  try {
    const result = await createStorageCommands({ accountId: session.user.id, rpc: callsAs(session.accessToken) }).run(asked);
    return result.ok ? Response.json(result.value, { headers: NO_STORE }) : refuse(result.refusal, result.bottleId);
  } catch (error) {
    const unrun = notRun(error);
    if (unrun === "missing") return notReady();
    if (unrun || (error instanceof MemberCallFailed && error.nothingDone)) return nothingSaved(error);
    noteFailure(error);
    return refuse("STORAGE_UNCONFIRMED");
  }
}

async function readRequest(request: Request): Promise<StorageRequest | Response> {
  try {
    const { data } = storageRequestSchema.safeParse(await readPilotJson(request));
    return data ?? refuse("STORAGE_REQUEST_INVALID");
  } catch (error) {
    if (!(error instanceof PilotBodyError)) return nothingSaved(error);
    return error.reason === "timeout" ? words("REQUEST_TIMEOUT", "The request didn't finish sending, and this try saved nothing. Try again.", 408) : refuse("STORAGE_REQUEST_INVALID");
  }
}
