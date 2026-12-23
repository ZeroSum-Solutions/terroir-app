import { LossesReadError, readPilotLosses } from "@/adapters/pilot/losses-read";
import { physicalContext } from "@/adapters/pilot/physical-api";
import { sameScope } from "@/domains/custody/contract";
import { lossesRangeSchema, type LossesRange } from "@/domains/custody/losses";
import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";

const BAD_RANGE = "Choose a start and an end no more than 400 days apart.";
const BAD_LIMIT = "Ask for between 1 and 500 entries.";

/** `from` and `to` once each, `limit` at most once. The words say which part the read would refuse. */
function rangeFrom(request: Request): LossesRange | string {
  const params = new URL(request.url).searchParams;
  const from = params.getAll("from"), to = params.getAll("to"), limit = params.getAll("limit");
  if (limit.length > 1 || limit.some(value => !/^[0-9]{1,3}$/.test(value) || Number(value) < 1 || Number(value) > 500)) return BAD_LIMIT;
  if (from.length !== 1 || to.length !== 1) return BAD_RANGE;
  const parsed = lossesRangeSchema.safeParse({ from: from[0], to: to[0], ...(limit.length ? { limit: Number(limit[0]) } : {}) });
  return parsed.success ? parsed.data : BAD_RANGE;
}

/**
 * What the venue lost or gave away in a period. Read only: the database checks access and adds the totals.
 * Access is checked again after the read, so a session that changed meanwhile gets nothing.
 */
export async function getLosses(request: Request): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const range = rangeFrom(request);
    if (typeof range === "string") return pilotJson(range, 400);
    const losses = await readPilotLosses(context.client, context.actorUserId, context.scope, range);
    const fresh = await physicalContext(request);
    if (fresh.kind === "response") return fresh.response;
    if (fresh.actorUserId !== context.actorUserId || !sameScope(fresh.scope, context.scope)) return pilotJson("Venue access changed. Load losses again.", 403);
    return Response.json(losses, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof LossesReadError && error.code === "LOSSES_RANGE_INVALID") return pilotJson(BAD_RANGE, 400);
    if (error instanceof LossesReadError && error.code === "LOSSES_DENIED") return pilotJson("Pilot access is not assigned.", 403);
    noteFailure(error);
    return pilotJson("Losses are temporarily unavailable.", 503);
  }
}
