"use client";

import { useEffect, useState } from "react";

import type { CountProposalView } from "@/domains/agents";
import { loadProposalDetail, type AssistantScope } from "./assistant-api";

type Item = CountProposalView["items"][number];
type Wine = NonNullable<Item["identity"]>;

/**
 * Which wine each counted delivery is. The answer that prepares a count names
 * the wines without vintage or size, so those are read once while the count
 * waits. Quiet when they can't be read: the card then shows the names it has,
 * and Confirm never waits for this.
 */
export function useCountWines({ proposalId, items, pending, scope: { businessId, venueId } }: {
  proposalId: string; items: readonly Item[] | null; pending: boolean; scope: AssistantScope;
}): (item: Item) => Wine | undefined {
  const [read, setRead] = useState<{ proposalId: string; wines: ReadonlyMap<string, Wine | undefined> } | null>(null);
  const wines = read?.proposalId === proposalId ? read.wines : null;
  const missing = pending && wines === null && items !== null && items.some((item) => item.identity === undefined);

  useEffect(() => {
    if (!missing) return;
    const controller = new AbortController();
    void loadProposalDetail({ scope: { businessId, venueId }, proposalId, signal: controller.signal }).then((outcome) => {
      if (controller.signal.aborted || outcome.kind !== "ok") return;
      const { proposal } = outcome.data;
      if (proposal.id === proposalId && "items" in proposal) setRead({ proposalId, wines: new Map(proposal.items.map((item) => [item.lotId, item.identity])) });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [missing, proposalId, businessId, venueId]);

  return (item) => item.identity ?? wines?.get(item.lotId);
}
