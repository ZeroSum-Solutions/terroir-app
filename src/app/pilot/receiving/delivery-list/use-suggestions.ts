"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { editDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { PilotScopeView } from "../receiving-api";
import type { useDeliveryReview } from "../use-delivery-review";
import { loadMatches, type RowMatchView } from "./match-api";

type Delivery = ReturnType<typeof useDeliveryReview>;
export type Suggestions = { state: "loading" | "ready" | "unavailable"; of: (row: DeliveryRow) => RowMatchView | null; retry: () => void };

/**
 * Asks for suggestions once each time the list opens. A full, single agreement is filled in for a row that has no
 * wine yet; everything else waits for the person. Nothing here is saved to stock.
 */
export function useSuggestions(scope: PilotScopeView, delivery: Delivery): Suggestions {
  const [answer, setAnswer] = useState<{ asked: Map<string, string>; matches: Map<string, RowMatchView> | null } | null>(null);
  const [round, setRound] = useState(0);
  const deliveryRef = useRef(delivery), scopeRef = useRef(scope);
  useEffect(() => { deliveryRef.current = delivery; scopeRef.current = scope; });
  useEffect(() => {
    let live = true;
    const rows = (deliveryRef.current.draft?.rows ?? []).filter((row) => row.status === "review" && row.product.trim() !== "");
    const asked = new Map(rows.map((row) => [row.id, row.product]));
    void (rows.length ? loadMatches(scopeRef.current, rows.map(({ id, product }) => ({ id, text: product }))) : Promise.resolve(new Map<string, RowMatchView>())).then((matches) => {
      if (!live) return;
      const { draft, changeRows } = deliveryRef.current;
      const fill = (draft?.rows ?? []).filter((row) => row.status === "review" && row.candidate === null && row.id !== draft?.activeRowId
        && asked.get(row.id) === row.product && matches?.get(row.id)?.preselected);
      if (fill.length) changeRows(fill.map((row) => row.id), (row) => editDeliveryRow(row, { candidate: matches!.get(row.id)!.suggestions[0].candidate, operationKey: crypto.randomUUID() }));
      setAnswer({ asked, matches });
    });
    return () => { live = false; };
  }, [round]);
  const of = useCallback((row: DeliveryRow) => answer?.asked.get(row.id) === row.product ? answer.matches?.get(row.id) ?? null : null, [answer]);
  return { state: answer === null ? "loading" : answer.matches === null ? "unavailable" : "ready", of, retry: () => { setAnswer(null); setRound((value) => value + 1); } };
}
