import { wroteNothing } from "@/adapters/agents/proposal-rpc";
import type { CountProposalWriter, ProposalWriter } from "@/domains/agents";
import { TurnStopped } from "@/domains/agents/conversation";
import { unlessStopped } from "@/domains/agents/conversation/stop";
import { within } from "./turn-deadline";

/** Opens the propose-only writer on the person's session. The route names it, so one file says how a turn can write. */
export type OpenWriter = () => Promise<ProposalWriter & CountProposalWriter>;

export type TurnWriter = ProposalWriter & CountProposalWriter & {
  /** Whether a proposal went out. Then it may exist, whatever came back. */
  sent(): boolean;
  /** Whether a sent proposal may still be saved after a lookup finds nothing: all but one the database turned down. */
  mayStillBeSaved(): boolean;
};

/**
 * Built only when the turn proposes (a receipt or an exact count), on the person's session with a propose-only
 * transport. Building it takes a moment, so the turn's signal ends that wait and is looked at once more before anything is sent. A
 * write is waited for at most `limitMs`; one that was not sent by then is never sent.
 */
export function lazyTurnWriter(open: OpenWriter, signal: AbortSignal, limitMs: number): TurnWriter {
  let sent = false;
  let gaveUp = false;
  let turnedDown = false;
  const send = <T>(write: (writer: ProposalWriter & CountProposalWriter) => Promise<T>): Promise<T> => within(limitMs, async () => {
    const writer = await unlessStopped(signal, open).catch((error: unknown) => { throw signal.aborted ? new TurnStopped() : error; });
    if (signal.aborted || gaveUp) throw new TurnStopped();
    sent = true;
    return write(writer).catch((error: unknown) => {
      turnedDown = wroteNothing(error);
      throw error;
    });
  }, () => {
    gaveUp = true;
    return new Error("proposal_write_timeout");
  });
  return {
    sent: () => sent,
    mayStillBeSaved: () => sent && !turnedDown,
    propose: (scope, draft) => send((writer) => writer.propose(scope, draft)),
    proposeCount: (scope, intent, agentRole) => send((writer) => writer.proposeCount(scope, intent, agentRole)),
  };
}
