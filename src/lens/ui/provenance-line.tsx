"use client";

import type { CardSource } from "@/lens/core/cards";
import { useHydrated } from "./use-hydrated";

const timeText = (at: number) => new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(at).replace(/\s/g, " ").toLowerCase();

/** One small source line per composed card. Clock text appears after hydration only. */
export function ProvenanceLine({ source, className = "" }: { source: CardSource; className?: string }) {
  const hydrated = useHydrated();
  if (source.kind === "stock") {
    return <p className={`text-ledger text-grey ${className}`}>From stock{hydrated ? <> <span className="whitespace-nowrap">at {timeText(source.at)}</span></> : ""}</p>;
  }
  return (
    <details className={`text-ledger text-grey ${className}`}>
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-md focus-ring">
        {source.kind === "suggested" ? "Suggested." : "By rule."}<span className="ms-3xs underline underline-offset-2">Why this?</span>
      </summary>
      <p className="pb-xs text-ink-soft">{source.why}</p>
    </details>
  );
}
