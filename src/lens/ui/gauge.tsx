"use client";

import { motion } from "motion/react";
import { motionTransition } from "@/components/terroir-ui/motion";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { wineStyleOf } from "@/lens/core/wine-style";

/** Liquid level of one bottle in a glass tube. Unknown values read "Unknown", never 0. The fill is a photograph of the wine's colour when its style is known. */
export function Gauge({ remainingMl, capacityMl, mlTestId, wineId = null }: { remainingMl: number | null; capacityMl: number | null; mlTestId?: string; wineId?: string | null }) {
  const reduced = useTerroirReducedMotion();
  const known = remainingMl !== null && capacityMl !== null && capacityMl > 0;
  const level = known ? Math.min(100, Math.max(0, (remainingMl / capacityMl) * 100)) : 0;
  return (
    <div className="flex items-center gap-sm">
      <div role="meter" aria-label="Wine left" aria-valuemin={0} aria-valuemax={capacityMl ?? 0} aria-valuenow={remainingMl ?? 0}
        aria-valuetext={known ? `${remainingMl} of ${capacityMl} ml` : "Unknown"} className="gauge-tube">
        <motion.div className="gauge-liq" data-style={wineStyleOf(wineId) ?? "none"} initial={false} animate={{ height: `${level}%` }} transition={motionTransition(reduced)} />
      </div>
      <p className="font-figure tabular">
        {known
          ? <><span data-testid={mlTestId} className="text-heading-sm font-semibold tracking-tight">{remainingMl}</span><span className="gauge-of text-body-sm text-ink-soft"> of {capacityMl} ml</span></>
          : <span data-testid={mlTestId} className="text-body font-semibold">Unknown</span>}
      </p>
    </div>
  );
}
