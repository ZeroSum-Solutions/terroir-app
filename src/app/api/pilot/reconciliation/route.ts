import { z } from "zod";

import { posContext } from "@/adapters/pilot/pos-context";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { ReconciliationReadError, type ReconciliationReadErrorCode, readLiveReconciliationWindow } from "@/adapters/pilot/reconciliation";
import { custodyId, sameScope, type CustodyScope } from "@/domains/custody/contract";
import { micros } from "@/domains/pilot/reconciliation/contract";
import { NO_STORE, PILOT_UUID, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

const INSTANT_PATTERN = /T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

const instantParamSchema = z.string()
  .regex(INSTANT_PATTERN)
  .refine((value) => Number.isFinite(Date.parse(value)));

const posGrantRowSchema = z.object({
  actor_id: custodyId,
  tenant_id: custodyId,
  tenant_kind: z.string(),
  scope_kind: z.string(),
  venue_id: custodyId.nullable(),
  can_reconcile_pos: z.boolean(),
  revoked_at: z.string().nullable(),
});

async function recheckPosPermission(
  client: ReceivingDb,
  scope: CustodyScope,
): Promise<"allowed" | "denied" | "error"> {
  const { data, error } = await client.from("scope_grants")
    .select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_reconcile_pos,revoked_at")
    .eq("actor_id", scope.actorId)
    .eq("tenant_id", scope.tenantId)
    .is("revoked_at", null);
  const parsed = z.array(posGrantRowSchema).safeParse(data);
  if (error || !parsed.success) {
    noteFailure(error ?? parsed.error);
    return "error";
  }
  const allowed = parsed.data.some((g) =>
    g.revoked_at === null
    && g.actor_id === scope.actorId
    && g.tenant_id === scope.tenantId
    && g.tenant_kind === "business"
    && g.can_reconcile_pos
    && (g.scope_kind === "business_all" || (g.scope_kind === "venue" && g.venue_id === scope.venueId)));
  return allowed ? "allowed" : "denied";
}

function singleParam(params: URLSearchParams, name: string): { ok: true; value?: string } | { ok: false } {
  const all = params.getAll(name);
  if (all.length === 0) return { ok: true };
  if (all.length > 1 || all[0].trim() === "") return { ok: false };
  return { ok: true, value: all[0] };
}

function parseQueryParams(request: Request):
  | { ok: true; packageId?: string; openingAt?: string; cutoff?: string; closingSessionId?: string }
  | { ok: false } {
  const params = new URL(request.url).searchParams;
  const pkg = singleParam(params, "packageId");
  const open = singleParam(params, "openingAt");
  const cut = singleParam(params, "cutoff");
  const closing = singleParam(params, "closingSessionId");
  if (!pkg.ok || !open.ok || !cut.ok || !closing.ok) return { ok: false };
  // A named closing count already fixes its own window.
  if (closing.value !== undefined && (open.value !== undefined || cut.value !== undefined)) return { ok: false };

  let packageId: string | undefined;
  if (pkg.value !== undefined) {
    const parsed = PILOT_UUID.safeParse(pkg.value);
    if (!parsed.success) return { ok: false };
    packageId = parsed.data.toLowerCase();
  }

  let closingSessionId: string | undefined;
  if (closing.value !== undefined) {
    const parsed = PILOT_UUID.safeParse(closing.value);
    if (!parsed.success) return { ok: false };
    closingSessionId = parsed.data.toLowerCase();
  }

  let openingAt: string | undefined;
  if (open.value !== undefined) {
    const parsed = instantParamSchema.safeParse(open.value);
    if (!parsed.success) return { ok: false };
    openingAt = parsed.data;
  }

  let cutoff: string | undefined;
  if (cut.value !== undefined) {
    const parsed = instantParamSchema.safeParse(cut.value);
    if (!parsed.success) return { ok: false };
    cutoff = parsed.data;
  }

  if (openingAt && cutoff && micros(openingAt) >= micros(cutoff)) return { ok: false };
  return { ok: true, packageId, openingAt, cutoff, closingSessionId };
}

/** Failures a person can act on. Any other one stays neutral, so no internal detail is shown. */
const READ_FAILURES: Partial<Record<ReconciliationReadErrorCode, string>> = {
  reconciliation_limit_exceeded:
    "There are more sales or stock records here than one comparison can read, so nothing was compared. Trying again will not help.",
  reconciliation_records_changed: "Records were being saved while this was read. Try again in a moment.",
};

/**
 * Strictly read-only closing-shift reconciliation endpoint.
 * Re-checks scope authority after reading so mid-flight revocation never releases data.
 */
export async function GET(request: Request) {
  try {
    const ctx = await posContext(request);
    if (ctx.kind === "response") return ctx.response;

    const query = parseQueryParams(request);
    if (!query.ok) return pilotJson("Check the reconciliation window parameters.", 400);

    const view = await readLiveReconciliationWindow(ctx.client, ctx.scope, {
      packageId: query.packageId,
      openingAt: query.openingAt,
      cutoff: query.cutoff,
      closingSessionId: query.closingSessionId,
      includePos: ctx.permission,
    });

    const final = await resolvePilotScope(request, ctx.client);
    if (final.kind === "response") return final.response;
    const currentScope = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
    if (final.actorUserId !== ctx.actorUserId || !sameScope(currentScope, ctx.scope)) {
      return pilotJson("Venue access changed. Request reconciliation again.", 403);
    }
    if (ctx.permission || view.posIncluded) {
      const posCheck = await recheckPosPermission(ctx.client, ctx.scope);
      if (posCheck === "error") return pilotJson("Reconciliation is temporarily unavailable.", 503);
      if (posCheck === "denied") {
        return pilotJson("POS reconciliation access changed. Request reconciliation again.", 403);
      }
    }

    return Response.json({
      ...view,
      actorUserId: ctx.actorUserId,
      context: {
        businessName: ctx.context.businessName,
        venueName: ctx.context.venueName,
      },
    }, { headers: NO_STORE });
  } catch (error) {
    // The same answer whether the count never existed or belongs to another venue.
    if (error instanceof ReconciliationReadError && error.code === "reconciliation_session_unknown") {
      return pilotJson("That closing count was not found for this venue.", 404);
    }
    noteFailure(error);
    const known = error instanceof ReconciliationReadError ? READ_FAILURES[error.code] : undefined;
    return pilotJson(known ?? "Reconciliation is temporarily unavailable.", 503);
  }
}
