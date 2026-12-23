import type { ReloadConversationData } from "./assistant-api";

/** Turns last seen unfinished, by chat, so what they prepared is shown and announced once they finish. */
export type WaitingTurns = Map<string, number[]>;

export const waitingIn = (waiting: WaitingTurns, id: string): readonly number[] => waiting.get(id) ?? [];

function keep(waiting: WaitingTurns, id: string, turns: number[]) {
  if (turns.length > 0) waiting.set(id, turns);
  else waiting.delete(id);
}

export function stopWaiting(waiting: WaitingTurns, id: string, turn: number) {
  keep(waiting, id, waitingIn(waiting, id).filter((item) => item !== turn));
}

/**
 * Takes in a chat as it was just read. True when a turn that was waited for, or
 * `asked`, has prepared something. An `older` read may have begun before a newer
 * turn did, so it only takes away the turns it saw finished.
 */
export function noteRead(waiting: WaitingTurns, { conversation, turns }: ReloadConversationData, asked?: number, older = false): boolean {
  const before = waitingIn(waiting, conversation.id);
  const pending = turns.filter((turn) => turn.status === "pending").map((turn) => turn.turn);
  keep(waiting, conversation.id, older ? before.filter((turn) => pending.includes(turn) || !turns.some((item) => item.turn === turn)) : pending);
  return turns.some((turn) => turn.proposalId !== null && (before.includes(turn.turn) || turn.turn === asked));
}
