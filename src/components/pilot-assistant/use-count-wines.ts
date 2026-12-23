"use client";

import { useEffect, useState } from "react";

import type { CountProposalView } from "@/domains/agents";
import { loadProposalDetail, type AssistantScope } from "./assistant-api";

export type CountItem = CountProposalView["items"][number];
type Wine = NonNullable<CountItem["identity"]>;
type Wines = ReadonlyMap<string, Wine | undefined>;

const winesIn = (items: readonly CountItem[]): Wines => new Map(items.map((item) => [item.lotId, item.identity]));
/** One count in one venue. An id reads the same in either case. */
const placeOf = (businessId: string, venueId: string | null, proposalId: string) => `${businessId}/${venueId}/${proposalId}`.toLowerCase();

/**
 * Which wine each counted delivery is. The answer that prepares a count names
 * the wines without vintage or size, so those are read once while it can be
 * confirmed or undone. Quiet when they can't be read: the card then shows the
 * names it has, and no decision waits for this.
 */
export function useCountWines({ proposalId, digest, items, open, scope: { businessId, venueId } }: {
  proposalId: string; /** What the card shows. Wines read for another version of the count are not used. */ digest: string; items: readonly CountItem[] | null;
  /** It can still be confirmed or undone. */
  open: boolean; scope: AssistantScope;
}): (item: CountItem) => Wine | undefined {
  const [read, setRead] = useState<{ place: string; digest: string; wines: Wines } | null>(null);
  const place = placeOf(businessId, venueId, proposalId);
  const wines = read?.place === place && read.digest === digest ? read.wines : null;
  const missing = open && wines === null && items !== null && items.some((item) => item.identity === undefined);

  useEffect(() => {
    if (!missing) return;
    const controller = new AbortController();
    void loadProposalDetail({ scope: { businessId, venueId }, proposalId, signal: controller.signal }).then((outcome) => {
      if (outcome.kind !== "ok") return;
      const { proposal } = outcome.data;
      if (!("items" in proposal) || placeOf(proposal.businessId, proposal.venueId, proposal.id) !== place || proposal.digest !== digest) return;
      setRead({ place, digest, wines: winesIn(proposal.items) });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [missing, place, proposalId, digest, businessId, venueId]);

  const known = items === null ? null : winesIn(items);
  return (item) => item.identity ?? wines?.get(item.lotId) ?? known?.get(item.lotId);
}
