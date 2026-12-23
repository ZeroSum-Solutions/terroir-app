"use client";

import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { createSetupRequests, lotsToSetUp } from "@/domains/custody/batch-move";
import { sameScope } from "@/domains/custody/contract";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { loadStock } from "../physical-client-api";
import { plural } from "../service-words";
import { useWorkspaceAccess } from "../workspace-access";
import { BatchStatus } from "./batch-status";
import { useBatchCommand } from "./use-batch-command";

/**
 * Sets up every waiting delivery, then hands freshly read stock to the count plan. `canPlan` is false once a part of
 * the saved plan has started: that plan names exact deliveries, so it is finished first.
 */
export function CountSetup({ data, disabled, canPlan, onPlan, onWorking }: {
  data: StockWorkspace; disabled: boolean; canPlan: boolean; onPlan: (fresh: StockWorkspace) => boolean; onWorking: (working: boolean) => void;
}) {
  const { actorUserId, scope } = data, accessCurrent = useWorkspaceAccess();
  const setup = useBatchCommand("setup", actorUserId, scope);
  // The stock on this page is from before the set-up, so what was just set up is left out here.
  const [settled, setSettled] = useState<{ data: StockWorkspace; lotIds: ReadonlySet<string> } | null>(null);
  const [reading, setReading] = useState(false), [note, setNote] = useState(""), [unplanned, setUnplanned] = useState(false);
  const waiting = lotsToSetUp(data).filter(lot => settled?.data !== data || !settled.lotIds.has(lot.lotId));
  async function plan() {
    setReading(true); setNote("");
    const loaded = await loadStock({ businessId: scope.tenantId, venueId: scope.venueId });
    setReading(false);
    if (!accessCurrent()) return;
    const fresh = loaded.kind === "loaded" && loaded.data.actorUserId === actorUserId && sameScope(loaded.data.scope, scope) ? loaded.data : null;
    const planned = fresh !== null && onPlan(fresh);
    setUnplanned(!planned); setNote(planned ? "The count below includes them." : "The bottles are set up, but the count couldn’t be planned yet.");
  }
  async function finish(result: Awaited<ReturnType<typeof setup.send>>) {
    if (!result?.receipts.length) return;
    const lotIds = new Set(result.receipts.flatMap(receipt => receipt.kind === "physical_materialize_batch" ? receipt.lots.map(lot => lot.lotId) : []));
    setSettled(old => ({ data, lotIds: new Set([...(old?.data === data ? old.lotIds : []), ...lotIds]) }));
    if (canPlan) await plan();
  }
  /** A count can't start meanwhile: planning it again would replace the part that is starting. */
  async function work(task: () => Promise<void>) { onWorking(true); setNote(""); try { await task(); } finally { onWorking(false); } }
  const send = () => work(async () => finish(await setup.send(createSetupRequests(actorUserId, scope, waiting, () => crypto.randomUUID()))));
  const retry = () => work(async () => finish(await setup.retry()));
  if (!waiting.length && !setup.pending && !setup.result) return null;
  const bottles = waiting.reduce((sum, lot) => sum + lot.packageCount, 0);
  return <section aria-label="Deliveries to set up" className="space-y-sm rounded-card border border-rule bg-surface p-md shadow-card">
    {waiting.length ? <p className="text-control">{plural(waiting.length, "delivery has", "deliveries have")} {plural(bottles, "bottle")} that {bottles === 1 ? "isn’t" : "aren’t"} set up yet, so {bottles === 1 ? "it" : "they"} can’t be counted. Setting up doesn’t change stock.</p> : null}
    {waiting.length && canPlan && !setup.pending ? <PressButton tone="primary" busy={setup.busy || reading} disabled={disabled || setup.locked} onClick={() => void send()}>Set up {plural(waiting.length, "delivery", "deliveries")} and plan the count</PressButton> : null}
    {waiting.length && !canPlan ? <p className="text-control text-ink-soft">Finish or set aside every part of the count below first.</p> : null}
    <BatchStatus action="setup" command={setup} onRetry={() => void retry()} disabled={disabled} />
    {unplanned && canPlan ? <PressButton busy={reading} disabled={disabled} onClick={() => void work(plan)}>Plan the count from current stock</PressButton> : null}
    {note ? <p role="status" className="text-control text-ink-soft">{note}</p> : null}
  </section>;
}
