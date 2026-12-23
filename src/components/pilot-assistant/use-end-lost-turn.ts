import type { AssistantApiErrorKind, AssistantScope } from "./assistant-api";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import { endLostTurn, type EndedTurn } from "./lost-turn";
import type { useOneRequest } from "./use-one-request";

/** Ends a turn that was left unfinished. The page keeps showing it, with its button, until the server says what came of it. */
export function useEndLostTurn({ scope, request, onStart, onSettled, onFailed, onEnded }: {
  scope: AssistantScope;
  request: ReturnType<typeof useOneRequest>;
  onStart: () => void;
  onSettled: () => void;
  onFailed: (alert: { kind: AssistantApiErrorKind; message: string }) => void;
  onEnded: (entry: AssistantThreadEntry, conversationId: string, outcome: EndedTurn) => void;
}) {
  return async (entry: AssistantThreadEntry, conversationId: string) => {
    const running = request.start();
    onStart();
    try {
      const outcome = await endLostTurn(scope, conversationId, entry, running.signal);
      if (request.outOfDate(running)) return;
      onSettled();
      if (outcome.kind === "ended") onEnded(entry, conversationId, outcome);
      else onFailed({ kind: outcome.kind, message: outcome.message });
    } catch {
      if (!request.outOfDate(running)) onSettled();
    } finally {
      request.settle(running);
    }
  };
}
