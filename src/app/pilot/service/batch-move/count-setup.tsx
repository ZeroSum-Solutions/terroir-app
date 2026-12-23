"use client";

import { useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { createSetupRequests, lotsToSetUp, setupSteps, unconfirmedLots } from "@/domains/custody/batch-move";
import { sameScope } from "@/domains/custody/contract";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { loadStock } from "../physical-client-api";
import { plural } from "../service-words";
import { useWorkspaceAccess } from "../workspace-access";
import { BatchStatus } from "./batch-status";
import { stepsWords } from "./batch-words";
import type { BatchCommand, BatchResult } from "./use-batch-command";

/**
 * Sets up every waiting delivery, then hands freshly read stock to the count plan. `canPlan` is false once a part of
 * the saved plan has started: that plan names exact deliveries, so it is finished first. `onPlan` answers with the
 * deliveries the new plan counts, or null when it couldn't be planned.
 */
export function CountSetup({ data, setup, disabled, canPlan, onPlan, onWorking }: {
  data: StockWorkspace; setup: BatchCommand; disabled: boolean; canPlan: boolean; onPlan: (fresh: StockWorkspace) => Promise<ReadonlySet<string> | null>; onWorking: (working: boolean) => void;
}) {
  const { actorUserId, scope } = data, accessCurrent = useWorkspaceAccess();
  // The stock on this page is from before the set-up, so what was just set up is left out here.
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [reading, setReading] = useState(false), [note, setNote] = useState(""), [unplanned, setUnplanned] = useState(false);
  const waiting = lotsToSetUp(data, setup.pending).filter(lot => !confirmed.has(lot.lotId));
  /** `left` is how many deliveries on this screen have no confirmation yet. */
  async function plan(ready: ReadonlySet<string>, left: number) {
    setReading(true); setNote("");
    const loaded = await loadStock({ businessId: scope.tenantId, venueId: scope.venueId });
    const fresh = accessCurrent() && loaded.kind === "loaded" && loaded.data.actorUserId === actorUserId && sameScope(loaded.data.scope, scope) ? loaded.data : null;
    const counted = fresh && await onPlan(fresh);
    setReading(false);
    setUnplanned(!counted);
    if (!counted) { setNote(`${left ? "The confirmed bottles" : "The bottles"} are set up, but the count couldn’t be planned yet.`); return; }
    const missing = [...ready].filter(lotId => !counted.has(lotId)).length;
    setNote([missing ? `${plural(missing, "delivery isn’t", "deliveries aren’t")} in the count below. Look at what’s in it before you start.` : "",
      left ? `The count below may not include everything: ${plural(left, "delivery isn’t", "deliveries aren’t")} confirmed as set up.` : "",
      missing || left ? "" : "The count below includes them."].filter(Boolean).join(" "));
  }
  async function finish(result: BatchResult | null) {
    if (!result?.receipts.length) return;
    const ready = new Set([...confirmed, ...result.receipts.flatMap(receipt => receipt.kind === "physical_materialize_batch" ? receipt.lots.map(lot => lot.lotId) : [])]);
    setConfirmed(ready);
    if (canPlan) await plan(ready, lotsToSetUp(data).filter(lot => !ready.has(lot.lotId)).length);
  }
  /** A count can't start meanwhile: planning it again would replace the part that is starting. */
  const working = useRef(false);
  async function work(task: () => Promise<void>) {
    if (working.current) return; // A second press in the same moment.
    working.current = true; onWorking(true); setNote("");
    try { await task(); } finally { working.current = false; onWorking(false); }
  }
  const send = () => work(async () => finish(await setup.send(createSetupRequests(actorUserId, scope, waiting, () => crypto.randomUUID()))));
  const retry = () => work(async () => finish(await setup.retry()));
  if (!waiting.length && !setup.pending && !setup.result && !setup.unreadable) return null;
  const elsewhere = ["elsewhere", "overtaken", "cleared"].includes(setup.result?.kind ?? ""), steps = stepsWords(setupSteps(waiting));
  const bottles = waiting.reduce((sum, lot) => sum + lot.packageCount, 0);
  return <section aria-label="Deliveries to set up" className="space-y-sm rounded-card border border-rule bg-surface p-md shadow-card">
    {waiting.length ? <p className="text-control">{plural(waiting.length, "delivery has", "deliveries have")} {plural(bottles, "bottle")} that {bottles === 1 ? "isn’t" : "aren’t"} set up yet, so {bottles === 1 ? "it" : "they"} can’t be counted. Setting up doesn’t change stock.{canPlan && !setup.pending && steps ? ` ${steps}` : ""}</p> : null}
    {waiting.length && canPlan && !setup.pending ? <PressButton tone="primary" busy={setup.busy || reading} disabled={disabled || setup.locked} onClick={() => void send()}>Set up {plural(waiting.length, "delivery", "deliveries")} and plan the count</PressButton> : null}
    {waiting.length && !canPlan ? <p className="text-control text-ink-soft">Finish or set aside every part of the count below first.</p> : null}
    <BatchStatus action="setup" command={setup} onRetry={() => void retry()} disabled={reading} />
    {(unplanned || elsewhere && !setup.pending) && canPlan ? <PressButton busy={reading} disabled={disabled || setup.busy} onClick={() => void work(() => plan(confirmed, waiting.length + unconfirmedLots(data, setup.pending).length))}>Plan the count from current stock</PressButton> : null}
    {note ? <p role="status" className="text-control text-ink-soft">{note}</p> : null}
  </section>;
}
