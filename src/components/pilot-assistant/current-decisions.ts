import type { AnyProposalView } from "@/domains/agents";
import { reloadConversation, type AssistantScope, type ReloadedTurn } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { READ_DEADLINE_MS, TOOK_TOO_LONG, withinDeadline } from "./deadline";
import { proposalCard } from "./read-chat";
import { decisionOf } from "./thread-entries";

type Shown = NonNullable<AssistantThreadEntry["proposal"]>;
type Noted = NonNullable<AssistantThreadEntry["reloadedProposal"]>;
/** What replaces a card or a note, and the very object it was compared with. */
export type Decision = Readonly<{ entryId: string; proposal?: { was: Shown; now: Shown; detailsMissing?: boolean }; note?: { was: Noted; now: Noted } }>;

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
 * How the proposals in a thread stand now, for those that changed since they
 * were shown: confirmed on Today, in another tab or on another device. Rejects
 * only when `signal` aborts.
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
      const same = now === decisionOf({ proposalStatus: proposal.status, proposalUndoState: proposal.undoState });
      // The chat doesn't say whether an undo is still allowed, so a card that offers one is read again.
      if (same && !entry.detailsMissing && !proposal.canUndo) return null;
      const card = await proposalCard(proposal.id, scope, signal);
      if (same && !entry.detailsMissing && card?.canUndo) return null;
      if (card?.id === proposal.id) return { entryId: entry.id, proposal: { was: proposal, now: card } };
      return now === null || same ? null : { entryId: entry.id, proposal: { was: proposal, now: decidedElsewhere(proposal, turn), detailsMissing: true } };
    }
    if (!reloadedProposal) return null;
    // The chat couldn't say, so the proposal itself is asked.
    const card = now === null ? await proposalCard(reloadedProposal.id, scope, signal) : null;
    const status = now ?? (card ? decisionOf({ proposalStatus: card.status, proposalUndoState: card.undoState }) : null);
    if (status === null || reloadedProposal.status === status) return null;
    return { entryId: entry.id, note: { was: reloadedProposal, now: { ...reloadedProposal, status } } };
  }));
  return found.filter((item) => item !== null);
}

/** Puts them in the thread. Anything decided here since is newer, so it stays. */
export function withDecisions(entries: AssistantThreadEntry[], decisions: readonly Decision[]): AssistantThreadEntry[] {
  return entries.map((entry) => {
    const found = decisions.find((item) => item.entryId === entry.id);
    if (found?.proposal && entry.proposal === found.proposal.was) return { ...entry, proposal: found.proposal.now, detailsMissing: found.proposal.detailsMissing };
    if (found?.note && !entry.proposal && entry.reloadedProposal === found.note.was) return { ...entry, reloadedProposal: found.note.now };
    return entry;
  });
}
