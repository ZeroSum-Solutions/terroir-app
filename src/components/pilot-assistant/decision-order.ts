import { carryCountItems } from "@/app/pilot/count/variance-review/count-items";
import { COUNT_PROPOSAL_KIND, type AnyProposalSummary, type AnyProposalView } from "@/domains/agents";
import type { ReloadedTurn } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";

let last = 0;
/** A place in the order of what this page asked and heard. A clock can't tell two things of the same moment apart. */
export const moment = (): number => ++last;

/** How a decision stands, in one word. The database keeps an undo apart from the status, which stays `executed`. */
export function decisionOf(turn: Pick<ReloadedTurn, "proposalStatus" | "proposalUndoState">): string | null {
  return turn.proposalUndoState === "undone" ? "undone" : turn.proposalStatus;
}
export const standingOf = (proposal: AnyProposalView | AnyProposalSummary) => decisionOf({ proposalStatus: proposal.status, proposalUndoState: proposal.undoState });
/** The same for what a thread shows, from its card or its note. */
const standing = ({ proposal, reloadedProposal }: AssistantThreadEntry) => (proposal ? standingOf(proposal) : reloadedProposal?.status ?? null);

/**
 * The one rule for what a thread says about its proposals, whoever brings it: an answer, a Reload, a look or a decision.
 * Nothing comes after an undo, so a known one is never replaced, and one that is found always counts. Otherwise what was
 * asked for later wins, and an answer to a decision made here counts from when it arrived. A card stays while a newer
 * read says the same without its details.
 */
export function inOrder(now: readonly AssistantThreadEntry[], next: readonly AssistantThreadEntry[]): AssistantThreadEntry[] {
  return next.map((entry) => {
    const shown = now.find((item) => item.id === entry.id);
    const was = shown && shown !== entry ? standing(shown) : null, is = standing(entry);
    if (!shown || was === null) return entry;
    const { proposal, reloadedProposal, detailsMissing, asOf } = shown;
    const kept = { ...entry, proposal, reloadedProposal, detailsMissing, asOf };
    if (is === null) return kept;
    if (is !== was && (is === "undone" || was === "undone")) return is === "undone" ? entry : kept;
    // An older read decides nothing, but the wines it names for this same count are still the wines.
    if (entry.asOf < asOf) return proposal?.kind === COUNT_PROPOSAL_KIND && entry.proposal?.kind === COUNT_PROPOSAL_KIND ? { ...kept, proposal: carryCountItems(entry.proposal, proposal) } : kept;
    return is === was && proposal && !entry.proposal ? { ...kept, asOf: entry.asOf } : entry;
  });
}
