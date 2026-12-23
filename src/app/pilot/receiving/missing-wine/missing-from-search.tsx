"use client";
import { useMemo } from "react";
import type { useReceiving } from "../use-receiving";
import type { PilotScopeView } from "../receiving-api";
import { factsOf, namedColumns, type MissingWineFacts } from "./details";
import { MissingWine } from "./missing-wine";
import { useOwnership } from "./use-ownership";

/** The missing-wine step for the single search, once it answered that nothing matches. */
export function MissingFromSearch({ receiving, scope, locked }: { receiving: ReturnType<typeof useReceiving>; scope: PilotScopeView; locked: boolean }) {
  const { delivery, chooseAdded } = receiving, row = delivery.draft?.kind === "csv" ? delivery.row : null, words = receiving.query.trim();
  const ownership = useOwnership(scope, true);
  const named = useMemo(() => namedColumns(delivery.draft), [delivery.draft]);
  // Words the person typed over the row's own say which wine they mean, so nothing is taken from the row's columns.
  const facts: MissingWineFacts = row && words === row.sourceProduct.trim() ? factsOf(row, named, false) : { words, named: null, row, substituted: false, offered: false };
  return <MissingWine key={`${row?.id}:${words}`} scope={scope} ownership={ownership} facts={facts} locked={locked} slot={`missing:${scope.venueId}:search`}
    onAdded={(candidate) => chooseAdded(candidate) ? null : "This entry changed in the meantime, so it was left as it is. Search for the wine again."} />;
}
