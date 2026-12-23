import type { AnyProposalView } from "@/domains/agents";
import { TURN_STOPPED_TEXT } from "@/domains/agents/conversation/conversation-state";
import type { ReloadedTurn, TurnSuccessData } from "./assistant-api";
import { classifyReadStateBadge, type AssistantThreadEntry } from "./assistant-thread-item";

/** The thread entry for a turn that was just answered. `card` is the full proposal of an answer given before, when it was loaded. */
export function entryFromTurnResponse(personText: string, data: TurnSuccessData, card: AnyProposalView | null = null): AssistantThreadEntry {
  const id = `${data.conversation.id}:${data.conversation.turn}`;
  if (data.replay) {
    return {
      id,
      turn: data.conversation.turn,
      personText: data.turn.personText || personText,
      replyText: data.message,
      proposal: card ?? undefined,
      reloadedProposal: data.turn.proposalId ? { id: data.turn.proposalId, status: null } : undefined,
    };
  }
  const { result } = data;
  return {
    id,
    turn: data.conversation.turn,
    personText,
    replyText: data.message,
    readStateBadge: classifyReadStateBadge(result),
    evidence: result.kind === "answer" ? result.evidence : undefined,
    proposal: result.kind === "proposal" ? result.proposal : undefined,
  };
}

/** Puts an entry in the thread, in place of what was shown for its turn. */
export function withEntry(entries: AssistantThreadEntry[], next: AssistantThreadEntry): AssistantThreadEntry[] {
  return entries.some((item) => item.id === next.id) ? entries.map((item) => (item.id === next.id ? next : item)) : [...entries, next];
}

/**
 * A thread read from the server, with what was learned here while that took. `before` is the thread when the read began:
 * a card or note that isn't the same object any more was decided or looked up since, so it is newer than what was read.
 * A card also stays while the server says the same as it does, since a decision may be on its way from it.
 */
export function withNewer(read: AssistantThreadEntry[], before: readonly AssistantThreadEntry[], now: readonly AssistantThreadEntry[]): AssistantThreadEntry[] {
  return read.map((entry) => {
    const old = before.find((item) => item.id === entry.id), current = now.find((item) => item.id === entry.id);
    if (!current || (!current.proposal && !current.reloadedProposal)) return entry;
    // Nothing comes after an undo, so one that was read is never older than a decision shown here.
    if (entry.reloadedProposal?.status === "undone" && standing(current) !== "undone") return entry;
    const kept = { ...entry, proposal: current.proposal, reloadedProposal: current.reloadedProposal, detailsMissing: current.detailsMissing };
    if (current.proposal !== old?.proposal || current.reloadedProposal !== old?.reloadedProposal) return kept;
    const { proposal } = current;
    const same = proposal && !entry.proposal && entry.reloadedProposal?.id === proposal.id && entry.reloadedProposal.status === standing(current);
    return same ? kept : entry;
  });
}

/** How a decision stands, in one word. The database keeps an undo apart from the status, which stays `executed`. */
export function decisionOf(turn: Pick<ReloadedTurn, "proposalStatus" | "proposalUndoState">): string | null {
  return turn.proposalUndoState === "undone" ? "undone" : turn.proposalStatus;
}

/** The same for what a thread shows, from its card or its note. */
function standing({ proposal, reloadedProposal }: AssistantThreadEntry): string | null {
  return proposal ? decisionOf({ proposalStatus: proposal.status, proposalUndoState: proposal.undoState }) : reloadedProposal?.status ?? null;
}

function storedReply(turn: ReloadedTurn): string {
  if (turn.replyText) return turn.replyText;
  return turn.status === "pending" ? "Still working on this." : "This wasn’t answered.";
}

/** The thread for a chat read from the server. `shown` are the full proposals that were loaded with it. */
export function entriesFromReload(conversationId: string, turns: readonly ReloadedTurn[], shown: readonly AnyProposalView[] = []): AssistantThreadEntry[] {
  return turns.map((turn) => {
    const failed = turn.resultKind === "failed" || turn.resultKind === "refused";
    return {
      id: `${conversationId}:${turn.turn}`,
      turn: turn.turn,
      personText: turn.personText,
      replyText: storedReply(turn),
      readStateBadge: failed && turn.replyText !== TURN_STOPPED_TEXT ? "unavailable" : undefined,
      proposal: shown.find((proposal) => proposal.id === turn.proposalId),
      pending: turn.status === "pending" || undefined,
      overdue: turn.overdue,
      reloadedProposal: turn.proposalId ? { id: turn.proposalId, status: decisionOf(turn) } : undefined,
    };
  });
}
