"use client";

import { useEffect, useId, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { AvailabilityRow } from "@/domains/custody/availability";
import { createBatchMoveRequest, createSetupRequests, DEFAULT_MOVE_REASON, lotsToSetUp, MOVE_BOTTLES_MAX, olderNotSetUp, setupSteps, unconfirmedLots, type BatchRequest } from "@/domains/custody/batch-move";
import { sameScope } from "@/domains/custody/contract";
import { canonicalPlaceName } from "@/domains/custody/place-name";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import type { VenuePlacesWorkspace } from "@/domains/custody/venue-place-contract";
import { plural } from "../service-words";
import { destinationChoices, placeInUse, tidy } from "../venue-place-missing";
import { loadVenuePlaces } from "../venue-places-api";
import { stepsWords } from "./batch-words";
import { namePlaces } from "./place-names";
import type { BatchCommand } from "./use-batch-command";

const INPUT = "mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";

export type BatchMoveControls = { move: BatchCommand; setup: BatchCommand; locked: boolean; lockedHint: string };
type Props = BatchMoveControls & { data: StockWorkspace; rows: AvailabilityRow[]; packageId: string; placeId: string; wineName: string; onPlaces: (places: VenuePlacesWorkspace) => void };

/** "Move bottles" for one wine. Shown only to people who may put sealed bottles away. */
export function BatchMove({ data, onPlaces, ...props }: Props) {
  const { actorUserId, scope: { actorId, tenantId, venueId } } = data;
  const [read, setPlaces] = useState<VenuePlacesWorkspace | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0), [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void loadVenuePlaces(actorUserId, { actorId, tenantId, venueId }, controller.signal)
      .then(value => { if (!controller.signal.aborted) { setPlaces(value); onPlaces(value); } }, () => { if (!controller.signal.aborted) setPlaces("failed"); });
    return () => controller.abort();
  }, [actorUserId, actorId, tenantId, venueId, attempt, onPlaces]);
  // Places read for another venue or person are never offered while the new ones load.
  const places = read === null || read === "failed" || read.actorUserId === actorUserId && sameScope(read.scope, data.scope) ? read : null;
  const toggleId = useId(), wasOpen = useRef(false);
  // The form and its button take turns, so closing the form gives focus back to the button.
  useEffect(() => { if (wasOpen.current && !open) document.getElementById(toggleId)?.focus(); wasOpen.current = open; }, [open, toggleId]);
  // Also when the answer came from checking again or from another tab: a form left open would move as many a second time.
  const { result } = props.move;
  if (open && result && ["confirmed", "elsewhere", "overtaken"].includes(result.kind) && result.requests.some(request => request.action === "move" && request.command.packageId === props.packageId)) setOpen(false);
  if (places === "failed") return <div className="mt-sm @4xl:col-span-2"><p role="status" className="text-control text-ink-soft">Places couldn’t load, so bottles can’t be moved from here yet.</p>
    <PressButton className="mt-xs" onClick={() => { setPlaces(null); setAttempt(value => value + 1); }}>Load places again</PressButton></div>;
  if (!places?.permissions.placeSealed) return null;
  return <div className="mt-sm min-w-0 @4xl:col-span-2">
    {open ? <MoveForm {...props} data={data} places={places} close={() => setOpen(false)} />
      : <PressButton id={toggleId} onClick={() => { props.move.dismiss(); setOpen(true); }}>Move bottles<span className="sr-only"> of {props.wineName}</span></PressButton>}
  </div>;
}

