"use client";

import { motion, type HTMLMotionProps } from "motion/react";
import { useTerroirReducedMotion } from "./use-reduced-motion";
import { cn } from "@/lib/utils";
import { motionTransition, TERROIR_PRESS } from "./motion";

type ButtonTone = "primary" | "secondary" | "danger";
type ButtonSize = "sm" | "md" | "lg";

type Props = HTMLMotionProps<"button"> & {
  tone?: ButtonTone;
  size?: ButtonSize;
  busy?: boolean;
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "min-h-11 px-3.5 py-1.5 text-body-sm font-semibold tracking-tight",
  md: "min-h-11 px-5 py-2 text-body-sm font-semibold tracking-tight",
  lg: "min-h-12 px-6 py-2.5 text-control font-semibold tracking-tight",
};

const TONE_CLASSES: Record<ButtonTone, string> = {
  primary:
    "[background:var(--t-merlot-gradient)] hover:[background:var(--t-merlot-gradient-hover)] text-white border border-white/15 [box-shadow:var(--t-shadow-merlot)] hover:-translate-y-px",
  secondary:
    "[background:var(--t-btn-glass-bg)] backdrop-blur-md border border-rule-strong text-ink [box-shadow:var(--t-btn-glass-shadow)] hover:-translate-y-px hover:border-mark/50 hover:bg-surface",
  danger:
    "border border-white/15 bg-risk-fill text-on-risk shadow-sm inset-shadow-2xs inset-shadow-white/20 hover:-translate-y-px hover:bg-risk-fill-hover hover:shadow-md",
};

/** A link that sits beside secondary buttons and looks like one. */
export const SECONDARY_LINK = `terroir-press inline-flex items-center justify-center gap-xs rounded-pill transition-colors focus-ring ${SIZE_CLASSES.md} ${TONE_CLASSES.secondary}`;

export function PressButton({
  tone = "secondary",
  size = "md",
  busy = false,
  disabled,
  className,
  children,
  ...props
}: Props) {
  const reduced = useTerroirReducedMotion();
  const inactive = disabled || busy;
  return (
    <motion.button
      type="button"
      {...props}
      disabled={inactive}
      data-tone={tone}
      data-size={size}
      aria-busy={busy || undefined}
      data-motion={reduced ? "none" : "spring"}
      whileTap={inactive || reduced ? undefined : TERROIR_PRESS}
      transition={motionTransition(reduced, "press")}
      className={cn(
        "terroir-press inline-flex min-w-11 items-center justify-center gap-xs rounded-pill transition-[background,background-color,border-color,box-shadow,color,transform] duration-200 ease-out focus-ring disabled:translate-y-0 disabled:cursor-not-allowed disabled:border-rule disabled:[background:var(--t-surface-sunken)] disabled:text-ink-disabled disabled:shadow-none disabled:inset-shadow-none disabled:backdrop-blur-none",
        SIZE_CLASSES[size],
        TONE_CLASSES[tone],
        className,
      )}
    >
      {children}
    </motion.button>
  );
}
