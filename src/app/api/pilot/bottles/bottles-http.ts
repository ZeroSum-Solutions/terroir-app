import { createBottleCommands, type OwnRow } from "@/adapters/pilot/bottles/bottle-commands";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { BOTTLES_REFUSALS, BOTTLES_VIEWS, bottleRequestSchema, bottlesQuerySchema, type BottleRequest, type BottlesRefusalCode } from "@/domains/pilot/bottles/port";
import { pinSession, type NoSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { isSameOrigin } from "@/lib/auth/session-http";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { noteFailure } from "@/lib/observability/note-failure";
import { callsAs } from "@/lib/pilot/member-calls";
import { MemberCallFailed } from "@/lib/pilot/member-rpc";
import { notReady } from "@/lib/pilot/not-ready";
import { openAccountReader } from "@/lib/pilot/public-read";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE } from "@/lib/pilot/scope-context";

const words = (code: string, message: string, status: number) => Response.json({ code, message }, { status, headers: NO_STORE });
const refuse = (code: BottlesRefusalCode) => words(code, BOTTLES_REFUSALS[code].message, BOTTLES_REFUSALS[code].status);
/** What a read can be refused with. None of these speaks of saving, because a read saves nothing. */
const READ_REFUSALS = {
  BOTTLES_REQUEST_INVALID: BOTTLES_REFUSALS.BOTTLES_REQUEST_INVALID,
  BOTTLES_NOT_FOUND: BOTTLES_REFUSALS.BOTTLES_NOT_FOUND,
  SETUP_AUTH_REQUIRED: BOTTLES_REFUSALS.SETUP_AUTH_REQUIRED,
};
const refuseRead = (code: keyof typeof READ_REFUSALS) => words(code, READ_REFUSALS[code].message, READ_REFUSALS[code].status);
/** Only about this try: an earlier one with the same key may have been saved, and its answer lost. */
function nothingSaved(cause: unknown): Response {
  noteFailure(cause);
  return words("BOTTLES_UNAVAILABLE", "Terroir can't answer right now, and this try saved nothing. Try again in a moment.", 503);
}
/**
 * The database API found no such function, so nothing ran. It names the function in its hint when that is there and takes other
 * arguments: a fault. Without the hint the app reached a server before the migration that brings the history (0212), the taking out (0227), the corrected year (0228) or what the owner says (0237).
 */
function notRun(error: unknown): "missing" | "mismatch" | null {
  const cause = error instanceof MemberCallFailed ? error.cause as { code?: unknown; hint?: unknown } | undefined : undefined;
  if (cause?.code !== "PGRST202") return null;
  return /public\.(read_personal_bottle_history|pilot_commit_physical_service|take_out_personal_bottle|correct_personal_wine_year|record_bottle_claim)\(/u.test(String(cause.hint)) ? "mismatch" : "missing";
}
/** Reads one row as the owner of this token: row security decides whether they see it. */
function rowsAs(accessToken: string): OwnRow {
  const client: ReceivingDb = createStatelessAuthClient();
  return (table, columns, id) => client.from(table).select(columns).eq("id", id).setHeader("Authorization", `Bearer ${accessToken}`).maybeSingle();
}

/** GET /api/pilot/bottles: one bottle with its history, one's own bottles of a wine, those that left, or every line of every bottle for a copy. The database reads from their token who asks. */
export async function readBottles(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data } = bottlesQuerySchema.safeParse(Object.fromEntries(asked));
  if (!data || asked.size !== Object.keys(data).length) return refuseRead("BOTTLES_REQUEST_INVALID");
  const account = await openAccountReader();
  // The screen looks at the sign-in again only when the refusal has this name, which the shared reader doesn't give.
  if (account instanceof Response) return account.status === 401 ? refuseRead("SETUP_AUTH_REQUIRED") : account;
  const from = data.after === undefined ? {} : { p_after: data.after };
  // A wine or a vintage that was merged answers for the one that it went into, so the ids of this answer can be others.
  const read = data.view === "wine"
    ? await account.read("read_my_bottles_of_wine", { p_wine_id: data.wineId, ...(data.editionId === undefined ? {} : { p_edition_id: data.editionId }), ...from }, BOTTLES_VIEWS.wine, READ_REFUSALS)
    : data.view === "gone" ? await account.read("read_my_gone_bottles", from, BOTTLES_VIEWS.gone.refine(({ rows }) => rows.every(({ gone }) => gone)), READ_REFUSALS)
    : data.view === "records" ? await account.read("read_my_bottle_records", from, BOTTLES_VIEWS.records, READ_REFUSALS)
    : await account.read("read_personal_bottle_history", { p_bottle_id: data.id, ...from }, BOTTLES_VIEWS.bottle.refine(({ bottle }) => bottle.bottleId === data.id), READ_REFUSALS);
  return read instanceof Response ? read
    : Response.json({ version: 1, accountId: account.accountId, view: data.view, body: read.value }, { headers: NO_STORE });
}

/** POST /api/pilot/bottles. The body never says who is asking: that is the owner of the session, as Auth names them now. */
export async function commandBottles(request: Request): Promise<Response> {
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
    const result = await createBottleCommands({ accountId: session.user.id, rpc: callsAs(session.accessToken), row: rowsAs(session.accessToken) }).run(asked);
    return result.ok ? Response.json(result.value, { headers: NO_STORE }) : refuse(result.refusal);
  } catch (error) {
    const unrun = notRun(error);
    if (unrun === "missing") return notReady();
    if (unrun || (error instanceof MemberCallFailed && error.nothingDone)) return nothingSaved(error);
    noteFailure(error);
    return refuse("BOTTLES_UNCONFIRMED");
  }
}

async function readRequest(request: Request): Promise<BottleRequest | Response> {
  try {
    const { data } = bottleRequestSchema.safeParse(await readPilotJson(request));
    return data ?? refuse("BOTTLES_REQUEST_INVALID");
  } catch (error) {
    if (!(error instanceof PilotBodyError)) return nothingSaved(error);
    return error.reason === "timeout" ? words("REQUEST_TIMEOUT", "The request didn't finish sending, and this try saved nothing. Try again.", 408) : refuse("BOTTLES_REQUEST_INVALID");
  }
}
