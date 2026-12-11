"use client";

import { motion, type HTMLMotionProps } from "motion/react";
import { useTerroirReducedMotion } from "./use-reduced-motion";
import { cn } from "@/lib/utils";
import { motionTransition, TERROIR_PRESS } from "./motion";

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
        "terroir-press min-h-11 min-w-11 rounded-pill border px-md py-xs text-control font-medium focus-ring disabled:cursor-not-allowed disabled:border-rule disabled:bg-surface disabled:text-ink-disabled",
        tone === "primary" ? "border-transparent bg-primary text-seal-ink hover:bg-primary-hover" : tone === "danger" ? "border-transparent bg-risk-fill text-on-risk hover:bg-risk-fill-hover" : "border-edge bg-surface text-ink hover:bg-surface-raised",
        className,
      )}
    >
      {children}
    </motion.button>
  );
}
