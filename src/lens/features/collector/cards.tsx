"use client";

import { motion } from "motion/react";
import { useEffect, useState } from "react";
import type { CardOf } from "@/lens/core/cards";
import { cellarLocation, cellarPosition, DEMO_YEAR } from "@/lens/core/fixtures";
import { drinkSoon, wineById } from "@/lens/core/selectors";
import type { Refusal } from "@/lens/core/store";
import type { CollectorBottle, Operation } from "@/lens/core/types";
import { DEMO_RESET_EVENT, useDemoStore } from "@/lens/core/use-demo-store";
import { vintageText } from "@/domains/custody/venue-wines";
import { CardFrame } from "@/lens/ui/card-frame";
import { Button, motionTransition, useReducedMotion } from "@/lens/ui/kit";
import { BottleStand } from "@/lens/ui/photo";
import { ProposalCard, useUndoOpen, type ProposalStatus } from "@/lens/ui/proposal-card";
import { MEALS, PICK_RULE_WHY, pickForMeal, reasonFor, windowParts, windowStatus, type Meal, type WindowStatus } from "./pick-rule";

/** Producer and wine as a title, the vintage as a figure. */
export function WineName({ wineId, className = "" }: { wineId: string | undefined; className?: string }) {
  const wine = wineId ? wineById(wineId) : undefined;
  if (!wine) return <span className={`font-display ${className}`}>Unknown bottle</span>;
  return <span className={`font-display ${className}`}>{wine.producerName} {wine.wineName} <span className="font-figure tabular">{vintageText(wine)}</span></span>;
}

/** "2022 to 2027 · Producer note, 2025" with the years set as figures, or "Window unknown". */
export function WindowLine({ window }: { window: CollectorBottle["window"] | null | undefined }) {
  const parts = windowParts(window);
  if (!parts) return <>Window unknown</>;
  return <><span className="font-figure tabular">{parts.from}</span> to <span className="font-figure tabular">{parts.to}</span> · {parts.source}, <span className="font-figure tabular">{parts.year}</span></>;
}

