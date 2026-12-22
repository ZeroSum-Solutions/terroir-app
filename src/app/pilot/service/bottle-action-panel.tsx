import type { ReactNode } from "react";

/** The open action area of the chosen bottle. Kept as its own module so tests can hold its render. */
export function BottleActionPanel({ label, bottleId, children }: { label: string; bottleId: string; children: ReactNode }) {
  return <section aria-label={label} data-bottle-form={bottleId} className="mt-md rounded-card border border-rule bg-surface-raised p-md">{children}</section>;
}
