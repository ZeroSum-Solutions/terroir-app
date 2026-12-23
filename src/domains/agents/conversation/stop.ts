import type { TurnInput } from "./ports";

/**
 * Thrown by a proposal writer that saw the person's Stop before it sent
 * anything. A write that was sent is never reported this way: its outcome stands.
 */
export class TurnStopped extends Error {
  constructor() {
    super("turn_stopped");
    this.name = "TurnStopped";
  }
}

/** Waits for a model step or a read, or rejects as soon as the person stops. The abandoned work changes nothing. */
export async function unlessStopped<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (!signal) return work();
  signal.throwIfAborted();
  let stop = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work(), stopped]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/**
 * The turn's writer with a last look at Stop right before each call. The
 * propose step maps every writer error to a plain failure, so `unsent()` says
 * whether the turn ended here instead, with nothing sent.
 */
export function stoppableWriter(writer: TurnInput["writer"], signal: AbortSignal | undefined): { writer: TurnInput["writer"]; unsent(): boolean } {
  let unsent = false;
  const send = async <T>(write: () => Promise<T>): Promise<T> => {
    try {
      if (signal?.aborted) throw new TurnStopped();
      return await write();
    } catch (error) {
      if (error instanceof TurnStopped) unsent = true;
      throw error;
    }
  };
  const { proposeCount } = writer;
  return {
    writer: {
      propose: (scope, draft) => send(() => writer.propose(scope, draft)),
      ...(typeof proposeCount === "function"
        ? { proposeCount: (scope, intent, agentRole) => send(() => proposeCount.call(writer, scope, intent, agentRole)) } : {}),
    },
    unsent: () => unsent,
  };
}
