"use client";

import { motion, type HTMLMotionProps } from "motion/react";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";
import { motionTransition, TERROIR_PRESS } from "@/components/terroir-ui/motion";

type Props = HTMLMotionProps<"button"> & { tone?: "primary" | "secondary" | "danger"; busy?: boolean };

export function PressButton({ tone = "secondary", busy = false, disabled, className, children, ...props }: Props) {
  const reduced = useTerroirReducedMotion();
  const inactive = disabled || busy;
  return (
    <motion.button
      type="button"
      {...props}
      disabled={inactive}
      data-tone={tone}
      aria-busy={busy || undefined}
      data-motion={reduced ? "none" : "spring"}
      whileTap={inactive || reduced ? undefined : TERROIR_PRESS}
      transition={motionTransition(reduced, "press")}
      className={cn(
        "terroir-press btn min-h-11 min-w-11 rounded-pill border text-control focus-ring",
        // A destructive action is still the ink pill: ultraviolet never fills a large area.
        tone === "primary" || tone === "danger" ? "btn-ink" : "btn-glass",
        className,
      )}
    >
      {children}
    </motion.button>
  );
}
