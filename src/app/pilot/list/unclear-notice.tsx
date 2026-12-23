"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import { CARD, useLeaveGuard } from "../setup/setup-api";
import type { Pending } from "./pending";

/** A change whose answer never came. Nothing else can be changed until it is known whether this one was saved. */
export function UnclearNotice({ pending: { kept, sending }, tried, onAgain }: { pending: Pending; tried: boolean; onAgain: () => void }) {
  useLeaveGuard(true);
  return (
    <section className={CARD} aria-label="A change without an answer">
      <p role="alert" className="text-control break-words">We couldn&apos;t confirm whether this was saved: {kept.words}</p>
      <p className="mt-xs text-control text-ink-soft">Send it again to find out: nothing is saved twice. You can make other changes after that.</p>
      {tried && !sending ? <p role="status" className="mt-xs text-control text-risk-ink">There is still no clear answer. Check the connection and try again in a moment.</p> : null}
      <PressButton className="mt-md" tone="primary" busy={sending} onClick={onAgain}>{sending ? "Sending…" : "Send it again"}</PressButton>
    </section>
  );
}
