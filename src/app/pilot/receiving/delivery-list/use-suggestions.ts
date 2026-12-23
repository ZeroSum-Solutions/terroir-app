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

/**
 * What to ask for each open row, with the producer and wine columns when the list has them. A row whose saved words are
 * not what the list reads as now has no `verbatim`, so it is only suggested.
 */
function questions({ draft }: Delivery): MatchQuestion[] {
  const named = new Map((draft?.kind === "csv" ? readDeliveryList(draft.sourceText).rows : []).map((row) => [row.sourceRow, row]));
  return (draft?.rows ?? []).filter((row) => row.status === "review" && listed(row) !== "").map((row) => {
    const found = named.get(row.sourceRow), source = found?.product === row.sourceProduct ? found : null;
    return { id: row.id, text: listed(row), ...(source ? { verbatim: source.verbatim } : {}), ...(source?.named?.wine ? source.named : {}) };
  });
}

/**
 * Asks for suggestions once each time the list opens. A full, single agreement is filled in for a row that has no
 * wine yet; everything else waits for the person. A row with a note or a difference is never filled in: the list names
 * the wine that was ordered, and the note may say that another one came. Nothing here is saved to stock.
 */
export function useSuggestions(scope: PilotScopeView, delivery: Delivery): Suggestions {
  const [answer, setAnswer] = useState<{ matches: Map<string, RowMatchView> | null } | null>(null);
  const [round, setRound] = useState(0);
  const deliveryRef = useRef(delivery), scopeRef = useRef(scope);
  useEffect(() => { deliveryRef.current = delivery; scopeRef.current = scope; });
  useEffect(() => {
    let live = true;
    const asked = questions(deliveryRef.current);
    void (asked.length ? loadMatches(scopeRef.current, asked) : Promise.resolve(new Map<string, RowMatchView>())).then((matches) => {
      if (!live) return;
      const { draft, changeRows } = deliveryRef.current, sure = (row: DeliveryRow) => { const match = matches?.get(row.id); return match?.preselected ? match.suggestions[0].candidate : null; };
      const open = (draft?.rows ?? []).filter((row) => row.status === "review");
      const fill = open.filter((row) => row.candidate === null && row.id !== draft?.activeRowId && row.disposition === "none" && row.note.trim() === "" && row.product === row.sourceProduct && sure(row));
      if (fill.length) changeRows(fill.map((row) => row.id), (row) => editDeliveryRow(row, { candidate: sure(row), operationKey: crypto.randomUUID() }));
      setAnswer({ matches });
    });
    return () => { live = false; };
  }, [round]);
  const of = useCallback((row: DeliveryRow) => answer?.matches?.get(row.id) ?? null, [answer]);
  return { state: answer === null ? "loading" : answer.matches === null ? "unavailable" : "ready", of, retry: () => { setAnswer(null); setRound((value) => value + 1); } };
}
