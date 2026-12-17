import type { ReactNode } from "react";
import type { Card } from "@/lens/core/cards";
import { ProvenanceLine } from "./provenance-line";

/** A glass slab: gradient edge, radius 24, optional caption, body, then the provenance line. Carries card-<kind> unless a frame inside another card needs its own test id. */
export function CardFrame({ card, caption, children, className = "", testId }: { card: Pick<Card, "id" | "kind" | "source">; caption?: string; children: ReactNode; className?: string; testId?: string }) {
  return (
    <article id={card.id} data-testid={testId ?? `card-${card.kind}`} className={`card-surface min-w-0 scroll-mt-20 rounded-card px-md pt-sm pb-xs text-ink ${className}`}>
      {caption ? <p className="text-caption font-semibold text-ink-mute">{caption}</p> : null}
      <div className={caption ? "mt-3xs" : ""}>{children}</div>
      <ProvenanceLine source={card.source} className="mt-sm border-t border-hairline pt-xs" />
    </article>
  );
}
