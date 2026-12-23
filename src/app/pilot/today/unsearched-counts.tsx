"use client";
import { useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountProposalView } from "@/domains/agents";
import { everyWineKnown, loadCountProposal } from "../count/variance-review";
import type { VenueSelection } from "./today-api";
import type { CountProposalItem } from "./today-inbox";

/** This many counts are read at once, so a long list never floods the server. */
const AT_ONCE = 4;

/** Says which counts a search could not look inside, and reads them when asked. Silence here would read as "no such count". */
export function UnsearchedCounts({ counts, scope, onRead }: {
  counts: readonly CountProposalItem[]; scope: VenueSelection;
  /** `asked` is the count as listed when the search began. */
  onRead: (read: CountProposalView, asked: CountProposalItem) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const one = counts.length === 1;

  async function searchThem() {
    let missed = false;
    setBusy(true); setFailed(false);
    for (let start = 0; start < counts.length; start += AT_ONCE) {
      const asked = counts.slice(start, start + AT_ONCE);
      const reads = await Promise.all(asked.map((count) => loadCountProposal(scope, count.id)));
      for (const [index, read] of reads.entries()) {
        if (read.kind === "loaded") onRead(read.proposal, asked[index]);
        if (read.kind !== "loaded" || !everyWineKnown(read.proposal.items)) missed = true;
      }
    }
    setBusy(false); setFailed(missed);
  }

  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface p-lg shadow-card">
      <p className="text-control text-ink-soft">
        {counts.length} {one ? "count wasn’t" : "counts weren’t"} searched for wines, because {one ? "its" : "their"} wines haven’t been looked up.
        {failed ? " Some couldn’t load. Try again." : ""}
      </p>
      <PressButton size="sm" busy={busy} onClick={searchThem}>{one ? "Search it too" : "Search them too"}</PressButton>
    </div>
  );
}
