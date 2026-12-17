"use client";

import { useEffect, useRef, useState } from "react";
import type { CardOf } from "@/lens/core/cards";
import { SAMPLE_OPENED } from "@/lens/core/fixtures";
import { bottleState, bottleTag, findBottle } from "@/lens/core/selectors";
import type { Refusal } from "@/lens/core/store";
import { DEMO_RESET_EVENT, useDemoStore } from "@/lens/core/use-demo-store";
import { CardFrame } from "@/lens/ui/card-frame";
import { Gauge } from "@/lens/ui/gauge";
import { Button, WineThumb, useReducedMotion } from "@/lens/ui/kit";
import { ProposalCard, useUndoOpen, type ProposalStatus } from "@/lens/ui/proposal-card";

type BottleCard = CardOf<"open-bottle">;
type RecordCard = CardOf<"service.record">;

const POUR_SIZES = [75, 150, 250];
const clock = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });

export function ServiceTime({ at }: { at: number }) {
  return <time className="font-figure tabular" dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>;
}

/** A sample bottle's opening time of day, with no date. */
function SampleTime({ hour, minute }: { hour: number; minute: number }) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return <time className="font-figure tabular" dateTime={`${pad(hour)}:${pad(minute)}`}>{clock.format(new Date(2000, 0, 1, hour, minute))}</time>;
}

export function pourProposal(bottleId: string, expectedVersion: number): RecordCard {
  return {
    id: `pour-${bottleId}`, kind: "service.record", action: "pour", bottleId, expectedVersion,
    lotId: null, placeId: null, ml: 150,
    source: { kind: "suggested", why: "You chose this bottle for a pour." },
  };
}

export function OpenBottleCardView({ card, onPour }: { card: BottleCard; onPour: (proposal: RecordCard) => void }) {
  const { state } = useDemoStore();
  const located = findBottle(state, card.bottleId);
  const opened = state.log.findLast((op) => op.kind === "open" && op.ref === card.bottleId && !op.undone);
  const sample = SAMPLE_OPENED[card.bottleId];
  const bottle = located?.bottle;
  const status = bottle && bottleState(bottle);

  return (
    <CardFrame card={card} className="@container">
      <div className="flex flex-col items-start gap-xs @2xs:flex-row @2xs:gap-sm">
        <WineThumb label={located?.identity.wineName} wineId={located?.identity.wineId} />
        <div className="min-w-0">
          <p className="line-clamp-1 text-body-sm text-ink-soft">{located?.identity.producerName ?? "Unknown"}</p>
          <h3 className="line-clamp-2 font-display text-body-lg">{located?.identity.wineName ?? "Unknown bottle"}</h3>
          <p className="line-clamp-1 text-body-sm text-mark">{located?.locationLabel ?? "Unknown place"}</p>
          <p className="mt-3xs whitespace-nowrap text-body-sm text-ink-soft">Opened: {opened ? <ServiceTime at={opened.at} /> : sample ? <SampleTime {...sample} /> : "Unknown"}</p>
        </div>
      </div>
      <div className="mt-sm flex flex-wrap items-center justify-between gap-sm">
        <Gauge remainingMl={bottle?.remainingMl ?? null} capacityMl={bottle?.capturedCapacityMl ?? null} mlTestId={`bottle-ml-${card.bottleId}`} wineId={located?.identity.wineId} />
        {bottle && status === "open" ? (
          <Button tone="primary" className="w-full @2xs:w-auto" aria-label={`Log a pour from ${located.identity.wineName}, ${located.locationLabel}, ${bottleTag(bottle.bottleId)}`}
            onClick={() => onPour(pourProposal(bottle.bottleId, bottle.stateVersion))}>Log a pour</Button>
        ) : null}
      </div>
    </CardFrame>
  );
}

export function OpenBottleCard({ card }: { card: BottleCard }) {
  const [request, setRequest] = useState<{ proposal: RecordCard; sequence: number }>();
  // Reset demo restores the bottle, so a proposal made before it describes the old state.
  useEffect(() => {
    const onReset = () => setRequest(undefined);
    window.addEventListener(DEMO_RESET_EVENT, onReset);
    return () => window.removeEventListener(DEMO_RESET_EVENT, onReset);
  }, []);
  return (
    <div className="grid min-w-0 gap-sm">
      <OpenBottleCardView card={card} onPour={(proposal) => setRequest((previous) => ({ proposal, sequence: (previous?.sequence ?? 0) + 1 }))} />
      {request ? <ServiceRecordCard key={request.sequence} card={request.proposal} /> : null}
    </div>
  );
}

/** A confirmed change is held by the operation id the store returned, with the figures it was confirmed at. */
type Done = { kind: "done"; operationId: string; at: number; ml: number; before: number | null };
type Outcome = Done | { kind: "not_now" } | { kind: Refusal };

