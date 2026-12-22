"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** A secondary section that starts closed. Its content stays mounted, so saved entries and checks keep running. */
export function MoreSection({ title, hint, defaultOpen = false, forceOpen = false, children }: {
  title: string; hint?: string; defaultOpen?: boolean; forceOpen?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return <details open={open || forceOpen} onToggle={event => setOpen(event.currentTarget.open)} className="group rounded-card border border-rule bg-surface shadow-card px-md">
    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-sm py-sm focus-ring [&::-webkit-details-marker]:hidden">
      <span className="min-w-0"><span className="block font-serif text-subheading">{title}</span>{hint ? <span className="block text-control text-ink-soft">{hint}</span> : null}</span>
      <ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
    </summary>
    <div className="pb-md">{children}</div>
  </details>;
}
