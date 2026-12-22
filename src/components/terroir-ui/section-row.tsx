"use client";

import { useId, type Ref } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export const SECTION_ROW_SURFACE = "rounded-card border border-rule bg-surface shadow-card";

/**
 * The closed face of a page section: what it is, one line on when to use it, and the way in. The button is named by its
 * label alone and stretches over the whole row, so the hint is a description that can be pressed too.
 */
export function SectionRow({ label, hint, expanded = false, controls, onClick, ref, className }: {
  label: string; hint: string; expanded?: boolean; controls?: string; onClick: () => void; ref?: Ref<HTMLButtonElement>; className?: string;
}) {
  const hintId = useId();
  return <div className={cn("relative px-md py-sm", className)}>
    <button ref={ref} type="button" aria-expanded={expanded} aria-controls={controls} aria-describedby={hintId} onClick={onClick}
      className="-my-[9px] flex min-h-11 w-full items-center rounded-card pr-lg text-left font-serif text-subheading text-ink outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus">
      {label}<ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" className={cn("absolute top-1/2 right-md -translate-y-1/2 transition-transform motion-reduce:transition-none", expanded && "rotate-180")} />
    </button>
    <p id={hintId} className="pr-lg text-control text-ink-soft">{hint}</p>
  </div>;
}
