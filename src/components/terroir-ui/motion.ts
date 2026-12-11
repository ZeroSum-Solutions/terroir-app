import type { Transition } from "motion/react";

/** Functional motion: feedback and container continuity, never repeating decoration. */
export const TERROIR_SPRINGS = {
  container: { type: "spring", stiffness: 380, damping: 34, mass: 0.8 },
  press: { type: "spring", stiffness: 520, damping: 32, mass: 0.5 },
} as const satisfies Record<string, Transition>;
export const TERROIR_PRESS = { scaleX: 1.01, scaleY: 0.975 } as const;

export function motionTransition(reduced: boolean | null, kind: keyof typeof TERROIR_SPRINGS = "container"): Transition {
  return reduced ? { duration: 0 } : TERROIR_SPRINGS[kind];
}
