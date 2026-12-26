import { z } from "zod";
import { collectionTextSchema } from "@/domains/pilot/collection/contract";
import { MEMBER_MARK } from "@/domains/pilot/people/port";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { NO_STORE, PILOT_UUID, pilotJson } from "./scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

const contextSchema = z.object({ tenantId: PILOT_UUID, tenantName: collectionTextSchema });
const actorSchema = z.object({ id: PILOT_UUID, auth_user_id: PILOT_UUID, disabled_at: z.string().nullable() });
const tenantSchema = z.object({ id: PILOT_UUID, name: collectionTextSchema, kind: z.literal("personal") });
const ownerSchema = z.object({ id: PILOT_UUID, owner_actor_id: PILOT_UUID });
const grantSchema = z.object({
  actor_id: PILOT_UUID, tenant_id: PILOT_UUID, tenant_kind: z.literal("personal"),
  scope_kind: z.literal("personal"), venue_id: z.null(),
  can_manage_collection: z.boolean(), revoked_at: z.string().nullable(),
});
export type PersonalContext = z.infer<typeof contextSchema>;
/** `member`: the server made this account for a member. It says which way to send someone, and gives no access. */
export type PersonalContextList =
  | { kind: "listed"; actorUserId: string; actorId: string; member?: true; contexts: PersonalContext[] }
  | { kind: "member-without-actor"; actorUserId: string; response: Response }
  | { kind: "response"; response: Response };
export type PersonalScopeResolution =
  | { kind: "resolved"; actorUserId: string; actorId: string; context: PersonalContext }
  | { kind: "response"; response: Response };

/** Owner-only canonical personal contexts. Presentation preferences confer no access. */
export async function listPersonalContexts(client: ReceivingDb): Promise<PersonalContextList> {
  try { return await listPersonalContextsImpl(client); } catch (error) {
    noteFailure(error);
    return { kind: "response", response: pilotJson("Collection data is temporarily unavailable.", 503) };
  }
}

async function listPersonalContextsImpl(client: ReceivingDb): Promise<PersonalContextList> {
  const auth = await client.auth.getUser();
  if (auth.error || !auth.data.user) {
    noteFailure(auth.error);
    const unavailable = auth.error?.status === 0 || (auth.error?.status ?? 0) >= 500;
    return { kind: "response", response: pilotJson(
      unavailable ? "Collection data is temporarily unavailable." : "Sign in required.",
      unavailable ? 503 : 401,
    ) };
  }
  const actorUserId = auth.data.user.id;
  // As Auth answered it, never as the cookie says it: only the server can write this part of an account.
  const member = auth.data.user.app_metadata?.[MEMBER_MARK] === true;
  const results = await Promise.all([
    client.from("actors").select("id,auth_user_id,disabled_at").eq("auth_user_id", actorUserId).is("disabled_at", null),
    client.from("scope_grants").select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_manage_collection,revoked_at")
      .eq("tenant_kind", "personal").eq("scope_kind", "personal").eq("can_manage_collection", true).is("venue_id", null).is("revoked_at", null),
    client.from("tenants").select("id,name,kind").eq("kind", "personal"),
    client.from("personal_contexts").select("id,owner_actor_id"),
  ]);
  const actors = z.array(actorSchema).safeParse(results[0].data);
  const grants = z.array(grantSchema).safeParse(results[1].data);
  const tenants = z.array(tenantSchema).safeParse(results[2].data);
  const owners = z.array(ownerSchema).safeParse(results[3].data);
  if (results.some((result) => result.error) || !actors.success || !grants.success
    || !tenants.success || !owners.success) {
    noteFailure(results.find((result) => result.error)?.error ?? actors.error ?? grants.error ?? tenants.error ?? owners.error);
    return { kind: "response", response: pilotJson("Collection data is temporarily unavailable.", 503) };
  }
  const currentActors = actors.data.filter((actor) => actor.auth_user_id === actorUserId && actor.disabled_at === null);
  if (currentActors.length === 0) {
    const response = pilotJson("Collection access is not assigned.", 403);
    return member ? { kind: "member-without-actor", actorUserId, response } : { kind: "response", response };
  }
  if (currentActors.length !== 1) {
    noteFailure(null, "PERSONAL_SCOPE_AMBIGUOUS");
    return { kind: "response", response: pilotJson("Collection data is temporarily unavailable.", 503) };
  }
  const actorId = currentActors[0].id;
  const eligible = new Set(grants.data.filter((grant) => grant.actor_id === actorId
    && grant.venue_id === null && grant.can_manage_collection && grant.revoked_at === null)
    .map((grant) => grant.tenant_id));
  const owned = new Set(owners.data.filter((owner) => owner.owner_actor_id === actorId).map((owner) => owner.id));
  const contexts = tenants.data.filter((tenant) => eligible.has(tenant.id) && owned.has(tenant.id))
    .map((tenant) => contextSchema.parse({ tenantId: tenant.id, tenantName: tenant.name }))
    .sort((left, right) => left.tenantName.localeCompare(right.tenantName) || left.tenantId.localeCompare(right.tenantId));
  if (new Set(contexts.map((context) => context.tenantId)).size !== contexts.length) {
    noteFailure(null, "PERSONAL_SCOPE_AMBIGUOUS");
    return { kind: "response", response: pilotJson("Collection data is temporarily unavailable.", 503) };
  }
  return { kind: "listed", actorUserId, actorId, ...(member ? { member } : {}), contexts };
}

/** Query selection narrows the current owner's contexts; it never creates one. */
export async function resolvePersonalScope(request: Request, client: ReceivingDb): Promise<PersonalScopeResolution> {
  const listed = await listPersonalContexts(client);
  if (listed.kind !== "listed") return { kind: "response", response: listed.response };
  const params = new URL(request.url).searchParams;
  const selected = params.getAll("tenantId");
  if (params.has("businessId") || params.has("venueId") || selected.length > 1
    || (selected.length === 1 && !PILOT_UUID.safeParse(selected[0]).success)) {
    return { kind: "response", response: pilotJson("Select a valid personal collection.", 400) };
  }
  if (selected.length === 1) {
    const context = listed.contexts.find((candidate) => candidate.tenantId === selected[0].toLowerCase());
    if (!context) return { kind: "response", response: pilotJson("Collection access is not assigned.", 403) };
    return { kind: "resolved", actorUserId: listed.actorUserId, actorId: listed.actorId, context };
  }
  if (listed.contexts.length === 0) {
    return { kind: "response", response: pilotJson("Collection access is not assigned.", 403) };
  }
  if (listed.contexts.length > 1) {
    return { kind: "response", response: Response.json({
      code: "personal_context_required", message: "Select a personal collection.", contexts: listed.contexts,
    }, { status: 409, headers: NO_STORE }) };
  }
  return { kind: "resolved", actorUserId: listed.actorUserId, actorId: listed.actorId, context: listed.contexts[0] };
}
