import type { AnyProposalView } from "@/domains/agents";
import { reloadConversation, type AssistantScope, type ReloadedTurn } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { READ_DEADLINE_MS, TOOK_TOO_LONG, withinDeadline } from "./deadline";
import { proposalCard } from "./read-chat";
import { decisionOf, standingOf } from "./decision-order";

type Shown = NonNullable<AssistantThreadEntry["proposal"]>;
/** What was read about the proposal of an entry: its card, or only how it stands. */
type Decision = Pick<AssistantThreadEntry, "id" | "proposal" | "reloadedProposal" | "detailsMissing">;

const preparedSomething = (entry: AssistantThreadEntry) => entry.proposal !== undefined || entry.reloadedProposal !== undefined;

/** The stored turns behind `entries`, read back as far as the oldest of them that prepared something. */
async function storedTurns(scope: AssistantScope, conversationId: string, oldest: number, signal: AbortSignal): Promise<ReloadedTurn[]> {
  const turns: ReloadedTurn[] = [];
  let before: number | undefined;
  do {
    const read = await withinDeadline(signal, READ_DEADLINE_MS, TOOK_TOO_LONG,
      (within) => reloadConversation({ scope, conversationId, before, signal: within }));
    if (read.kind !== "ok" || read.data.turns.length === 0) break;
    turns.push(...read.data.turns);
    before = read.data.turns[0].turn;
  } while (before > oldest);
  return turns;
}

/** As much as the chat says about a decision whose details can't be loaded: how it stands, and nothing left to press. */
function decidedElsewhere(proposal: Shown, turn: ReloadedTurn): Shown {
  const status = turn.proposalStatus as AnyProposalView["status"];
  return { ...proposal, status, undoState: turn.proposalUndoState === "undone" ? "undone" : "not_undone", undoEligible: false, canUndo: false };
}

/**
 * How the proposals in a thread stand now: they can be decided on Today, in
 * another tab or on another device. Rejects only when `signal` aborts.
 */
export async function currentDecisions(
  scope: AssistantScope, conversationId: string, entries: readonly AssistantThreadEntry[], signal: AbortSignal,
): Promise<Decision[]> {
  const asked = entries.filter(preparedSomething);
  if (asked.length === 0) return [];
  const turns = await storedTurns(scope, conversationId, asked[0].turn, signal);
  const found = await Promise.all(asked.map(async (entry): Promise<Decision | null> => {
    const turn = turns.find((item) => item.turn === entry.turn);
    if (!turn) return null;
    const now = decisionOf(turn), { proposal, reloadedProposal } = entry;
    if (proposal) {
      if (turn.proposalId !== proposal.id) return null;
      const same = now === standingOf(proposal), note = { id: entry.id, proposal: undefined, reloadedProposal: { id: proposal.id, status: now } };
      // The chat doesn't say whether an undo is allowed, and that can change either way, so a confirmed card is read again.
      if (same && !entry.detailsMissing && now !== "executed") return note;
      const card = await proposalCard(proposal.id, scope, signal);
      if (card?.id === proposal.id) return { id: entry.id, proposal: card, detailsMissing: undefined };
      return now === null || same ? note : { id: entry.id, proposal: decidedElsewhere(proposal, turn), detailsMissing: true };
    }
    if (!reloadedProposal) return null;
    // The chat couldn't say, so the proposal itself is asked.
    const card = now === null ? await proposalCard(reloadedProposal.id, scope, signal) : null;
    const status = now ?? (card ? standingOf(card) : null);
    return { id: entry.id, reloadedProposal: { ...reloadedProposal, status } };
  }));
  return found.filter((item) => item !== null);
}
