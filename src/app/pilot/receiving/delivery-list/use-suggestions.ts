"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { editDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { readDeliveryList } from "@/domains/pilot/receiving/delivery-import";
import type { MatchQuestion } from "@/domains/pilot/receiving/match-rows";
import type { PilotScopeView } from "../receiving-api";
import type { useDeliveryReview } from "../use-delivery-review";
import { loadMatches, type RowMatchView } from "./match-api";

type Delivery = ReturnType<typeof useDeliveryReview>;
export type Suggestions = { state: "loading" | "ready" | "unavailable"; of: (row: DeliveryRow) => RowMatchView | null; retry: () => void };

/** The supplier's own words. What a person typed into the entry form is a search, not what the list says. */
const listed = (row: DeliveryRow) => (row.sourceProduct.trim() ? row.sourceProduct : row.product).trim();

/** What to ask for each open row, with the producer and wine columns when the list has them. */
function questions({ draft }: Delivery): MatchQuestion[] {
  const named = new Map((draft?.kind === "csv" ? readDeliveryList(draft.sourceText).rows : []).map((row) => [row.sourceRow, row]));
  return (draft?.rows ?? []).filter((row) => row.status === "review" && listed(row) !== "").map((row) => {
    const source = named.get(row.sourceRow);
    return { id: row.id, text: listed(row), ...(source?.named?.wine && source.product === row.sourceProduct ? source.named : {}) };
  });
}

/**
 * Asks for suggestions once each time the list opens. A full, single agreement is filled in for a row that has no
 * wine yet; everything else waits for the person, also a row that
 * changed before the answer came. A substituted row is never filled in: the list names the wine that
 * was ordered, not the one that came. Nothing here is saved to stock.
 */
export function useSuggestions(scope: PilotScopeView, delivery: Delivery): Suggestions {
  const [answer, setAnswer] = useState<{ matches: Map<string, RowMatchView> | null } | null>(null);
  const [round, setRound] = useState(0);
  const deliveryRef = useRef(delivery), scopeRef = useRef(scope);
  useEffect(() => { deliveryRef.current = delivery; scopeRef.current = scope; });
  useEffect(() => {
    const leaving = new AbortController();
    const asked = questions(deliveryRef.current), revisions = new Map((deliveryRef.current.draft?.rows ?? []).map((row) => [row.id, row.revision]));
    void (asked.length ? loadMatches(scopeRef.current, asked, leaving.signal) : Promise.resolve(new Map<string, RowMatchView>())).then((matches) => {
      if (leaving.signal.aborted) return;
      const { keptRow, changeRows } = deliveryRef.current, inForm = keptRow()?.id;
      const sure = (row: DeliveryRow) => { const match = matches?.get(row.id); return match?.preselected ? match.suggestions[0].candidate : null; };
      // Decided on each row as it is kept now, which the screen may not show yet. A row that changed since the question is the person's.
      changeRows(asked.map((row) => row.id), (row) => row.status === "review" && row.revision === revisions.get(row.id) && row.candidate === null && row.id !== inForm
        && row.disposition !== "substitution" && row.product === row.sourceProduct && sure(row) ? editDeliveryRow(row, { candidate: sure(row), operationKey: crypto.randomUUID() }) : row);
      setAnswer({ matches });
    });
    return () => { leaving.abort(); };
  }, [round]);
  const of = useCallback((row: DeliveryRow) => answer?.matches?.get(row.id) ?? null, [answer]);
  return { state: answer === null ? "loading" : answer.matches === null ? "unavailable" : "ready", of, retry: () => { setAnswer(null); setRound((value) => value + 1); } };
}
