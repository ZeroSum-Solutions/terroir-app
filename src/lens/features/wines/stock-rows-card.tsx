"use client";

import Link from "@/lens/navigation";
import { motion } from "motion/react";
import { useState } from "react";
import type { CardOf } from "@/lens/core/cards";
import { wineById } from "@/lens/core/selectors";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { vintageText } from "@/domains/custody/venue-wines";
import { CardFrame } from "@/lens/ui/card-frame";
import { Button, motionTransition, useReducedMotion, WineThumb } from "@/lens/ui/kit";

function WineRow({ wineId }: { wineId: string }) {
  const { state } = useDemoStore();
  const wine = wineById(wineId);
  const bottles = state.collector.bottles.filter((bottle) => bottle.wineId === wineId);
  const places = [...new Set(bottles.map((bottle) => bottle.place))];
  return (
    <li className="min-w-0 border-b border-rule last:border-b-0">
      <Link href={`/collector/cellar?wine=${encodeURIComponent(wine?.wineName ?? "")}`} className="flex min-h-11 items-center gap-xs rounded-md py-xs focus-ring-inset">
        <WineThumb label={wine?.wineName} wineId={wineId} />
        <div className="grid min-w-0 flex-1 gap-2xs wrap-anywhere">
          <p className="font-display text-body-lg">{wine?.wineName ?? "Unknown wine"}</p>
          <p className="text-body-sm text-ink-soft">
            <span className={wine?.vintageYear == null ? undefined : "font-figure"}>{wine ? vintageText(wine) : "Vintage unknown"}</span>
            {" · "}<span className="text-mark">{places.length ? places.join(", ") : "Unknown place"}</span>
          </p>
        </div>
        <p className="shrink-0 text-end text-ledger text-ink-soft">
          <span className="font-figure text-ink">{wine ? bottles.length : "Unknown"}</span> {bottles.length === 1 ? "bottle" : "bottles"}
        </p>
      </Link>
    </li>
  );
}

/** stock-rows: the cellar's first wines, then "See all" opens every wine in the cellar in place. */
export function StockRowsCard({ card }: { card: CardOf<"stock-rows"> }) {
  const { state } = useDemoStore();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const all = [...new Set(state.collector.bottles.map((bottle) => bottle.wineId))];
  const rest = all.filter((wineId) => !card.wineIds.includes(wineId));
  const listId = `${card.id}-more`;
  return (
    <CardFrame card={card} caption="Wines">
      <ul className="grid">
        {card.wineIds.map((wineId) => <WineRow key={wineId} wineId={wineId} />)}
      </ul>
      {open && rest.length > 0 ? (
        <motion.ul id={listId} className="grid border-t border-rule" initial={reduced ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition(reduced)}>
          {rest.map((wineId) => <WineRow key={wineId} wineId={wineId} />)}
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
