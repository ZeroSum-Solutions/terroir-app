"use client";
import { z } from "zod";

import { PressButton } from "@/components/terroir-ui/press-button";
import { anyProposalViewSchema, type AnyProposalView } from "@/domains/agents";
import { readFetch } from "@/lib/pilot/read-fetch";
import { scopeQuery, type VenueSelection } from "./today-api";

export type OpenedLoad = { kind: "loaded"; proposal: AnyProposalView } | { kind: "signed-out" } | { kind: "refused" } | { kind: "unavailable" };

export const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The one receipt or count a link names, as it is now. The lists hold only the newest of each kind, so an older
 * one is read on its own. "refused" is the server's answer: it isn't at this venue, or isn't this person's to see.
 */
export async function loadOpened(scope: VenueSelection, proposalId: string, signal?: AbortSignal): Promise<OpenedLoad> {
  try {
    const response = await readFetch(`/api/pilot/agent/proposals${scopeQuery(scope)}&proposalId=${encodeURIComponent(proposalId)}`, { signal, cache: "no-store" });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403 || response.status === 404) return { kind: "refused" };
    if (!response.ok) return { kind: "unavailable" };
    const parsed = z.object({ proposal: anyProposalViewSchema }).safeParse(await response.json());
    return parsed.success && sameId(parsed.data.proposal.id, proposalId) ? { kind: "loaded", proposal: parsed.data.proposal } : { kind: "unavailable" };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "unavailable" };
  }
}

/** What the last read of the opened one gave, when it wasn't in a list. "read" means it was added to its list. */
export type OpenedState = { id: string; state: "read" | "refused" | "unavailable" };

const NOTE = {
  opening: "Opening the one you chose…",
  refused: "The one you opened isn’t at this venue, or this account can’t see it.",
  unavailable: "The one you opened can’t load right now. Nothing has changed.",
  behind: "The one you opened couldn’t refresh, so this is how it was before.",
} as const;

/** Says where the opened one stands whenever its card isn't there, or is behind. */
export function OpenedNote({ openedId, shown, last, stale, onRetry }: {
  openedId: string; shown: boolean; last: OpenedState | undefined; stale: boolean; onRetry: () => void;
}) {
  const state = last && sameId(last.id, openedId) ? last.state : undefined;
  // A stale list already says so above everything it holds.
  if (shown && (stale || state !== "unavailable")) return null;
  const note = shown ? "behind" : state === "refused" ? "refused" : state === "unavailable" || stale ? "unavailable" : "opening";
  return (
    <div role={note === "opening" ? "status" : "alert"} className={`flex flex-wrap items-center justify-between gap-sm rounded-card p-lg ${note === "opening" ? "bg-surface text-ink" : "border border-risk-ink/35 bg-risk-wash text-risk-ink"}`}>
      <p className="text-control">{NOTE[note]}</p>
      {note === "unavailable" || note === "behind" ? <PressButton size="sm" onClick={onRetry}>Open it again</PressButton> : null}
    </div>
  );
}
