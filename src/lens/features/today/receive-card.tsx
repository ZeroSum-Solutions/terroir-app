"use client";

import { useEffect, useState } from "react";
import type { CardOf } from "@/lens/core/cards";
import { placeLabel, sealedPackages, wineById } from "@/lens/core/selectors";
import type { Refusal } from "@/lens/core/store";
import { DEMO_RESET_EVENT, useDemoStore } from "@/lens/core/use-demo-store";
import { ProposalCard, useUndoOpen, type ProposalStatus } from "@/lens/ui/proposal-card";

/** receive.commit: confirm a waiting delivery into stock. Numbers come from the store. */
export function ReceiveCard({ card }: { card: CardOf<"receive.commit"> }) {
  const { state, confirmReceipt, declineReceipt } = useDemoStore();
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // The shelf count the receipt was confirmed from. Later stock moves (opening a bottle) must not change what this card says it did.
  const [confirmedFrom, setConfirmedFrom] = useState<{ operationId: string; from: number | null } | null>(null);
  useEffect(() => {
    const onReset = () => { setRefusal(null); setConfirmedFrom(null); };
    window.addEventListener(DEMO_RESET_EVENT, onReset);
    return () => window.removeEventListener(DEMO_RESET_EVENT, onReset);
  }, []);
  const receipt = state.log.findLast((op) => op.kind === "receive" && op.ref === card.deliveryId && !op.undone);
  const undoOpen = useUndoOpen(receipt?.operationId);
  const delivery = state.delivery.deliveryId === card.deliveryId ? state.delivery : null;
  const line = delivery?.lines[0];
  const wine = line ? wineById(line.wineId) : undefined;
  if (!delivery || !line || !wine) {
    return <ProposalCard card={card} caption="Delivery" status="out_of_date" title="Delivery unavailable" why="This delivery is no longer in the records."
      confirmLabel="Confirm receipt" actionable={false} onConfirm={() => {}} onNotNow={() => {}} />;
  }
  const packages = delivery.lines.reduce((sum, row) => sum + row.packages, 0);
  const inPlace = sealedPackages(state, line.wineId, line.placeId);
  const received = delivery.status === "received";
  const before = received ? (confirmedFrom && confirmedFrom.operationId === receipt?.operationId ? confirmedFrom.from : null) : inPlace;
  // Only a waiting (or put back) proposal previews a change; a declined or refused one shows stock as it stands.
  const previews = !refusal && (delivery.status === "waiting" || delivery.status === "undone");
  const status: ProposalStatus = received ? "received" : refusal ?? delivery.status;
  const confirm = () => {
    const from = inPlace;
    const result = confirmReceipt(delivery.deliveryId);
    setRefusal(result.ok ? null : result.refusal);
    if (result.ok) setConfirmedFrom({ operationId: result.operationId, from });
  };
  const why = refusal && !received ? "Stock did not change."
    : delivery.status === "received" ? (undoOpen ? "Added to stock. Undo shows for 10 seconds." : "Added to stock.")
    : delivery.status === "undone" ? "Put back. Confirm to add it to stock again."
    : delivery.status === "not_now" ? "Left for later. Stock did not change."
    : `From ${delivery.supplier}. Nothing changes in stock until you confirm.`;
  // The composed source line says the delivery is not in stock yet. It must not say so once it is.
  const shown = received ? { ...card, source: { ...card.source, why: `Delivery ${delivery.reference} is in stock.` } } : card;
  return (
    <ProposalCard
      card={shown}
      caption={`Delivery ${delivery.reference}`}
      wineId={line.wineId}
      status={status}
      title={`Receive ${packages} packages`}
      subtitle={<>{wine.producerName} {wine.wineName} · into {placeLabel(line.placeId)}</>}
      uncertain={line.vintage.uncertain ? [{ label: "Vintage", value: line.vintage.stated === null ? "Unknown" : String(line.vintage.stated),
        note: "Read from the delivery paper. Check one bottle label before you confirm." }] : []}
      rows={received && before === null ? [] : [{ label: `${placeLabel(line.placeId)} · ${wine.wineName}`, before, after: before === null ? null : received || previews ? before + line.packages : before, unit: "sealed" }]}
      why={why}
      confirmLabel="Confirm receipt"
      actionable={!received}
      onConfirm={confirm}
      onNotNow={() => { setRefusal(null); declineReceipt(delivery.deliveryId); }}
    >
      {received && before === null ? (
        <p className="mt-sm text-body-sm text-ink"><span className="font-figure tabular">{line.packages}</span> sealed packages added to {placeLabel(line.placeId)}</p>
      ) : null}
    </ProposalCard>
  );
}
