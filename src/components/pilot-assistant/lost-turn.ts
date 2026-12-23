import { TURN_UNSURE_TEXT } from "@/domains/agents/conversation/conversation-state";
import { recoverAgentTurn, type AssistantApiErrorOutcome, type AssistantScope } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { RECOVER_DEADLINE_MS, TOOK_TOO_LONG, withinDeadline } from "./deadline";
import { moment } from "./decision-order";
import type { OpenQuestion } from "./open-questions";
import { proposalCard } from "./read-chat";
import { entryFromTurnResponse } from "./thread-entries";

/** The unfinished turn that nobody here can send again: the page was refreshed since, or it was asked somewhere else. */
export function lostTurn(open: readonly OpenQuestion[], conversationId: string | null, entries: readonly AssistantThreadEntry[]): AssistantThreadEntry | undefined {
  const ours = (turn: number) => open.some((item) => item.held && item.attempt.conversationId === conversationId && item.attempt.turn === turn);
  return entries.find((entry) => entry.pending && entry.overdue && !ours(entry.turn));
}

export type EndedTurn = { kind: "ended"; entry: AssistantThreadEntry; prepared: boolean; /** Whether the words can be asked again without the risk of preparing something twice. */ askAgain: boolean };

/** Ends such a turn on the server, which looks for what it prepared and asks nothing. Rejects only when `signal` aborts. */
export async function endLostTurn(
  scope: AssistantScope, conversationId: string, { turn, personText }: AssistantThreadEntry, signal: AbortSignal,
): Promise<EndedTurn | AssistantApiErrorOutcome> {
  const asOf = moment();
  const outcome = await withinDeadline(signal, RECOVER_DEADLINE_MS, TOOK_TOO_LONG, (within) => recoverAgentTurn({ scope, conversationId, turn, signal: within }));
  if (outcome.kind !== "ok") return outcome;
  const { data } = outcome, replayed = data.replay ? data.turn.proposalId : null;
  const entry = entryFromTurnResponse(personText, data, asOf, replayed ? await proposalCard(replayed, scope, signal) : null);
  const failed = data.replay ? data.turn.status === "failed" : data.result.kind === "failed";
  return { kind: "ended", entry, prepared: Boolean(entry.proposal ?? entry.reloadedProposal), askAgain: failed && data.message !== TURN_UNSURE_TEXT };
}
