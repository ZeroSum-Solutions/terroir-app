"use client";

import { useEffect } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { LocalServiceWork } from "@/domains/custody/workflow-admission";
import type { LocatedBottle, StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import { createSetupRequests, lotsToSetUp, unconfirmedLots } from "@/domains/custody/batch-move";
import { BatchStatus } from "./batch-move/batch-status";
import { batchWaiting } from "./batch-move/other-work";
import { useBatchCommand } from "./batch-move/use-batch-command";
import { HistoricalBottleBrowser } from "./historical-bottle-browser";
import { InventoryExportControl } from "./inventory-export-control";
import { MoreSection } from "./service-more";
import { plural, vintageWord } from "./service-words";
import { VenuePlacesPanel } from "./venue-places-panel";
import { VenueWineView } from "./venue-wine-view";

type Places = { selected: LocatedBottle | null; choices: LocatedBottle[] | null; onChoose: (bottleId: string) => void; refText: (bottleId: string) => string; getServiceWork: () => LocalServiceWork; locked: boolean; lockedHint: string; onCommitted: () => void; onDirty: (value: boolean) => void; needsAttention: boolean; placementOpen: boolean };
/** A move or set-up of several bottles: on its way, or sent without an answer. */
export type BatchWork = "clear" | "sending" | "waiting";
export const BATCH_WAITING = "A move or set-up of several bottles still has no answer. Press “Check again” under “Stock, places and past bottles” first.";

/** Everything that is not pouring: each part starts closed and stays mounted so its checks keep running. */
export function ServiceMore({ data, canAct, viewOnly, setupLots, setupDisabled, setupHint, onPrepare, onBatchWork, onChooseFinished, revision, places }: {
  data: StockWorkspace; canAct: boolean; viewOnly: boolean; setupLots: StockLot[]; setupDisabled: boolean; setupHint: string;
  onPrepare: (lotId: string) => void; onBatchWork: (work: BatchWork) => void; onChooseFinished?: (bottleId: string) => void; revision?: string | null; places: Places;
}) {
  const { actorUserId, scope } = data, { actorId, tenantId, venueId } = scope;
  const key = `${actorUserId}:${actorId}:${tenantId}:${venueId}`;
  const move = useBatchCommand("move", actorUserId, scope, places.onCommitted), setup = useBatchCommand("setup", actorUserId, scope, places.onCommitted);
  const work: BatchWork = move.busy || setup.busy ? "sending" : move.pending || setup.pending ? "waiting" : "clear";
  useEffect(() => { onBatchWork(work); }, [onBatchWork, work]);
  // A batch waits for single entries and place changes, and they wait for it. Checking an unanswered one is always open.
  const batchHint = places.lockedHint || (places.placementOpen ? "A place change is still open under “Places”. Finish or clear it first." : "");
  const placeWork = () => batchWaiting(actorUserId, scope) ? { form: null, failedSave: true } : places.getServiceWork();
  // A delivery too large for one batch keeps its own button below.
  const together = lotsToSetUp(data, setup.pending);
  // One in an unanswered request may be set up already: it waits for that answer instead of being offered again.
  const unsure = new Set(unconfirmedLots(data, setup.pending).map(lot => lot.lotId)), offered = setupLots.filter(lot => !unsure.has(lot.lotId));
  return <section aria-labelledby="service-more" className="space-y-sm">
    <h3 id="service-more" className="border-t border-rule pt-lg text-control font-medium text-ink-soft">Stock, places and past bottles</h3>
    <MoreSection key={viewOnly ? "view-only" : "full"} title="Stock by wine" hint="Every wine here, with open and sealed bottles by place." defaultOpen={viewOnly} forceOpen={move.pending !== null || !canAct && setup.pending !== null}>
      <VenueWineView data={data} batch={{ move, setup, locked: places.locked || places.placementOpen, lockedHint: batchHint }} /></MoreSection>
    {canAct ? <MoreSection title={`Set up received bottles (${offered.length})`} hint="Received bottles need setting up once before you can open or count them. This doesn’t change stock." forceOpen={setup.pending !== null}>
      {setupHint && offered.length ? <p role="status" className="mb-sm text-control text-ink-soft">{setupHint}</p> : null}
      <BatchStatus action="setup" command={setup} />
      {together.length > 1 ? <PressButton className="mb-sm" busy={setup.busy} disabled={setupDisabled || setup.locked || move.busy || move.pending !== null}
        onClick={() => void setup.send(createSetupRequests(actorUserId, scope, together, () => crypto.randomUUID()))}>Set up {together.length === offered.length ? "all " : ""}{together.length} deliveries</PressButton> : null}
      {offered.length ? <ul aria-label="Received bottles to set up" className="grid gap-sm">{offered.map(lot => <li key={`${lot.lotId}:${lot.custodyLocationId}`} className="rounded-card border border-rule p-md">
        <p className="text-control font-medium">{lot.identity.wineName}</p>
        <p className="text-control text-ink-soft">{lot.identity.producerName} · {vintageWord(lot.identity)} · {lot.locationLabel} · {plural(lot.packageCount, "bottle")}</p>
        <PressButton className="mt-sm" disabled={setupDisabled || setup.locked || move.busy || move.pending !== null} onClick={() => onPrepare(lot.lotId)}>Set up {plural(lot.packageCount, "bottle")}</PressButton></li>)}</ul>
        : unsure.size ? null : <p className="text-control text-ink-soft">Every received bottle is set up.</p>}
    </MoreSection> : null}
    <HistoricalBottleBrowser key={`history:${key}`} actorUserId={actorUserId} scope={scope} onChoose={onChooseFinished} stockRevision={revision} />
    {places.needsAttention ? <p role="alert" className="text-control text-risk-ink">A place change is still open under “Places”. Finish or clear it before recording pours.</p> : null}
    <VenuePlacesPanel key={`places:${key}`} actorUserId={actorUserId} scope={scope} selected={places.selected} choices={places.choices} onChoose={places.onChoose} refText={places.refText} getServiceWork={placeWork} locked={places.locked || work !== "clear"} lockedHint={places.lockedHint || (work === "waiting" ? BATCH_WAITING : "")} onCommitted={places.onCommitted} onDirty={places.onDirty} />
    <MoreSection title="Download stock list" hint="A file of what is here now, for a spreadsheet."><InventoryExportControl key={key} actorUserId={actorUserId} scope={scope} venueName={data.context.venueName} /></MoreSection>
  </section>;
}
