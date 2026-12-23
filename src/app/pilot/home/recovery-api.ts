import type { WorkspaceContext, WorkspacePath } from "@/domains/personas/workspace-context";
import { workspaceHref } from "@/domains/personas/workspace-context";
import { collectionWorkspaceSchema } from "@/domains/pilot/collection/contract";
import { receivingScopeSchema } from "@/domains/pilot/receiving/review-draft";
import { adviceWorkspaceSchema } from "@/domains/pilot/advice/contract";
import { limitRead, readFetch } from "@/lib/pilot/read-fetch";
import { loadStock } from "../service/physical-client-api";
import { loadReceivingContext } from "../receiving/receiving-api";
import { readPendingReceipt } from "../receiving/pending-receipt";
import { loadPos } from "../count/pos-api";
import { adviceSummary, collectionSummary, correctionSummary, physicalSummary, posSummary, receivingSummary, readOnlyStorage, UNKNOWN_RECOVERY, type RecoverySummary } from "@/domains/pilot/recovery-overview";

export type RecoveryRow = RecoverySummary & { label: string; href: string };
type Identity = { actorUserId: string; actorId?: string };
type Group = { identity?: Identity; rows: RecoveryRow[] };
export async function loadRecoveryOverview(context: WorkspaceContext, signal: AbortSignal): Promise<RecoveryRow[]> {
  const row = (label: string, path: WorkspacePath, summary = UNKNOWN_RECOVERY): RecoveryRow => ({ label, href: workspaceHref(path, context), ...summary });
  const query = workspaceHref("/pilot/discovery", context).split("?")[1];
  const storage = () => { try { return readOnlyStorage(globalThis.localStorage); } catch { return null; } };
  const work: Promise<Group>[] = [];
  async function readJson(path: string) { const response = await readFetch(`${path}?${query}`, { cache: "no-store", signal }); if (!response.ok) throw new Error("recovery_access_unavailable"); return response.json(); }
  if (context.kind === "business" && (context.capabilities.service || context.capabilities.count)) {
    work.push((async () => {
      const defaults = [ ...(context.capabilities.service ? [row("Service", "/pilot/service")] : []), ...(context.capabilities.count ? [row("Count", "/pilot/count"), row("Sales records", "/pilot/count")] : []) ];
      try {
        const fresh = await loadStock({ businessId: context.tenantId, venueId: context.venueId }, signal);
        if (fresh.kind !== "loaded" || signal.aborted) return { rows: defaults };
        const { data } = fresh; const target = storage();
        const rows = [ ...(context.capabilities.service ? [row("Service", "/pilot/service", physicalSummary(target, data, "service"))] : []), ...(context.capabilities.count ? [row("Count", "/pilot/count", physicalSummary(target, data, "count"))] : []) ];
        if (context.capabilities.count) { try { const pos = await limitRead((limited) => loadPos(data.actorUserId, data.scope, limited), signal); rows.push(row("Sales records", "/pilot/count", pos.permission ? posSummary(target, pos.actorUserId, pos.scope) : UNKNOWN_RECOVERY)); } catch { rows.push(row("Sales records", "/pilot/count")); } }
        return { identity: { actorUserId: data.actorUserId, actorId: data.scope.actorId }, rows };
      } catch { return { rows: defaults }; }
    })());
  }
  if (context.kind === "business" && (context.capabilities.receive || context.capabilities.correct)) work.push((async () => {
    const defaults = [ ...(context.capabilities.receive ? [row("Receiving", "/pilot/receiving")] : []), ...(context.capabilities.correct ? [row("Receipt corrections", "/pilot/receiving")] : []) ];
    try {
      const fresh = await loadReceivingContext({ businessId: context.tenantId, venueId: context.venueId });
      if (fresh.kind !== "ready" || fresh.scope.businessId !== context.tenantId || fresh.scope.venueId !== context.venueId || signal.aborted) return { rows: defaults };
      const partition = receivingScopeSchema.safeParse({ actorUserId: fresh.scope.actorUserId, businessId: fresh.scope.businessId, venueId: fresh.scope.venueId });
      if (!partition.success || partition.data.businessId !== context.tenantId || partition.data.venueId !== context.venueId) return { rows: defaults };
      const validatedScope = { ...fresh.scope, ...partition.data };
      const target = storage(); let pending: "none" | "pending" | "blocked" = "blocked";
      if (target) {
        // Explicit facades prevent the normal workflow reader's legacy migration side effect.
        const local = readPendingReceipt(validatedScope, target);
        try { const legacy = readPendingReceipt(validatedScope, readOnlyStorage(globalThis.sessionStorage));
          pending = local.kind === "blocked" || legacy.kind === "blocked" || local.kind === "pending" && legacy.kind === "pending" && JSON.stringify(local.operation) !== JSON.stringify(legacy.operation) ? "blocked" : local.kind === "pending" || legacy.kind === "pending" ? "pending" : "none";
        } catch { pending = "blocked"; }
      }
      return { identity: { actorUserId: partition.data.actorUserId }, rows: [ ...(context.capabilities.receive ? [row("Receiving", "/pilot/receiving", receivingSummary(target, partition.data, pending))] : []), ...(context.capabilities.correct ? [row("Receipt corrections", "/pilot/receiving", correctionSummary(target, partition.data))] : []) ] };
    } catch { return { rows: defaults }; }
  })());
  if (context.kind === "personal" && context.capabilities.collection) work.push((async () => {
    try { const fresh = collectionWorkspaceSchema.parse(await readJson("/api/pilot/collection")); if (fresh.scope.tenantId !== context.tenantId || signal.aborted) throw new Error("scope_mismatch"); return { identity: { actorUserId: fresh.actorUserId, actorId: fresh.scope.actorId }, rows: [row("Collection", "/pilot/collection", collectionSummary(storage(), fresh))] }; }
    catch { return { rows: [row("Collection", "/pilot/collection")] }; }
  })());
  work.push((async () => {
    try { const fresh = adviceWorkspaceSchema.parse(await readJson("/api/pilot/discovery")); if (fresh.scope.tenantId !== context.tenantId || fresh.scope.venueId !== context.venueId || signal.aborted) throw new Error("scope_mismatch"); return { identity: { actorUserId: fresh.scope.actorUserId, actorId: fresh.scope.actorId }, rows: [row("Discover", "/pilot/discovery", adviceSummary(storage(), fresh.scope))] }; }
    catch { return { rows: [row("Discover", "/pilot/discovery")] }; }
  })());
  const results = await Promise.all(work);
  if (signal.aborted) return [];
  const identities = results.flatMap(r => r.identity ? [r.identity] : []);
  const changed = new Set(identities.map(i => i.actorUserId)).size > 1 || new Set(identities.flatMap(i => i.actorId ? [i.actorId] : [])).size > 1;
  return results.flatMap(r => r.rows).map(r => changed ? { ...r, ...UNKNOWN_RECOVERY } : r);
}
