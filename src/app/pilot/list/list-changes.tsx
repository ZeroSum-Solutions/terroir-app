"use client";

import { useState } from "react";
import { ActionDialog } from "@/components/action-dialog";
import { wineWords, type ListChange, type ListChangeAnswer, type ListRow } from "@/domains/pilot/list/contract";
import { useAnswerGuard, useLeaveGuard } from "../setup/setup-api";
import type { Asked } from "./list-api";
import { sendKept, takeEnd, type Kept } from "./pending";

export const STOCK_WORDS = "Bottles already here stay in stock under the old name.";
type Refusal = { status: number; code: string; message: string };
export type ChangeProps = {
  asked: Asked; row: ListRow; onDone: (answer: ListChangeAnswer) => void; onRefused: (refusal: Refusal) => void; onUnclear: () => void; onClose: () => void;
};
type Unkeyed<T> = T extends unknown ? Omit<T, "requestKey" | "accountId" | "businessId" | "venueId"> : never;

/** Sends one change. Refusals the person can act on here stay here; everything else goes to the page. */
export function useListChange({ asked, row, onDone, onRefused, onUnclear }: Omit<ChangeProps, "onClose">) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const answerGuard = useAnswerGuard();
  useLeaveGuard(busy);
  async function send(body: Unkeyed<ListChange>, words: string, handle: (refusal: Refusal) => boolean = () => false) {
    const current = answerGuard();
    setBusy(true);
    setMessage(null);
    const kept: Kept = { kind: "change", request: { requestKey: crypto.randomUUID(), accountId: asked.accountId, businessId: asked.businessId, venueId: asked.venueId, ...body }, packageIds: [row.packageId], words };
    const outcome = await sendKept(kept, { again: false });
    if (!current()) return;
    takeEnd(kept.request.requestKey);
    if (outcome.state === "changed") return onDone(outcome.answer);
    if (outcome.state !== "refused") return onUnclear();
    setBusy(false);
    if (handle(outcome)) return;
    if (outcome.status === 403 || outcome.code === "LIST_CHANGED") return onRefused(outcome);
    setMessage(outcome.message);
  }
  return { busy, message, send, clear: () => setMessage(null) };
}

export function RemoveDialog(props: ChangeProps) {
  const change = useListChange(props);
  return (
    <ActionDialog open title={`Remove ${props.row.wine}?`} description={`${wineWords(props.row)} leaves the list, and no new delivery of it can be recorded. ${STOCK_WORDS}`}
      confirmLabel={change.busy ? "Removing…" : "Remove from the list"} busy={change.busy} onClose={props.onClose}
      onConfirm={() => void change.send({ action: "remove", approvalId: props.row.approvalId }, `Remove ${wineWords(props.row)}.`)}>
      <p className="text-control text-ink-soft">To correct an old delivery of it later, put it back first. You can do that at any time under Removed.</p>
      {change.message ? <p role="alert" className="mt-sm text-control text-risk-ink">{change.message}</p> : null}
    </ActionDialog>
  );
}

export function PutBackDialog(props: ChangeProps) {
  const change = useListChange(props);
  return (
    <ActionDialog open tone="neutral" title={`Put ${props.row.wine} back?`} description={`${wineWords(props.row)} is on the list again and can be delivered. Its last prices come back with it.`}
      confirmLabel={change.busy ? "Putting back…" : "Put back on the list"} busy={change.busy} onClose={props.onClose}
      onConfirm={() => void change.send({ action: "put_back", approvalId: props.row.approvalId }, `Put ${wineWords(props.row)} back.`)}>
      {change.message ? <p role="alert" className="text-control text-risk-ink">{change.message}</p> : null}
    </ActionDialog>
  );
}
