import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { resolvePilotScope, pilotJson } from "@/lib/pilot/scope-context";
import { resolvePersonalScope } from "@/lib/pilot/collection-scope";
import type { ReceivingDb } from "./receiving-catalog";
import { adviceScopeSchema } from "@/domains/pilot/advice/contract";
import { noteFailure } from "@/lib/observability/note-failure";
export async function wineAdviceContext(request: Request) {
  const client: ReceivingDb = await createClient();
  const personal = new URL(request.url).searchParams.has("tenantId");
  const r = personal ? await resolvePersonalScope(request, client) : await resolvePilotScope(request, client);
  if (r.kind === "response") return r;
  const scope = adviceScopeSchema.parse({ actorUserId: r.actorUserId, actorId: r.actorId,
    tenantId: "tenantId" in r.context ? r.context.tenantId : r.context.businessId,
    venueId: "venueId" in r.context ? r.context.venueId : null });
  const title = "tenantName" in r.context ? r.context.tenantName : `${r.context.businessName} · ${r.context.venueName}`;
  const { data, error } = await client.from("scope_grants").select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_service,can_manage_collection,revoked_at")
    .eq("actor_id", scope.actorId).eq("tenant_id", scope.tenantId).is("revoked_at", null);
  const grants = z.array(z.object({ actor_id: z.string(), tenant_id: z.string(), tenant_kind: z.enum(["business", "personal"]), scope_kind: z.enum(["business_all", "venue", "personal"]), venue_id: z.string().nullable(), can_service: z.boolean(), can_manage_collection: z.boolean(), revoked_at: z.null() })).safeParse(data);
  if (error || !grants.success) { noteFailure(error ?? grants.error); return { kind: "response", response: pilotJson("Advice access is temporarily unavailable.", 503) } as const; }
  const canAssertFacts = grants.data.some(g => g.actor_id === scope.actorId && g.tenant_id === scope.tenantId && (scope.venueId === null
    ? g.tenant_kind === "personal" && g.scope_kind === "personal" && g.venue_id === null && g.can_manage_collection
    : g.tenant_kind === "business" && (g.scope_kind === "business_all" || g.scope_kind === "venue" && g.venue_id === scope.venueId) && g.can_service));
  return { kind: "resolved", client, scope, title, canAssertFacts } as const;
}
