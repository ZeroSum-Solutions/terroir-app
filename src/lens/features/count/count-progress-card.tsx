"use client";

import Link from "@/lens/navigation";
import { motion } from "motion/react";
import type { CardOf } from "@/lens/core/cards";
import { countProgress } from "@/lens/core/selectors";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { CardFrame } from "@/lens/ui/card-frame";
import { motionTransition, useReducedMotion } from "@/lens/ui/kit";

export function CountProgressCard({ card }: { card: CardOf<"count-progress"> }) {
  const { state } = useDemoStore();
  const reduced = useReducedMotion();
  const { placeId, shelfId, label, counted, total, status } = countProgress(state);
  const matches = placeId === card.placeId && shelfId === card.shelfId;

  return (
    <CardFrame card={card}>
      <h3 className="font-display text-body-lg text-mark">{matches ? label : "Unknown shelf"}</h3>
      <p className="mt-3xs text-body-sm text-ink-soft">
        {matches ? <><span className="font-figure tabular">{counted} of {total}</span> counted</> : "Unknown"}
      </p>
      {matches && total > 0 && (
        <div role="progressbar" aria-label="Shelf count progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={counted}
          className="mt-xs h-2 overflow-hidden rounded-pill bg-surface-sunken">
          <motion.div className="h-full bg-mark" initial={false} animate={{ width: `${counted / total * 100}%` }} transition={motionTransition(reduced)} />
        </div>
      )}
      {matches && (
        <Link href="/count" className="btn btn-glass mt-sm inline-flex min-h-11 items-center rounded-pill border px-md text-control focus-ring">
          {status === "saved" ? "View count" : "Resume count"}
        </Link>
      )}
    </CardFrame>
  );
}
