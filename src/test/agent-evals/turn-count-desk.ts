import {
  COUNT_ROLE, ProposalError, countProposalViewSchema, type CountIntent, type CountProposalView, type CountProposalWriter,
} from "@/domains/agents/proposal";
import type { StockSnapshot } from "@/domains/agents/tools/ports";

/**
 * The count half of the eval desk: an in-memory `CountProposalWriter` that
 * follows 0172's propose step closely enough to score a turn. It checks
 * `can_count` and `can_view_catalog` on the desk person's grant, then that each
 * item is in the world's stock (an open bottle, or a lot at its place), and
 * stores one pending row per proposal id; the same id returns the stored row.
 * It never touches stock: a count changes stock only when a person confirms it,
 * and no count case confirms. NOT MODELLED: the basis freeze, staleness at
 * confirmation and the confirm or undo writers (0172's SQL suites cover them).
 */
const lower = (value: string) => value.toLowerCase();

export function memoryCounts(capabilities: readonly string[], stock: Partial<StockSnapshot> = {}) {
  const rows = new Map<string, CountProposalView>();
  const lots = stock.lots ?? [];
  const bottles = stock.bottles ?? [];

  function basis(intent: CountIntent): CountProposalView["items"] {
    return intent.items.map((item) => {
      if (item.kind === "bottle") {
        const row = bottles.find((candidate) => lower(candidate.bottleId) === lower(item.bottleId) && candidate.status === "open");
        if (!row) throw new ProposalError("AGENT_COUNT_ITEM_UNAVAILABLE");
        return { kind: "bottle" as const, bottleId: lower(row.bottleId), lotId: lower(row.lotId), wineName: row.identity.wineName,
          locationLabel: row.locationLabel, capturedCapacityMl: row.capacityMl, expectedRemainingMl: row.remainingMl,
          countedRemainingMl: item.countedRemainingMl, stateVersion: 1 };
      }
      const row = lots.find((candidate) => lower(candidate.lotId) === lower(item.lotId) && lower(candidate.locationId) === lower(item.custodyLocationId));
      if (!row) throw new ProposalError("AGENT_COUNT_ITEM_UNAVAILABLE");
      return { kind: "sealed" as const, lotId: lower(row.lotId), custodyLocationId: lower(row.locationId), wineName: row.identity.wineName,
        locationLabel: row.locationLabel, expectedPackages: row.packageCount, countedPackages: item.countedPackages, postingVersion: 1 };
    });
  }

  const writer: CountProposalWriter = {
    async proposeCount(scope, intent, agentRole) {
      const held = new Set(capabilities);
      if (!held.has("can_count") || !held.has("can_view_catalog") || agentRole !== COUNT_ROLE) throw new ProposalError("STOCK_PERMISSION_DENIED");
      const id = lower(intent.proposalId);
      const stored = rows.get(id);
      if (stored) return structuredClone(stored);
      const items = basis(intent);
      const bottleCount = items.filter((item) => item.kind === "bottle").length;
      const view = countProposalViewSchema.parse({
        version: 1, id, kind: "count.commit", scopeKind: "venue", businessId: lower(scope.businessId), venueId: lower(scope.venueId),
        proposer: "agent", agentRole, operationKey: lower(intent.operationKey), digest: "c".repeat(64), status: "pending",
        undoState: "not_undone", undoEligible: false, canUndo: false, failureCode: null, result: null, undoResult: null,
        createdAt: "2026-06-15T12:00:00.000Z", decidedAt: null, createdByMe: true,
        summary: { itemCount: items.length, bottleCount, sealedCount: items.length - bottleCount, venueName: "Synthetic Venue",
          undoRestoresWithNewBottles: items.some((item) => item.kind === "sealed") },
        events: [{ kind: "proposed", at: "2026-06-15T12:00:00.000Z" }],
        items,
      });
      rows.set(id, view);
      return structuredClone(view);
    },
  };
  return { writer, rows };
}
