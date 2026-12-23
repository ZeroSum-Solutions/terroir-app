"use client";
import { useMemo } from "react";
import { saveDraft, type useAnswerGuard } from "../../setup/setup-api";
import type { useReceiving } from "../use-receiving";
import type { PilotScopeView } from "../receiving-api";
import { factsOf, namedColumns, slotFor, type MissingWineFacts } from "./details";
import { MissingWine } from "./missing-wine";
import { useOwnership } from "./use-ownership";

const SINGLE = "search:single";
/** Once the person searches for something else, typing for a wine that belongs to no row is given up. */
export function forgetSearchTyping({ actorUserId, venueId }: PilotScopeView) {
  if (actorUserId) for (const instead of [false, true]) saveDraft(actorUserId, slotFor(venueId, SINGLE, instead), null);
}

type Props = { receiving: ReturnType<typeof useReceiving>; scope: PilotScopeView; locked: boolean; guard: ReturnType<typeof useAnswerGuard> };

/** The missing-wine step for the single search, once it answered that nothing matches. */
export function MissingFromSearch({ receiving, scope, locked, guard }: Props) {
  const { delivery, chooseAdded, entryMark, tell } = receiving, entry = delivery.row, row = delivery.draft?.kind === "csv" ? entry : null, words = receiving.query.trim();
  const ownership = useOwnership(scope, true);
  const named = useMemo(() => namedColumns(delivery.draft), [delivery.draft]);
  // Words the person typed over the row's own say which wine they mean, so nothing is taken from the row's columns.
  const facts: MissingWineFacts = row && words === row.sourceProduct.trim() ? factsOf(row, named, false) : { words, named: null, row, substituted: false, offered: false };
  const substituted = entry?.disposition === "substitution", slot = slotFor(scope.venueId, row ? `search:${row.id}` : SINGLE, substituted);
  return <MissingWine key={`${slot}:${words}`} scope={scope} ownership={ownership} facts={facts} locked={locked} slot={slot} place={row?.id ?? words} mark={entryMark} guard={guard} rechecks onLeft={(message) => tell(scope, message)}
    onAdded={(candidate, began) => chooseAdded(candidate, began) ? null : "This entry changed in the meantime, so it was left as it is. Search for the wine again."} />;
}