const STATUS: Record<Exclude<WindowStatus, "unknown">, { label: string; tone: string; dot: string }> = {
  ready: { label: "Ready", tone: "bg-ready-wash text-ready-ink", dot: "bg-ready" },
  past: { label: "Past its window", tone: "bg-risk-wash text-risk-ink", dot: "bg-risk-fill" },
  not_yet: { label: "Not ready yet", tone: "bg-wash text-ink-soft", dot: "bg-grey" },
};
export function WindowBadge({ status }: { status: WindowStatus }) {
  if (status === "unknown") return null;
  const { label, tone, dot } = STATUS[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-2xs whitespace-nowrap rounded-pill px-xs py-3xs text-caption font-semibold ${tone}`}>
      <span aria-hidden="true" className={`size-2 rounded-full ${dot}`} />{label}
    </span>
  );
}

function BottleRow({ bottle }: { bottle: CollectorBottle | undefined }) {
  const status = windowStatus(bottle?.window, DEMO_YEAR);
  return (
    <li data-status={status} className="border-b border-rule py-xs last:border-b-0">
      <div className="flex items-start justify-between gap-sm">
        <WineName wineId={bottle?.wineId} className="min-w-0 text-body-lg text-ink" />
        <WindowBadge status={status} />
      </div>
      <p className="mt-3xs text-body-sm text-mark">{bottle ? cellarLocation(bottle) : "Unknown place"}</p>
      <p className="text-body-sm text-ink-soft"><WindowLine window={bottle?.window} /></p>
    </li>
  );
}

/** drink-soon: the card's bottles, then "See all" opens every drink-soon bottle in place. */
export function DrinkSoonCard({ card }: { card: CardOf<"drink-soon"> }) {
  const { state } = useDemoStore();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const find = (id: string) => state.collector.bottles.find((bottle) => bottle.bottleId === id);
  const all = drinkSoon(state, DEMO_YEAR);
  const rest = all.filter((bottle) => !card.bottleIds.includes(bottle.bottleId));
  const listId = `${card.id}-more`;
  return (
    <CardFrame card={card} caption="Drink soon">
      <ul className="grid">
        {card.bottleIds.map((id) => <BottleRow key={id} bottle={find(id)} />)}
      </ul>
      {open && rest.length > 0 ? (
        <motion.ul id={listId} className="grid border-t border-rule" initial={reduced ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition(reduced)}>
          {rest.map((bottle) => <BottleRow key={bottle.bottleId} bottle={bottle} />)}
        </motion.ul>
      ) : null}
      {rest.length > 0 ? (
        <div className="mt-xs flex justify-end">
          <Button aria-expanded={open} aria-controls={listId} onClick={() => setOpen((value) => !value)}>
            {open ? "Show fewer" : <>See all <span className="font-figure tabular">{all.length}</span></>}
          </Button>
        </div>
      ) : null}
    </CardFrame>
  );
}

/** The bottle this card served. A selection, not stock: the store still owns the bottles. */
type Held = { bottleId: string; wineId: string; alternativeId: string | null };
/** Mark as served opens a proposal for one bottle id. Its outcome comes from the operation id the store returned. */
export type Serve = { bottleId: string; wineId: string; place: string; alternativeId: string | null;
  outcome?: { kind: "done"; operationId: string; at: number } | { kind: "not_now" } | { kind: Refusal } };

function Reveal({ children, label }: { children: React.ReactNode; label: string }) {
  const reduced = useReducedMotion();
  return (
    <motion.div role="group" aria-label={label} className="mt-sm rounded-lg border border-edge bg-surface-sunken p-sm"
      initial={reduced ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition(reduced)}>
      {children}
    </motion.div>
  );
}

export function serveStatus(serve: Serve, shownId: string | undefined, log: Operation[], inCellar: boolean): ProposalStatus {
  const { outcome } = serve;
  if (outcome?.kind === "done") {
    const op = log.find((row) => row.operationId === outcome.operationId && row.at === outcome.at);
    return !op ? "out_of_date" : op.undone ? "undone" : "served";
  }
  if (outcome) return outcome.kind;
  // The confirmation belongs to the bottle it was opened for. A different bottle on show, or a gone one, voids it.
  return shownId === serve.bottleId && inCellar ? "waiting" : "out_of_date";
}

/** pick: tonight's bottle by a plain rule, with a meal chooser, where it is, and Mark as served. */
export function PickCard({ card }: { card: CardOf<"pick"> }) {
  const { state, markServed } = useDemoStore();
  const [meal, setMeal] = useState<Meal | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [serve, setServe] = useState<Serve | null>(null);
  const [showWhere, setShowWhere] = useState(false);
  // "Pick again" on the composed pick runs the rule fresh instead of reading the card.
  const [fresh, setFresh] = useState(false);
  const bottles = state.collector.bottles;
  const find = (id: string | null) => id ? bottles.find((bottle) => bottle.bottleId === id) : undefined;

  // Before a chip is pressed the card shows its own composed pick; a chip re-runs the rule.
  const fromCard = !meal && !fresh;
  const live = !fromCard ? pickForMeal(state, meal, DEMO_YEAR) : { bottle: find(card.bottleId), alternative: find(card.alternativeBottleId) ?? null, reason: card.reason };
  // After a serve the card stays on that wine: the same bottle (after Undo), another bottle of it, or the last one gone.
  const sibling = held ? bottles.filter((bottle) => bottle.wineId === held.wineId).sort((a, b) => a.window.to - b.window.to)[0] : undefined;
  const bottle = held ? find(held.bottleId) ?? sibling : live?.bottle;
  const position = bottle && cellarPosition(bottle);
  const alternative = held ? find(held.alternativeId) ?? null : live?.alternative ?? null;
  const reason = held ? (bottle ? reasonFor(bottle, meal, DEMO_YEAR) : "") : live?.reason ?? "";
  // The card's own bottle was gone before this card was drawn.
  const refused = held === null && fromCard && !bottle;
  const servedOne = held !== null && bottle !== undefined && bottle.bottleId !== held.bottleId;
  const left = bottle ? bottles.filter((row) => row.wineId === bottle.wineId).length : 0;
  const status = serve ? serveStatus(serve, bottle?.bottleId, state.log, Boolean(find(serve.bottleId))) : null;

  const reset = () => { setServe(null); setShowWhere(false); };
  // Reset demo restores the cellar, so a chosen meal, a held bottle and a half-made serve describe the old state.
  useEffect(() => {
    const onReset = () => { setMeal(null); setHeld(null); setServe(null); setShowWhere(false); setFresh(false); };
    window.addEventListener(DEMO_RESET_EVENT, onReset);
    return () => window.removeEventListener(DEMO_RESET_EVENT, onReset);
  }, []);
  const choose = (next: Meal) => { setMeal(next); setHeld(null); reset(); };
  const propose = () => {
    if (bottle) setServe({ bottleId: bottle.bottleId, wineId: bottle.wineId, place: cellarLocation(bottle), alternativeId: alternative?.bottleId ?? null });
  };
  const confirm = () => {
    if (!serve || status !== "waiting") return;
    const result = markServed(serve.bottleId);
    if (!result.ok) { setServe({ ...serve, outcome: { kind: result.refusal } }); return; }
    const operation = result.state.log.find((row) => row.operationId === result.operationId);
    setHeld({ bottleId: serve.bottleId, wineId: serve.wineId, alternativeId: serve.alternativeId });
    setServe({ ...serve, outcome: { kind: "done", operationId: result.operationId, at: operation?.at ?? Number.NaN } });
  };
  const pickAgain = () => { setHeld(null); setFresh(true); reset(); };

  return (
    <CardFrame card={card.id.startsWith("agent-") ? card : { ...card, source: { kind: "suggested", why: PICK_RULE_WHY } }} caption="Tonight's pick">
      <div role="group" aria-labelledby={`${card.id}-meal`}>
        <p id={`${card.id}-meal`} className="text-body-sm text-ink-soft">What is for dinner?</p>
        <div className="mt-2xs flex flex-wrap gap-xs">
          {MEALS.map((option) => (
            <Button key={option} aria-pressed={meal === option} onClick={() => choose(option)}
              className={meal === option ? "border-mark bg-wash text-mark" : ""}>{option}</Button>
          ))}
        </div>
      </div>

      {refused ? (
        <div data-testid="pick-refused" role="status" className="mt-md rounded-lg bg-risk-wash p-sm">
          <p className="flex items-center gap-xs text-body-sm font-semibold text-ink">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-risk-fill" />Out of date: the last bottle was served
          </p>
          <div className="mt-sm flex justify-end"><Button tone="primary" onClick={pickAgain}>Pick again</Button></div>
        </div>
      ) : bottle ? (
        <div className="mt-md">
          {servedOne ? (
            <p role="status" className="mb-xs text-body-sm font-semibold text-ready-ink">
              Served. <span className="font-figure tabular">{left}</span> more of this wine in the cellar.
            </p>
          ) : null}
          <div className="flex gap-sm">
            <div className="min-w-0 flex-1">
              <h3 data-testid="pick-name" className="text-subheading text-ink"><WineName wineId={bottle.wineId} /></h3>
              <p className="mt-3xs text-body-sm text-mark">{bottle.place}</p>
              <p data-testid="pick-reason" className="mt-xs text-body text-ink">{reason}</p>
              <p className="mt-3xs text-body-sm text-ink-soft"><WindowLine window={bottle.window} /></p>
            </div>
            <BottleStand wineId={bottle.wineId} className="h-40" />
          </div>
          <p className="mt-xs text-body-sm text-ink-soft">
            {alternative ? <>Or: <WineName wineId={alternative.wineId} className="text-ink" /> · <span className="text-mark">{alternative.place}</span></> : "No other match in the cellar."}
          </p>

          {showWhere ? (
            <Reveal label="Where it is">
              <dl className="grid grid-cols-3 gap-xs text-body-sm">
                <div className="min-w-0"><dt className="text-caption text-ink-mute">Place</dt><dd className="text-mark">{bottle.place}</dd></div>
                <div className="min-w-0"><dt className="text-caption text-ink-mute">Shelf</dt><dd className="text-ink-soft">{position?.shelf ?? "Unknown"}</dd></div>
                <div className="min-w-0"><dt className="text-caption text-ink-mute">Slot</dt><dd className="text-ink-soft">{position?.slot ?? "Unknown"}</dd></div>
              </dl>
            </Reveal>
          ) : null}

          <div className="mt-md flex flex-wrap justify-end gap-xs">
            <Button aria-expanded={showWhere} onClick={() => setShowWhere((value) => !value)}>{showWhere ? "Hide where it is" : "Show where it is"}</Button>
            {status === "waiting" ? null : <Button tone="primary" onClick={propose}>Mark as served</Button>}
          </div>
        </div>
      ) : held ? (
        <div data-testid="pick-last" role="status" className="mt-md">
          <p className="text-body text-ink">That was the last bottle of <WineName wineId={held.wineId} />.</p>
          <div className="mt-sm flex justify-end"><Button tone="primary" onClick={pickAgain}>Pick again</Button></div>
        </div>
      ) : (
        <p className="mt-md text-body text-ink-soft">Nothing in your cellar is in its window tonight.</p>
      )}

      {serve && status ? (
        <div className="mt-sm">
          <ServeProposal id={card.id} serve={serve} status={status} confirm={confirm}
            onNotNow={() => setServe({ ...serve, outcome: { kind: "not_now" } })} />
        </div>
      ) : null}
    </CardFrame>
  );
}

export function ServeProposal({ id, serve, status, confirm, onNotNow }: {
  id: string; serve: Serve; status: ProposalStatus; confirm: () => void; onNotNow: () => void;
}) {
  const { state } = useDemoStore();
  const bottles = state.collector.bottles;
  const count = bottles.filter((row) => row.wineId === serve.wineId).length;
  const servedNow = status === "served";
  // Only a bottle that was served (and not put back) leaves the cellar. Undone, Not now, refused and out of date leave the count as it is.
  const waitingNow = status === "waiting";
  const rowBefore = servedNow ? count + 1 : count;
  const rowAfter = servedNow ? count : waitingNow ? (count > 0 ? count - 1 : null) : count;
  const served = serve?.outcome?.kind === "done" ? serve.outcome : undefined;
  const undoOpen = useUndoOpen(servedNow ? served?.operationId : undefined);
  const serveWhy = status === "served" ? `It left your cellar.${undoOpen ? " Undo shows for 10 seconds." : ""}`
    : status === "undone" ? "Put back. It is in your cellar again."
    : status === "not_now" ? "Nothing changed."
    : status === "out_of_date" ? "The bottle changed after this was proposed. Nothing changed."
    : status === "refused_by_stock" ? "Stock refused it. Nothing changed."
    : "It leaves your cellar when you confirm. You can undo for 10 seconds.";

  return (
    <ProposalCard card={{ id: `${id}-serve`, kind: "pick", source: { kind: "suggested", why: "You chose to serve this bottle." } }}
      testId="pick-serve" caption="Serve" status={status} title="Serve this bottle" wineId={serve.wineId}
      subtitle={<><WineName wineId={serve.wineId} className="text-ink" /> · <span className="text-mark">{serve.place}</span></>}
      rows={[{ label: "Bottles of this wine in your cellar", before: rowBefore, after: rowAfter, unit: "" }]}
      why={serveWhy}
      confirmLabel="Confirm served" actionable={status === "waiting"} onConfirm={confirm}
      onNotNow={onNotNow} />
  );
}
