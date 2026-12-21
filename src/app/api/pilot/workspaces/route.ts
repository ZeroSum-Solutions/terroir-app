import { z } from "zod";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { workspaceContextSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { listPersonalContexts } from "@/lib/pilot/collection-scope";
import { createClient } from "@/lib/supabase/server";
import { NO_STORE, PILOT_UUID, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { readAllPages } from "@/lib/pilot/scope-context-read";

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
});

export async function GET(request: Request): Promise<Response> {
  if (new URL(request.url).searchParams.size > 0) return pilotJson("Scope selection is not part of this request.", 400);
  try {
    const client: ReceivingDb = await createClient();
    const personal = await listPersonalContexts(client);
    if (personal.kind === "response") return personal.response;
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
      if (!payload.success) return pilotJson("Workspaces are temporarily unavailable.", 503);
      businessContexts = payload.data;
    } else if (business.response.status !== 403) return business.response;

    const grantColumns = "actor_id,tenant_id,tenant_kind,scope_kind,venue_id,revoked_at,can_receive,can_correct,can_service,can_count,can_manage_collection";
    const grants = await readAllPages((from, to, countRows) => {
      const select = countRows
        ? client.from("scope_grants").select(grantColumns, { count: "exact" })
        : client.from("scope_grants").select(grantColumns);
      return select.eq("actor_id", personal.actorId).is("revoked_at", null).order("id").range(from, to);
    }, grantSchema);
    if (!grants.ok) return pilotJson("Workspaces are temporarily unavailable.", 503);
    const capabilities = (kind: "business" | "personal", tenantId: string, venueId: string | null) => {
      const covering = grants.rows.filter((grant) => grant.actor_id === personal.actorId && grant.revoked_at === null && grant.tenant_id === tenantId && grant.tenant_kind === kind && (
        kind === "business" ? grant.scope_kind === "business_all" || (grant.scope_kind === "venue" && grant.venue_id === venueId)
          : grant.scope_kind === "personal" && grant.venue_id === null
      ));
      return { receive: covering.some((grant) => grant.can_receive), correct: covering.some((grant) => grant.can_correct), service: covering.some((grant) => grant.can_service), count: covering.some((grant) => grant.can_count), collection: covering.some((grant) => grant.can_manage_collection) };
    };
    const contexts: WorkspaceContext[] = [
      ...businessContexts.map((item) => ({ kind: "business" as const, tenantId: item.businessId, tenantName: item.businessName, venueId: item.venueId, venueName: item.venueName, capabilities: capabilities("business", item.businessId, item.venueId) })),
      ...personal.contexts.map((item) => ({ kind: "personal" as const, tenantId: item.tenantId, tenantName: item.tenantName, venueId: null, capabilities: capabilities("personal", item.tenantId, null) })),
    ];
    const parsed = z.array(workspaceContextSchema).safeParse(contexts);
    if (!parsed.success) return pilotJson("Workspaces are temporarily unavailable.", 503);
    return Response.json({ contexts: parsed.data }, { headers: NO_STORE });
  } catch {
    return pilotJson("Workspaces are temporarily unavailable.", 503);
  }
}
