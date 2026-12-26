import { z } from "zod";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readSetupStatus } from "@/adapters/pilot/setup/onboarding";
import { workspaceContextSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { listPersonalContexts } from "@/lib/pilot/collection-scope";
import { createClient } from "@/lib/supabase/server";
import { NO_STORE, PILOT_UUID, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { noteFailedRead, readAllPages } from "@/lib/pilot/scope-context-read";
import { noteFailure } from "@/lib/observability/note-failure";

const businessContextSchema = z.object({
  businessId: PILOT_UUID, businessName: z.string(), venueId: PILOT_UUID,
  venueName: z.string(), role: z.enum(["owner", "staff"]),
});
const grantSchema = z.object({
  actor_id: PILOT_UUID,
  tenant_id: PILOT_UUID, tenant_kind: z.enum(["business", "personal"]),
  scope_kind: z.enum(["business_all", "venue", "personal"]), venue_id: PILOT_UUID.nullable(),
  revoked_at: z.string().nullable(), can_receive: z.boolean(), can_correct: z.boolean(),
  can_service: z.boolean(), can_count: z.boolean(), can_manage_collection: z.boolean(),
  role_label: z.string(), can_view_catalog: z.boolean(), view_cost: z.boolean(), enter_cost: z.boolean(),
  can_reconcile_pos: z.boolean(), can_manage_places: z.boolean(), can_place_sealed: z.boolean(),
});
/** The same rule as setup_internal.is_owner_grant (0175). It only decides which links to show; the database decides access. */
function isOwnerGrant(grant: z.infer<typeof grantSchema>): boolean {
  return grant.tenant_kind === "business" && grant.scope_kind === "business_all" && grant.role_label === "owner" && !grant.can_manage_collection
    && grant.can_view_catalog && grant.view_cost && grant.can_receive && grant.can_correct && grant.enter_cost && grant.can_service
    && grant.can_count && grant.can_reconcile_pos && grant.can_manage_places && grant.can_place_sealed;
}

export async function GET(request: Request): Promise<Response> {
  if (new URL(request.url).searchParams.size > 0) return pilotJson("Scope selection is not part of this request.", 400);
  try {
    const client: ReceivingDb = await createClient();
    let personal = await listPersonalContexts(client);
    if (personal.kind === "response") return personal.response;
    if (personal.kind === "member-without-actor") {
      // Joining makes the actor, so a member who has not finished it has none, and can open nothing yet. Row security also
      // hides one that was turned off, which keeps its refusal. One that is on was made since the first read: read again.
      const { actor } = await readSetupStatus(client);
      if (actor === "none") return Response.json({ accountId: personal.actorUserId, member: true, contexts: [] }, { headers: NO_STORE });
      if (actor === "active") personal = await listPersonalContexts(client);
      if (personal.kind !== "listed") return personal.response;
    }
    const business = await resolvePilotScope(request, client);
    let businessContexts: z.infer<typeof businessContextSchema>[] = [];
    if (business.kind === "resolved") {
      if (business.actorUserId !== personal.actorUserId || business.actorId !== personal.actorId) {
        return pilotJson("Your session changed. Sign in again.", 401);
      }
      businessContexts = [business.context];
    } else if (business.response.status === 409) {
      if (business.contextIdentity?.actorUserId !== personal.actorUserId || business.contextIdentity?.actorId !== personal.actorId) return pilotJson("Your session changed. Sign in again.", 401);
      const payload = z.array(businessContextSchema).safeParse(business.contexts);
      if (!payload.success) { noteFailure(payload.error); return pilotJson("Workspaces are temporarily unavailable.", 503); }
      businessContexts = payload.data;
    } else if (business.response.status !== 403) return business.response;

    const grantColumns = "actor_id,tenant_id,tenant_kind,scope_kind,venue_id,revoked_at,can_receive,can_correct,can_service,can_count,can_manage_collection,role_label,can_view_catalog,view_cost,enter_cost,can_reconcile_pos,can_manage_places,can_place_sealed";
    const grants = await readAllPages((from, to, countRows) => {
      const select = countRows
        ? client.from("scope_grants").select(grantColumns, { count: "exact" })
        : client.from("scope_grants").select(grantColumns);
      return select.eq("actor_id", personal.actorId).is("revoked_at", null).order("id").range(from, to);
    }, grantSchema);
    if (!grants.ok) { noteFailedRead(grants); return pilotJson("Workspaces are temporarily unavailable.", 503); }
    const capabilities = (kind: "business" | "personal", tenantId: string, venueId: string | null) => {
      const covering = grants.rows.filter((grant) => grant.actor_id === personal.actorId && grant.revoked_at === null && grant.tenant_id === tenantId && grant.tenant_kind === kind && (
        kind === "business" ? grant.scope_kind === "business_all" || (grant.scope_kind === "venue" && grant.venue_id === venueId)
          : grant.scope_kind === "personal" && grant.venue_id === null
      ));
      return { receive: covering.some((grant) => grant.can_receive), correct: covering.some((grant) => grant.can_correct), service: covering.some((grant) => grant.can_service), count: covering.some((grant) => grant.can_count), collection: covering.some((grant) => grant.can_manage_collection) };
    };
    const owned = new Set(grants.rows.filter((grant) => grant.actor_id === personal.actorId && grant.revoked_at === null && isOwnerGrant(grant)).map((grant) => grant.tenant_id));
    const contexts: WorkspaceContext[] = [
      ...businessContexts.map((item) => ({ kind: "business" as const, tenantId: item.businessId, tenantName: item.businessName, venueId: item.venueId, venueName: item.venueName, capabilities: capabilities("business", item.businessId, item.venueId), ...(owned.has(item.businessId) ? { owner: true as const } : {}) })),
      ...personal.contexts.map((item) => ({ kind: "personal" as const, tenantId: item.tenantId, tenantName: item.tenantName, venueId: null, capabilities: capabilities("personal", item.tenantId, null) })),
    ];
    const parsed = z.array(workspaceContextSchema).safeParse(contexts);
    if (!parsed.success) { noteFailure(parsed.error); return pilotJson("Workspaces are temporarily unavailable.", 503); }
    return Response.json({ accountId: personal.actorUserId, ...(personal.member ? { member: true } : {}), contexts: parsed.data }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("Workspaces are temporarily unavailable.", 503);
  }
}
