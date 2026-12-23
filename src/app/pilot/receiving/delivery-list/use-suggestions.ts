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

/** The key each row got with a wine that was filled in for it. Kept while the page is open, because the list can close and open again. */
const FILLED = new Map<string, string>();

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
 * wine yet; everything else waits for the person. A substituted row is never filled in, and loses a wine that was:
 * the list names the wine that was ordered, not the one that came. Nothing here is saved to stock.
 * `hold` is true while rows must not change.
 */
export function useSuggestions(scope: PilotScopeView, delivery: Delivery, hold: boolean): Suggestions {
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
      // A wine filled in before the page was reloaded is known by being the same one. On a substituted row it is the person's own choice.
      for (const row of open) if (row.disposition !== "substitution" && row.operationKey && row.candidate && row.candidate.approvalId === sure(row)?.approvalId) FILLED.set(row.id, row.operationKey);
      const fill = open.filter((row) => row.candidate === null && row.id !== draft?.activeRowId && row.disposition !== "substitution" && row.product === row.sourceProduct && sure(row));
      if (fill.length) {
        const keys = new Map(fill.map((row) => [row.id, crypto.randomUUID() as string]));
        if (changeRows(fill.map((row) => row.id), (row) => editDeliveryRow(row, { candidate: sure(row), operationKey: keys.get(row.id)! }))) for (const [id, key] of keys) FILLED.set(id, key);
      }
      setAnswer({ matches });
    });
    return () => { live = false; };
  }, [round]);
  const draft = delivery.draft;
  useEffect(() => {
    if (hold || !answer) return;
    const wrong = (draft?.rows ?? []).filter((row) => row.status === "review" && row.disposition === "substitution" && row.operationKey !== null && FILLED.get(row.id) === row.operationKey);
    if (!wrong.length) return;
    let live = true;
    void Promise.resolve().then(() => { if (live) deliveryRef.current.changeRows(wrong.map((row) => row.id), (row) => editDeliveryRow(row, { candidate: null, operationKey: null })); });
    return () => { live = false; };
  }, [draft, answer, hold]);
  const of = useCallback((row: DeliveryRow) => answer?.matches?.get(row.id) ?? null, [answer]);
  return { state: answer === null ? "loading" : answer.matches === null ? "unavailable" : "ready", of, retry: () => { setAnswer(null); setRound((value) => value + 1); } };
}
