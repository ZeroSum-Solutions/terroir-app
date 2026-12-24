"use client";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import type { VenueCapabilities } from "./today-access-api";
import { scopeQuery, type VenueSelection } from "./today-api";

const LINK = "inline-flex min-h-11 items-center rounded-pill border border-rule bg-surface-raised px-md text-body-sm font-medium text-ink transition-colors hover:border-mark/50 focus-ring";

/** The server returns at most this many receipts and this many counts, newest first (0172). */
export const LIST_LIMIT = 100;

/**
 * `partial`: a list came back full, so older items may exist. The line then speaks
 * only for what is listed and never gives an all-clear.
 */
export function summaryText(waitingReceiving: number, waitingCounts: number, countsLoaded: boolean, partial = false): string {
  const need = (n: number, one: string, many: string) => `${partial ? "At least " : ""}${n} ${n === 1 ? `${one} needs` : `${many} need`} a decision.`;
  if (!countsLoaded) {
    const none = partial ? "None of the newest receipts needs a decision." : "No receipts need a decision.";
    return `${waitingReceiving === 0 ? none : need(waitingReceiving, "receipt", "receipts")} Counts can't be checked right now.`;
  }
  const total = waitingReceiving + waitingCounts;
  if (total > 0) return need(total, "item", "items");
  return partial ? "None of the newest items needs a decision." : "Nothing needs a decision.";
}

/** The one line a manager reads first, large enough to need nothing around it. */
export function TodaySummary({ scope, text, partial = false, waiting, stale = false, countsLoaded, onRetry }: {
  scope: VenueSelection; text: string; partial?: boolean; waiting: boolean; stale?: boolean; countsLoaded: boolean; onRetry: () => void;
}) {
  // Red is for a decision that waits, green for a complete all-clear. A list that is old or incomplete gets neither: the words say so.
  const dot = stale ? null : waiting ? "bg-lit" : countsLoaded && !partial ? "bg-ready" : null;
  return (
    <div className="flex min-w-0 flex-col items-start gap-md">
      <p role="status" className="max-w-[22ch] text-balance font-serif text-[1.75rem] font-bold leading-[1.1] tracking-tight text-ink sm:text-4xl">
        {dot ? <span aria-hidden="true" data-dot className={`me-sm inline-block size-3 rounded-full align-middle ${dot}`} /> : null}{text}
      </p>
      {partial ? <p className="text-body-sm text-ink-soft">Only the newest {LIST_LIMIT} of each kind are listed, so older items may still be waiting. If Ask Terroir prepared one for you, you can open it from that chat.</p> : null}
      {countsLoaded ? null : (
        <div role="alert" className="flex w-full flex-wrap items-center justify-between gap-sm rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-risk-ink">
          <p className="text-body-sm font-medium">Count reviews can&apos;t load right now. Receipts below are up to date.</p>
          <PressButton size="sm" onClick={onRetry}>Retry</PressButton>
        </div>
      )}
      <GuardedLink href={`/pilot/purchasing${scopeQuery(scope)}`}>See what is running low</GuardedLink>
    </div>
  );
}

/** A link that lets a screen with unsaved work ask before it is left. */
export function GuardedLink({ href, children }: { href: string; children: string }) {
  return (
    <Link className={LINK} href={href} onClick={(event) => { if (!requestWorkspaceNavigation(href)) event.preventDefault(); }}>
      {children}
    </Link>
  );
}

/**
 * Shown when nothing has been sent here for a decision. Receipts saved on the Receive screen
 * go straight into stock and never appear here, so this never claims nothing was received.
 */
export function TodayEmpty({ scope, capabilities }: { scope: VenueSelection; capabilities: VenueCapabilities | null }) {
  const query = scopeQuery(scope);
  return (
    <section aria-labelledby="today-empty-heading" className="flex min-w-0 flex-col gap-sm border-t border-rule-strong pt-lg">
      <h2 id="today-empty-heading" className="font-serif text-subheading font-bold text-ink">Decisions show up here</h2>
      <p className="text-body-sm text-ink-soft">
        When Ask Terroir or a teammate prepares a receipt or a count, it waits here for someone who can confirm it.
        Deliveries saved on Receive go straight into stock.
      </p>
      <div className="flex flex-wrap gap-sm pt-2xs">
        {capabilities?.receive ? <GuardedLink href={`/pilot/receiving${query}`}>Receive a delivery</GuardedLink> : null}
        {capabilities?.count ? <GuardedLink href={`/pilot/count${query}`}>Count stock</GuardedLink> : null}
        <GuardedLink href={`/pilot/discovery${query}`}>Look up wine in stock</GuardedLink>
      </div>
    </section>
  );
}
