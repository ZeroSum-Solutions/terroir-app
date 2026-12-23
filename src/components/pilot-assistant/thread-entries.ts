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

/** How a decision stands, in one word. The database keeps an undo apart from the status, which stays `executed`. */
export function decisionOf(turn: Pick<ReloadedTurn, "proposalStatus" | "proposalUndoState">): string | null {
  return turn.proposalUndoState === "undone" ? "undone" : turn.proposalStatus;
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
