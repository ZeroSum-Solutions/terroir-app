import { z } from "zod";

import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { canViewFinancialCost } from "@/lib/pilot/financial-visibility";
import type { ReceivingDb } from "../receiving-catalog";
import { PurchasingReadError } from "./pages";

const grantRowSchema = z.object({
  actor_id: custodyId, tenant_id: custodyId, tenant_kind: z.enum(["business", "personal"]),
  scope_kind: z.enum(["business_all", "venue", "personal"]), venue_id: custodyId.nullable(),
  can_view_catalog: z.boolean(), view_cost: z.boolean(), revoked_at: z.string().nullable(),
});

async function isActive(client: ReceivingDb, table: string, column: "disabled_at" | "archived_at", id: string): Promise<boolean> {
  const { data, error } = await client.from(table).select(`id,${column}`).eq("id", id);
  if (error || !Array.isArray(data)) throw new PurchasingReadError("read_unavailable", { cause: error });
  const row = (data as Record<string, unknown>[]).find((candidate) => candidate.id === id);
  return row !== undefined && row[column] === null;
}

/**
 * Whether the caller may see cost at this venue right now: one active grant on
 * the venue or the whole business must carry both catalog and cost. Asked
 * before the cost query and again after the reads. Only grants that cover this
 * venue are asked for, so grants on other venues cannot crowd it out of a capped
 * answer. A failed read throws, so it is never mistaken for an answer.
 */
export async function readCostAccess(client: ReceivingDb, scope: CustodyScope): Promise<boolean> {
  const [grants, actorActive, tenantActive, venueActive] = await Promise.all([
    client.from("scope_grants")
      .select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_view_catalog,view_cost,revoked_at")
      .eq("actor_id", scope.actorId).eq("tenant_id", scope.tenantId).eq("tenant_kind", "business").eq("view_cost", true)
      .is("revoked_at", null)
      .or(`scope_kind.eq.business_all,and(scope_kind.eq.venue,venue_id.eq.${custodyId.parse(scope.venueId)})`),
    isActive(client, "actors", "disabled_at", scope.actorId),
    isActive(client, "tenants", "archived_at", scope.tenantId),
    isActive(client, "venues", "archived_at", scope.venueId),
  ]);
  const rows = z.array(grantRowSchema).safeParse(grants.data);
  if (grants.error || !rows.success) throw new PurchasingReadError("read_unavailable", { cause: grants.error });
  return canViewFinancialCost({
    ...scope, actorActive, tenantActive, venueActive,
    grants: rows.data.map((row) => ({ actorId: row.actor_id, tenantId: row.tenant_id, tenantKind: row.tenant_kind,
      scopeKind: row.scope_kind, venueId: row.venue_id, canViewCatalog: row.can_view_catalog, viewCost: row.view_cost,
      revokedAt: row.revoked_at })),
  }, scope);
}
