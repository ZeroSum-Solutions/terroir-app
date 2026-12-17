"use client";

import { isProposal, type CardOf } from "@/lens/core/cards";
import { composeToday } from "@/lens/core/compose";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { CardRenderer } from "@/lens/ui/card-renderer";

/** Today, service mode: brief, proposals, a rail of open bottles, count progress. */
export function TodayScreen() {
  const { state, now, undoSecondsLeft } = useDemoStore();
  const cards = composeToday(state, "service", now);
  const composedOpen = cards.filter((card): card is CardOf<"open-bottle"> => card.kind === "open-bottle");
  // Pouring the last of a bottle drops it from the open list. While Undo is live its tile stays, so the Poured proposal (and Undo's result) stays on screen.
  const lastOp = state.undo && undoSecondsLeft > 0 ? state.log.find((op) => op.operationId === state.undo?.operationId) : undefined;
  const heldId = lastOp?.kind === "pour" && !lastOp.undone ? lastOp.ref : undefined;
  const byId = new Map(composedOpen.map((card) => [card.bottleId, card]));
  const open = state.venue.bottles.flatMap(({ bottle }): CardOf<"open-bottle">[] => {
    const card = byId.get(bottle.bottleId);
    if (card) return [card];
    return bottle.bottleId === heldId ? [{ id: `open-${bottle.bottleId}`, kind: "open-bottle", source: { kind: "stock", at: now }, bottleId: bottle.bottleId }] : [];
  });
  const top = cards.filter((card) => card.kind === "brief" || isProposal(card));
  const rest = cards.filter((card) => card.kind !== "open-bottle" && card.kind !== "brief" && !isProposal(card));
  return (
    <section data-testid="today-screen" aria-labelledby="today-heading" className="grid min-w-0 gap-md">
      <h1 id="today-heading" className="font-display text-heading-sm text-ink">Today</h1>
      {top.map((card) => <CardRenderer key={card.id} card={card} />)}
      {open.length > 0 ? (
        <section aria-labelledby="open-heading" className="min-w-0">
          <h2 id="open-heading" className="text-caption font-semibold text-ink-mute">Open bottles</h2>
          {/* Two tiles side by side (one column on the narrowest phones); an odd last tile, or one holding its pour proposal, takes the whole row. */}
          <ul className="mt-xs grid gap-sm min-[360px]:grid-cols-2 min-[360px]:[&>li:last-child:nth-child(odd)]:col-span-2">
            {open.map((card) => <li key={card.id} className="min-w-0 min-[360px]:has-[article+div]:col-span-2"><CardRenderer card={card} /></li>)}
          </ul>
        </section>
      ) : null}
      {rest.map((card) => <CardRenderer key={card.id} card={card} />)}
    </section>
  );
}
