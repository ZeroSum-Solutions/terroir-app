import { z } from "zod";

import { historyTimeSchema } from "@/domains/custody/bottle-history";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { readUndoneCounts, type UndoneCounts } from "../reconciliation/live-window-undone";

export class LastCountError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "LastCountError";
  }
}

const PAGE_SIZE = 100;
/** A venue with this many counts started and never saved on top is not answered from part of the list. */
const MAX_PAGES = 10;

const sessionSchema = z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, cutoff: historyTimeSchema });
const savedSchema = z.object({ session_id: custodyId });

/**
 * The newest count saved at the venue, or null when none ever was. A count that was started and
 * left is not a count: only a session with a reconciliation row was saved. An undone count is not
 * one either, and nor is the undo, which the ledger stores as a second saved count. Sessions are
 * read newest first, so the first page nearly always holds the answer.
 */
export async function readLastCount(client: ReceivingDb, scope: CustodyScope): Promise<{ sessionId: string; countedAt: string } | null> {
  let offset = 0;
  let undone: UndoneCounts | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data, error } = await client.from("pilot_count_sessions").select("id,owner_tenant_id,venue_id,cutoff")
      .eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId)
      .order("cutoff", { ascending: false }).order("id", { ascending: false }).range(offset, offset + PAGE_SIZE - 1);
    const sessions = z.array(sessionSchema).safeParse(data);
    if (error || !sessions.success) throw new LastCountError("last_count_unavailable");
    if (sessions.data.length === 0) return null;
    if (sessions.data.some((row) => row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId)) {
      throw new LastCountError("last_count_scope_mismatch");
    }
    const { data: savedData, error: savedError } = await client.from("pilot_count_reconciliations").select("session_id")
      .in("session_id", sessions.data.map((row) => row.id)).order("session_id");
    const saved = z.array(savedSchema).safeParse(savedData);
    if (savedError || !saved.success) throw new LastCountError("last_count_unavailable");
    const savedIds = new Set(saved.data.map((row) => row.session_id));
    // Read after the sessions, so an undo saved in between cannot pass for a count.
    if (savedIds.size > 0) undone ??= await readUndoneCounts(client, scope);
    const newest = sessions.data.find((row) => savedIds.has(row.id) && !undone?.excluded.has(row.id));
    if (newest) {
      // A full list may have dropped an older undone count, so only a count it shows as standing is trusted.
      if (undone && !undone.complete && !undone.standing.has(newest.id)) throw new LastCountError("last_count_undo_unknown");
      return { sessionId: newest.id, countedAt: newest.cutoff };
    }
    offset += sessions.data.length;
  }
  throw new LastCountError("last_count_limit_exceeded");
}
