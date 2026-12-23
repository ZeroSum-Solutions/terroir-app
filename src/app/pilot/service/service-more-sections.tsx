"use client";

import { useEffect } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { LocalServiceWork } from "@/domains/custody/workflow-admission";
import type { LocatedBottle, StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import { createSetupRequests, lotsToSetUp, setupSteps, unconfirmedLots, type BatchRequest } from "@/domains/custody/batch-move";
import { batchNeedsLook, BatchStatus } from "./batch-move/batch-status";
import { stepsWords } from "./batch-move/batch-words";
import { BATCH_WAITING, lotHeld } from "./batch-move/other-work";
import { useBatchCommand } from "./batch-move/use-batch-command";
import { HistoricalBottleBrowser } from "./historical-bottle-browser";
import { InventoryExportControl } from "./inventory-export-control";
import { MoreSection } from "./service-more";
import { plural, vintageWord } from "./service-words";
import { VenuePlacesPanel } from "./venue-places-panel";
import { VenueWineView } from "./venue-wine-view";

type Places = { selected: LocatedBottle | null; choices: LocatedBottle[] | null; onChoose: (bottleId: string) => void; refText: (bottleId: string) => string; getServiceWork: () => LocalServiceWork; locked: boolean; lockedHint: string; onCommitted: () => void; onDirty: (value: boolean) => void; needsAttention: boolean; placementOpen: boolean };
/** Moves and set-ups of several bottles: whether one is on its way, and those sent without an answer. */
export type BatchWork = { sending: boolean; move: BatchRequest | null; setup: BatchRequest | null };
export const NO_BATCH: BatchWork = { sending: false, move: null, setup: null };

/** Everything that is not pouring: each part starts closed and stays mounted so its checks keep running. */
export function ServiceMore({ data, canAct, viewOnly, setupLots, setupDisabled, setupHint, onPrepare, onBatchWork, onChooseFinished, revision, places }: {
  data: StockWorkspace; canAct: boolean; viewOnly: boolean; setupLots: StockLot[]; setupDisabled: boolean; setupHint: string;
  onPrepare: (lotId: string) => void; onBatchWork: (work: BatchWork) => void; onChooseFinished?: (bottleId: string) => void; revision?: string | null; places: Places;
}) {
  const { actorUserId, scope } = data, { actorId, tenantId, venueId } = scope;
  const key = `${actorUserId}:${actorId}:${tenantId}:${venueId}`;
  const options = { stock: data, onRecorded: places.onCommitted, onElsewhere: places.onCommitted };
  const move = useBatchCommand("move", actorUserId, scope, options), setup = useBatchCommand("setup", actorUserId, scope, options);
  const sending = move.busy || setup.busy, moving = move.pending, settingUp = setup.pending;
  useEffect(() => { onBatchWork({ sending, move: moving, setup: settingUp }); }, [onBatchWork, sending, moving, settingUp]);
  // A batch waits for single entries and place changes. They wait only for one about the same bottles. Checking an unanswered one is always open.
  const batchHint = places.lockedHint || (places.placementOpen ? "A place change is still open under “Places”. Finish or clear it first." : "");
  // A delivery too large for one batch keeps its own button below.
  const together = lotsToSetUp(data, settingUp).filter(lot => !lotHeld(moving, null, lot));
  // One in an unanswered request may be set up already: it waits for that answer instead of being offered again.
  const unsure = new Set(unconfirmedLots(data, settingUp).map(lot => lot.lotId)), offered = setupLots.filter(lot => !unsure.has(lot.lotId)), held = new Set(offered.filter(lot => lotHeld(moving, null, lot)).map(lot => lot.lotId));
  return <section aria-labelledby="service-more" className="space-y-sm">
    <h3 id="service-more" className="border-t border-rule pt-lg text-control font-medium text-ink-soft">Stock, places and past bottles</h3>
    <MoreSection key={viewOnly ? "view-only" : "full"} title="Stock by wine" hint="Every wine here, with open and sealed bottles by place." defaultOpen={viewOnly} forceOpen={batchNeedsLook(move) || !canAct && batchNeedsLook(setup)}>
      <VenueWineView data={data} batch={{ move, setup, locked: places.locked || places.placementOpen, lockedHint: batchHint }} /></MoreSection>
    {canAct ? <MoreSection title={`Set up received bottles (${offered.length})`} hint="Received bottles need setting up once before you can open or count them. This doesn’t change stock." forceOpen={batchNeedsLook(setup)}>
      {setupHint && offered.length ? <p role="status" className="mb-sm text-control text-ink-soft">{setupHint}</p> : null}
      <BatchStatus action="setup" command={setup} />
      {held.size ? <p role="status" className="mb-sm text-control text-ink-soft">{BATCH_WAITING}</p> : null}
      {together.length > 1 && stepsWords(setupSteps(together)) ? <p className="mb-xs text-control text-ink-soft">{stepsWords(setupSteps(together))}</p> : null}
      {together.length > 1 ? <PressButton className="mb-sm" busy={setup.busy} disabled={setupDisabled || setup.locked || move.busy}
        onClick={() => void setup.send(createSetupRequests(actorUserId, scope, together, () => crypto.randomUUID()))}>Set up {together.length === offered.length ? "all " : ""}{together.length} deliveries</PressButton> : null}
      {offered.length ? <ul aria-label="Received bottles to set up" className="grid gap-sm">{offered.map(lot => <li key={`${lot.lotId}:${lot.custodyLocationId}`} className="rounded-card border border-rule p-md">
        <p className="text-control font-medium">{lot.identity.wineName}</p>
        <p className="text-control text-ink-soft">{lot.identity.producerName} · {vintageWord(lot.identity)} · {lot.locationLabel} · {plural(lot.packageCount, "bottle")}</p>
        <PressButton className="mt-sm" disabled={setupDisabled || sending || held.has(lot.lotId)} onClick={() => onPrepare(lot.lotId)}>Set up {plural(lot.packageCount, "bottle")}</PressButton></li>)}</ul>
        : unsure.size ? null : <p className="text-control text-ink-soft">Every received bottle is set up.</p>}
    </MoreSection> : null}
    <HistoricalBottleBrowser key={`history:${key}`} actorUserId={actorUserId} scope={scope} onChoose={onChooseFinished} stockRevision={revision} />
    {places.needsAttention ? <p role="alert" className="text-control text-risk-ink">A place change is still open under “Places”. Finish or clear it before recording pours.</p> : null}
    <VenuePlacesPanel key={`places:${key}`} actorUserId={actorUserId} scope={scope} selected={places.selected} choices={places.choices} onChoose={places.onChoose} refText={places.refText} getServiceWork={places.getServiceWork} locked={places.locked || sending} lockedHint={places.lockedHint} onCommitted={places.onCommitted} onDirty={places.onDirty} />
    <MoreSection title="Download stock list" hint="A file of what is here now, for a spreadsheet."><InventoryExportControl key={key} actorUserId={actorUserId} scope={scope} venueName={data.context.venueName} /></MoreSection>
  </section>;
}
