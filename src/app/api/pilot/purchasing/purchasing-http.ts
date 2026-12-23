import { physicalContext } from "@/adapters/pilot/physical-api";
import { readCostAccess, readPurchasingHistory, type PurchasingRead } from "@/adapters/pilot/purchasing";
import {
  DEFAULT_WINDOW_DAYS, purchasingResponseSchema, windowDaysSchema, type WindowDays,
} from "@/domains/analytics/market/history";
import { sameScope } from "@/domains/custody/contract";
import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";

const TOO_MUCH_HISTORY = "There is too much history here to add up in one go, so no figures are shown. A shorter period may work.";
const TOO_MUCH_HISTORY_ANY_PERIOD = "There is too much history here to add up in one go, so no figures are shown.";
const RECORDS_CHANGED = "The stock records changed while they were being added up, so no figures are shown. Try again.";
const QUERY_KEYS = new Set(["businessId", "venueId", "windowDays"]);

/** 7, 28 or 90 days, written exactly so. Anything else is refused, not rounded to the default. */
function windowDaysOf(params: URLSearchParams): WindowDays | null {
  if ([...params.keys()].some((key) => !QUERY_KEYS.has(key))) return null;
  const values = params.getAll("windowDays");
  if (values.length === 0) return DEFAULT_WINDOW_DAYS;
  if (values.length > 1 || !/^[0-9]{1,2}$/.test(values[0])) return null;
  const parsed = windowDaysSchema.safeParse(Number(values[0]));
  return parsed.success && String(parsed.data) === values[0] ? parsed.data : null;
}

type Unavailable = Extract<PurchasingRead, { status: "unavailable" }>;
/** A shorter period is suggested only when it can help: deliveries are read in full whatever the period is. */
function unavailableMessage(history: Unavailable): string {
  if (history.reason === "records_changed") return RECORDS_CHANGED;
  return history.shorterPeriodMayWork ? TOO_MUCH_HISTORY : TOO_MUCH_HISTORY_ANY_PERIOD;
}

/**
 * GET /api/pilot/purchasing. Reads one venue with the caller's own session.
 * Access is checked before the reads and again after them, so a grant revoked
 * in between never releases the figures. Without the cost grant no cost query
 * is sent and the answer has no cost field.
 */
export async function purchasingGet(request: Request): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const days = windowDaysOf(new URL(request.url).searchParams);
    if (days === null) return pilotJson("Choose 7, 28 or 90 days.", 400);

    const includeCost = await readCostAccess(context.client, context.scope);
    const history = await readPurchasingHistory(context.client, context.scope, { days, includeCost });
    const envelope = {
      actorUserId: context.actorUserId, scope: context.scope,
      context: { businessName: context.context.businessName, venueName: context.context.venueName },
      window: history.window, asOf: history.window.end,
    };
    const body = purchasingResponseSchema.parse(history.status === "available"
      ? { ...envelope, status: history.status, historyStart: history.historyStart, rows: history.rows }
      : { ...envelope, status: history.status, reason: history.reason, message: unavailableMessage(history) });

    const final = await resolvePilotScope(request, context.client);
    if (final.kind === "response") return final.response;
    const current = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
    if (final.actorUserId !== context.actorUserId || !sameScope(current, context.scope)) {
      return pilotJson("Venue access changed. Open purchasing again.", 403);
    }
    if (includeCost && !await readCostAccess(context.client, context.scope)) {
      return pilotJson("Your access to cost changed. Open purchasing again.", 403);
    }
    return Response.json(body, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    console.error("[pilot/purchasing] read failed", error instanceof Error ? error.name : "unknown");
    return pilotJson("Purchasing figures are temporarily unavailable. Try again.", 503);
  }
}