function MoveForm({ data, rows, packageId, placeId, wineName, places, move, setup, locked, lockedHint, close }: Omit<Props, "onPlaces"> & { places: VenuePlacesWorkspace; close: () => void }) {
  const headingId = useId(), hintId = useId(), section = useRef<HTMLElement>(null);
  const [chosenSource, setSource] = useState(placeId), [chosenDestination, setDestination] = useState("");
  const [amount, setAmount] = useState(""), [reason, setReason] = useState(""), [refused, setRefused] = useState(false);
  useEffect(() => { section.current?.focus(); }, []);
  const name = namePlaces(places.places);
  const sources = rows.filter(row => row.packageId === packageId && (row.conflicting || row.sealedPackages !== 0 && row.sealedPackages !== null));
  // A place that left this read, or the menu, goes back to asking.
  const source = sources.find(row => row.custodyLocationId === chosenSource) ?? (sources.length === 1 ? sources[0] : null);
  const destinations = source ? destinationChoices(places.places, source.custodyLocationId) : [];
  const destination = destinations.some(place => place.placeId === chosenDestination) ? chosenDestination : "";
  const here = (lots: ReturnType<typeof lotsToSetUp>) => lots.filter(lot => lot.identity.packageId === packageId && lot.custodyLocationId === source?.custodyLocationId);
  const waiting = here(lotsToSetUp(data, setup.pending)), older = source ? olderNotSetUp(data, packageId, source.custodyLocationId, setup.pending) : "none";
  const unanswered = here(unconfirmedLots(data, setup.pending));
  const waitingBottles = waiting.reduce((sum, lot) => sum + lot.packageCount, 0);
  const most = source && !source.conflicting ? Math.min(source.preparedSealed, MOVE_BOTTLES_MAX) : 0;
  const quantity = /^[0-9]{1,3}$/.test(amount.trim()) ? Number(amount.trim()) : 0;
  const tooLong = tidy(reason) !== "" && !canonicalPlaceName.safeParse(tidy(reason)).success;
  const missing = !source ? "Choose where the bottles are now."
    : source.conflicting ? "Stock changed while loading. Refresh stock."
      : !placeInUse(places.places, source.custodyLocationId) ? "The place these bottles are in is no longer used, so they can’t be moved from it here."
      : most === 0 ? unanswered.length ? "These bottles are waiting for an answer. Check again above first." : waiting.length ? "Set these bottles up first." : "No sealed bottles here can be moved."
        : quantity < 1 || quantity > most ? `Enter how many to move, from 1 to ${most}.`
          : !destination ? "Choose where they go." : tooLong ? "Use a shorter reason, up to 200 characters." : null;
  const busy = move.busy || setup.busy, blocked = locked || move.locked || setup.locked;

  async function submit() {
    if (!source || missing || blocked) return;
    let request: BatchRequest;
    setRefused(false);
    try { request = createBatchMoveRequest(data.actorUserId, places, source, { quantity, destinationPlaceId: destination, reason }, crypto.randomUUID()); } catch { setRefused(true); return; }
    await move.send([request]);
  }
  return <section ref={section} tabIndex={-1} aria-labelledby={headingId} className="min-w-0 space-y-sm rounded-card border border-rule bg-surface-raised p-sm focus-ring">
    <h5 id={headingId} className="break-words font-serif text-subheading">Move bottles of {wineName}</h5>
    <div className="grid gap-sm @xl:grid-cols-2">
      <label className="block min-w-0 text-control font-medium">From<SelectField className={INPUT} disabled={busy} value={source?.custodyLocationId ?? ""} onChange={event => setSource(event.target.value)}>
        <option value="">Choose a place</option>{sources.map(row => <option key={row.key} value={row.custodyLocationId}>{name(row.custodyLocationId)}</option>)}</SelectField></label>
      <label className="block min-w-0 text-control font-medium">To<SelectField className={INPUT} disabled={busy || !source} value={destination} onChange={event => setDestination(event.target.value)}>
        <option value="">Choose a place</option>{destinations.map(place => <option key={place.placeId} value={place.placeId}>{name(place.placeId)}</option>)}</SelectField></label>
      <label className="block min-w-0 text-control font-medium">How many<input className={INPUT} inputMode="numeric" autoComplete="off" maxLength={3} disabled={busy || most === 0} value={amount} aria-describedby={hintId}
        aria-invalid={amount !== "" && (quantity < 1 || quantity > most) ? true : undefined} onChange={event => setAmount(event.target.value)} /></label>
      <label className="block min-w-0 text-control font-medium">Reason (optional)<input className={INPUT} autoComplete="off" maxLength={200} disabled={busy} placeholder={DEFAULT_MOVE_REASON} value={reason} onChange={event => setReason(event.target.value)} /></label>
    </div>
    {source && !source.conflicting ? <p className="text-control text-ink-soft">{plural(source.preparedSealed, "sealed bottle")} ready to move at {name(source.custodyLocationId)}.{source.preparedSealed > MOVE_BOTTLES_MAX ? ` Up to ${MOVE_BOTTLES_MAX} move at a time.` : ""} The oldest set-up delivery goes first.{older === "older" ? " Some older bottles here aren’t set up yet, so newer ones may go before them." : older === "unknown" ? " Some bottles here aren’t set up yet and may be older." : ""}{unanswered.length ? " Some bottles here are waiting for an answer and may be older." : ""}</p> : null}
    {waiting.length ? <div className="text-control"><p>{plural(waitingBottles, "bottle")} here {waitingBottles === 1 ? "isn’t" : "aren’t"} set up yet, so {waitingBottles === 1 ? "it" : "they"} can’t be moved. Setting up doesn’t change stock. {stepsWords(setupSteps(waiting))}</p>
      <PressButton className="mt-xs" busy={setup.busy} disabled={blocked} onClick={() => void setup.send(createSetupRequests(data.actorUserId, data.scope, waiting, () => crypto.randomUUID()))}>Set up {plural(waitingBottles, "bottle")}</PressButton></div> : null}
    {locked && lockedHint ? <p role="status" className="text-control text-ink-soft">{lockedHint}</p> : null}
    {refused ? <p role="alert" className="text-control text-risk-ink">This move can’t be sent as it is, and nothing was sent. Refresh stock, then choose again.</p> : null}
    <p id={hintId} role="status" className="text-control text-ink-soft">{missing ?? "Moving doesn’t change how much stock you have. Move them only if the bottles are really going there."}</p>
    <div className="flex flex-wrap gap-sm">
      <PressButton tone="primary" busy={move.busy} disabled={blocked || missing !== null} onClick={() => void submit()}>{missing ? "Move bottles" : `Move ${plural(quantity, "bottle")} to ${name(destination)}`}</PressButton>
      <PressButton disabled={busy} onClick={close}>Cancel</PressButton>
    </div>
  </section>;
}
