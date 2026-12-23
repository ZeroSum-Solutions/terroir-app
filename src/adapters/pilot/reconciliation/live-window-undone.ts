import { z } from "zod";

import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { ReconciliationReadError } from "./live-window-schemas";

/** The list function returns only the newest 100 count proposals and has no cursor. */
export const COUNT_PROPOSAL_LIST_LIMIT = 100;

const sessionRef = z.object({ sessionId: custodyId }).nullable();
const countRowSchema = z.object({
  kind: z.literal("count.commit"),
  undoState: z.enum(["not_undone", "undone"]),
  result: sessionRef,
  undoResult: sessionRef,
});

export type UndoneCounts = {
  /** Undone counts and the compensating sessions that reversed them. Neither is a comparison. */
  excluded: ReadonlySet<string>;
  /** False when the list was full, so an older undone count could be missing from it. */
  complete: boolean;
  /** Sessions the list itself shows as standing. Only these can be trusted when it is not complete. */
  standing: ReadonlySet<string>;
};

const grantSchema = z.object({ scope_kind: z.string(), venue_id: custodyId.nullable(), can_view_catalog: z.boolean() });

/**
 * The list leaves count proposals out, without an error, for a caller who may not view the
 * catalog. So an empty list means "no counts were proposed" only for a caller who may.
 */
async function mayViewCounts(client: ReceivingDb, scope: CustodyScope): Promise<boolean> {
  const { data, error } = await client.from("scope_grants")
    .select("scope_kind,venue_id,can_view_catalog")
    .eq("actor_id", scope.actorId).eq("tenant_id", scope.tenantId).eq("tenant_kind", "business").is("revoked_at", null);
  const parsed = z.array(grantSchema).safeParse(data);
  if (error || !parsed.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
  return parsed.data.some((grant) => grant.can_view_catalog
    && (grant.scope_kind === "business_all" || (grant.scope_kind === "venue" && grant.venue_id === scope.venueId)));
}

/**
 * Reads which counts were undone through the caller's own authorised proposal list
 * (`pilot_agent_list_proposals_by_kind`). Read-only. An unreadable answer is a read
 * fault, never "nothing was undone".
 */
export async function readUndoneCounts(client: ReceivingDb, scope: CustodyScope): Promise<UndoneCounts> {
  const { data, error } = await client.rpc("pilot_agent_list_proposals_by_kind", {
    p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_kinds: ["count.commit"],
  });
  const parsed = z.array(countRowSchema).safeParse(data);
  if (error || !parsed.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
  if (parsed.data.length === 0 && !(await mayViewCounts(client, scope))) {
    throw new ReconciliationReadError("reconciliation_read_unavailable");
  }
  const excluded = new Set<string>();
  const standing = new Set<string>();
  for (const row of parsed.data) {
    if (row.undoState === "undone") {
      if (!row.result || !row.undoResult) throw new ReconciliationReadError("reconciliation_read_unavailable");
      excluded.add(row.result.sessionId);
      excluded.add(row.undoResult.sessionId);
    } else if (row.result) standing.add(row.result.sessionId);
  }
  return { excluded, standing, complete: parsed.data.length < COUNT_PROPOSAL_LIST_LIMIT };
}
