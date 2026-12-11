import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { MAX_COLLECTION_TEXT_LENGTH } from "@/domains/pilot/collection/contract";
import { listPersonalContexts, resolvePersonalScope } from "./collection-scope";

const user = "f1571000-0000-4000-8000-000000000001";
const actor = "f1572000-0000-4000-8000-000000000001";
const tenant = "f1574000-0000-4000-8000-000000000001";
const foreign = "f1574000-0000-4000-8000-000000000002";
function client(overrides: Record<string, unknown> = {}, signedIn = true): ReceivingDb {
  const rows: Record<string, unknown> = {
    actors: [{ id: actor, auth_user_id: user, disabled_at: null }],
    scope_grants: [{ actor_id: actor, tenant_id: tenant, tenant_kind: "personal", scope_kind: "personal",
      venue_id: null, can_manage_collection: true, revoked_at: null }],
    tenants: [{ id: tenant, name: "My collection", kind: "personal" }],
    personal_contexts: [{ id: tenant, owner_actor_id: actor }], ...overrides,
  };
  return {
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: user } : null }, error: null }) },
    from: (table: string) => {
      const query = { select: () => query, eq: () => query, is: () => query,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data: rows[table], error: null })) };
      return query;
    },
  } as unknown as ReceivingDb;
}
const request = (query = "") => new Request(`http://127.0.0.1:3120/api/pilot/collection${query}`);
describe("owner-only personal scope", () => {
  it("applies the same tenant-name boundary as the workspace and export", async () => {
    const valid = await listPersonalContexts(client({ tenants: [{ id: tenant, name: "a".repeat(MAX_COLLECTION_TEXT_LENGTH), kind: "personal" }] }));
    expect(valid.kind).toBe("listed");
    const invalid = await listPersonalContexts(client({ tenants: [{ id: tenant, name: "a".repeat(MAX_COLLECTION_TEXT_LENGTH + 1), kind: "personal" }] }));
    expect(invalid.kind).toBe("response"); if (invalid.kind === "response") expect(invalid.response.status).toBe(503);
  });

  it("uses canonical actor and tenant without a fabricated venue", async () => {
    const result = await resolvePersonalScope(request(), client());
    expect(result).toEqual({ kind: "resolved", actorUserId: user, actorId: actor,
      context: { tenantId: tenant, tenantName: "My collection" } });
  });
  it("denies signed-out and foreign selection", async () => {
    for (const [req, db, status] of [[request(), client({}, false), 401],
      [request(`?tenantId=${foreign}`), client(), 403]] as const) {
      const result = await resolvePersonalScope(req, db);
      expect(result.kind).toBe("response");
      if (result.kind === "response") expect(result.response.status).toBe(status);
    }
  });
  it("does not accept commercial context parameters", async () => {
    const result = await resolvePersonalScope(request(`?tenantId=${tenant}&venueId=${foreign}`), client());
    expect(result.kind).toBe("response");
    if (result.kind === "response") expect(result.response.status).toBe(400);
  });
  it("does not union revoked or nonowner personal grants", async () => {
    const result = await listPersonalContexts(client({ personal_contexts: [{ id: tenant, owner_actor_id: foreign }] }));
    expect(result.kind === "listed" && result.contexts).toEqual([]);
    const revoked = await listPersonalContexts(client({ scope_grants: [{ actor_id: actor, tenant_id: tenant,
      tenant_kind: "personal", scope_kind: "personal", venue_id: null, can_manage_collection: true, revoked_at: "2026-10-11" }] }));
    expect(revoked.kind === "listed" && revoked.contexts).toEqual([]);
  });
  it("rejects a disabled actor even if a test transport returns its rows", async () => {
    const result = await listPersonalContexts(client({ actors: [{ id: actor, auth_user_id: user, disabled_at: "2026-10-11" }] }));
    expect(result.kind).toBe("response");
    if (result.kind === "response") expect(result.response.status).toBe(403);
  });
  it("uses only the active actor when an unexpected transport includes a disabled row", async () => {
    const result = await listPersonalContexts(client({ actors: [{ id: foreign, auth_user_id: user, disabled_at: "2026-10-11" },
      { id: actor, auth_user_id: user, disabled_at: null }] }));
    expect(result.kind === "listed" && result.actorId).toBe(actor);
  });
  it("maps rejected queries to an unavailable response", async () => {
    const db = client();
    db.from = (() => { throw new Error("synthetic transport failure"); }) as typeof db.from;
    const result = await listPersonalContexts(db);
    expect(result.kind).toBe("response");
    if (result.kind === "response") expect(result.response.status).toBe(503);
  });
  it("fails closed for malformed successful data", async () => {
    const result = await listPersonalContexts(client({ personal_contexts: null }));
    expect(result.kind).toBe("response");
    if (result.kind === "response") expect(result.response.status).toBe(503);
  });
});