export function ServiceRecordCard({ card }: { card: RecordCard }) {
  // The ask panel can replace the amount or version while retaining the same card id.
  return <ServiceProposal key={JSON.stringify([card.id, card.action, card.bottleId, card.lotId, card.placeId, card.ml, card.expectedVersion])} card={card} />;
}

function ServiceProposal({ card }: { card: RecordCard }) {
  const { state, openBottle, recordPour } = useDemoStore();
  const [draft, setDraft] = useState(card);
  const [size, setSize] = useState<number | "custom">(POUR_SIZES.includes(card.ml) ? card.ml : "custom");
  const [custom, setCustom] = useState(card.ml > 0 && !POUR_SIZES.includes(card.ml) ? String(card.ml) : "");
  const [outcome, setOutcome] = useState<Outcome>();

  const opening = draft.action === "open";
  const located = draft.bottleId ? findBottle(state, draft.bottleId) : undefined;
  const lot = opening ? state.venue.lots.find((row) => row.lotId === draft.lotId && row.custodyLocationId === draft.placeId) : undefined;
  const bottle = located?.bottle;
  const remaining = bottle?.remainingMl ?? null;
  const capacity = bottle?.capturedCapacityMl ?? null;
  const place = (opening ? lot?.locationLabel : located?.locationLabel) ?? "Unknown place";
  const identity = opening ? lot?.identity : located?.identity;
  const done = outcome?.kind === "done" ? outcome : undefined;
  const logged = done && state.log.find((row) => row.operationId === done.operationId && row.at === done.at);
  // An undone entry did not happen: it shows neither a pour nor a changed level.
  const applied = Boolean(logged && !logged.undone);
  const undoOpen = useUndoOpen(applied ? done?.operationId : undefined);
  const stale = !opening && (!bottle || bottle.stateVersion !== draft.expectedVersion);
  let status: ProposalStatus = "waiting";
  if (logged) status = logged.undone ? "undone" : opening ? "opened" : "poured";
  else if (outcome?.kind === "not_now") status = "not_now";
  else if (stale || outcome?.kind === "out_of_date") status = "out_of_date";
  else if (outcome?.kind === "refused_by_stock") status = "refused_by_stock";

  const ml = size === "custom" ? Number(custom) : size;
  const valid = Number.isSafeInteger(ml) && ml > 0 && (size !== "custom" || /^\d+$/.test(custom));
  const tooLarge = valid && remaining !== null && ml > remaining;
  const waiting = status === "waiting";
  const risk = status === "out_of_date" || status === "refused_by_stock";
  const canRevise = risk && bottle?.status === "open" && bottle.remainingMl > 0;
  // Confirmed figures come from the outcome, so they survive the stock moving on.
  const before = logged ? done.before : remaining;
  // A proposal that did not happen (Not now, refused, out of date) leaves the level as it was: After equals Before.
  const unchanged = !waiting && !logged;
  const after = logged ? (applied && done.before !== null ? done.before - done.ml : done.before)
    : unchanged ? before
    : waiting && valid && !tooLarge && remaining !== null ? remaining - ml : null;
  const sealedBefore = lot || logged ? "Sealed" : "Unknown";

  const confirm = () => {
    if (!waiting) return;
    const result = opening && draft.lotId && draft.placeId
      ? openBottle(draft.lotId, draft.placeId)
      : draft.bottleId && valid ? recordPour(draft.bottleId, ml, draft.expectedVersion) : null;
    if (!result) return;
    if (!result.ok) { setOutcome({ kind: result.refusal }); return; }
    const operation = result.state.log.find((row) => row.operationId === result.operationId);
    setOutcome({ kind: "done", operationId: result.operationId, at: operation?.at ?? Number.NaN, ml: opening ? 0 : ml, before: remaining });
  };

  const revise = (amount: number) => {
    if (!bottle) return;
    setDraft({ ...draft, expectedVersion: bottle.stateVersion, ml: amount });
    setSize(POUR_SIZES.includes(amount) ? amount : "custom");
    setCustom(POUR_SIZES.includes(amount) ? "" : String(amount));
    setOutcome(undefined);
  };

  const footer = (
    <>
      {canRevise ? (
        <div className="mt-md flex flex-wrap justify-end gap-xs">
          {status === "refused_by_stock" ? <Button onClick={() => revise(bottle.remainingMl)}>Use what is left</Button> : null}
          <Button onClick={() => revise(Math.min(150, bottle.remainingMl))}>Make a fresh proposal</Button>
        </div>
      ) : null}
      {status === "refused_by_stock" && opening ? <p className="mt-sm text-body-sm text-ink">Choose another sealed bottle to make a fresh proposal.</p> : null}
      {status === "refused_by_stock" && !opening && !canRevise ? <p className="mt-sm text-body-sm text-ink">Choose another open bottle to make a fresh proposal.</p> : null}
    </>
  );

  const undoNote = undoOpen ? " Undo shows for 10 seconds." : "";
  const why = status === "poured" ? `Level updated.${undoNote}`
    : status === "opened" ? `Bottle opened.${undoNote}`
    : status === "undone" ? "Put back."
    : status === "not_now" ? "Nothing changed."
    : status === "out_of_date" ? "The bottle changed after this was proposed. Nothing changed."
    : status === "refused_by_stock" ? "Stock refused it. Nothing changed."
    : opening ? "One sealed bottle becomes an open one when you confirm." : "The bottle's level changes only when you confirm.";
  // A model proposal's source line ends "Confirm to record it." That invites a tap, so it shows only while Confirm is there.
  const hint = " Confirm to record it.";
  const sourceWhy = draft.source.kind === "stock" ? null : draft.source.why;
  const shownCard = !waiting && draft.source.kind !== "stock" && sourceWhy?.endsWith(hint)
    ? { ...draft, source: { ...draft.source, why: sourceWhy.slice(0, -hint.length) } } : draft;
  const proposalRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  // A proposal can sit below the fold of the ask answer, a scroll box shorter than the card: bring Confirm into view, as the location card does.
  // Elsewhere (Today, Service) the page is not ours to scroll. The ask panel grows with a layout animation, so look again once it has settled,
  // unless the person has scrolled, touched or clicked in the meantime.
  useEffect(() => {
    const box = proposalRef.current;
    if (!box?.closest('[data-testid="ask-answer"]')) return;
    const target = () => box.querySelector<HTMLElement>('button[data-tone="primary"]') ?? box;
    const reveal = () => target().scrollIntoView?.({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
    reveal();
    if (reduced) return;
    const later = setTimeout(reveal, 450);
    const cancel = () => clearTimeout(later);
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    events.forEach((name) => window.addEventListener(name, cancel, { capture: true, passive: true }));
    return () => { cancel(); events.forEach((name) => window.removeEventListener(name, cancel, { capture: true })); };
  }, [reduced]);

  return (
    <div ref={proposalRef} className="min-w-0">
    <ProposalCard card={shownCard} caption="Service" status={status} title={opening ? "Open a bottle" : "Log a pour"} wineId={identity?.wineId}
      subtitle={<>
        <p>{identity?.producerName ?? "Unknown producer"}</p>
        <p className="font-display text-body-lg text-ink">{identity?.wineName ?? (opening ? "Unknown lot" : "Unknown bottle")}</p>
        <p className="text-mark">{place}</p>
      </>}
      why={why}
      confirmLabel={opening ? "Confirm open" : "Confirm pour"} confirmDisabled={!opening && !valid} confirmReason="Enter a whole number of ml to confirm."
      actionable={waiting} onConfirm={confirm} onNotNow={() => setOutcome({ kind: "not_now" })} footer={footer}>
      {!opening && waiting ? (
        <fieldset className="mt-sm min-w-0">
          <legend className="text-body-sm text-ink-soft">Pour size</legend>
          <div className="@container mt-xs"><div className="grid grid-cols-2 gap-2xs @2xs:grid-cols-4">
            {POUR_SIZES.map((amount) => (
              <Button key={amount} aria-pressed={size === amount} className="whitespace-nowrap px-2xs text-body-sm font-figure aria-pressed:border-mark aria-pressed:text-mark" onClick={() => setSize(amount)}>{amount} ml</Button>
            ))}
            <Button aria-pressed={size === "custom"} className="whitespace-nowrap px-2xs text-body-sm aria-pressed:border-mark aria-pressed:text-mark" onClick={() => setSize("custom")}>Custom</Button>
          </div></div>
          {size === "custom" ? (
            <label className="mt-xs grid gap-3xs text-body-sm text-ink-soft">
              Whole ml
              <input type="text" inputMode="numeric" autoComplete="off" value={custom} onChange={(event) => setCustom(event.target.value)}
                className="field-well min-h-11 w-full min-w-0 rounded-pill border px-sm font-figure text-control text-ink focus-ring" />
            </label>
          ) : null}
        </fieldset>
      ) : null}
      {!opening && applied && done ? <p className="mt-sm text-body-sm text-ink"><span className="font-figure tabular">{done.ml} ml</span> poured</p> : null}

      <dl className="mt-sm grid grid-cols-2 gap-sm">
        <div className="min-w-0">
          <dt className="mb-3xs text-caption text-ink-soft">Before</dt>
          <dd>{opening ? sealedBefore : <Gauge remainingMl={before} capacityMl={capacity} wineId={identity?.wineId} />}</dd>
        </div>
        <div className="min-w-0">
          <dt className="mb-3xs text-caption text-ink-soft">After</dt>
          <dd>{opening ? (logged && !applied ? "Sealed" : unchanged ? sealedBefore : lot ? <>Open, <span className="font-figure">{lot.packageVolumeMl} ml</span></> : "Unknown")
            : waiting && tooLarge ? <span className="text-body-sm text-risk-ink">Not enough wine</span>
            : <Gauge remainingMl={after} capacityMl={capacity} wineId={identity?.wineId} />}</dd>
        </div>
      </dl>
    </ProposalCard>
    </div>
  );
}
