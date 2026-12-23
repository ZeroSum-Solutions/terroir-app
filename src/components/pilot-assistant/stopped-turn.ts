import {
  listConversations, reloadConversation, type AssistantApiErrorOutcome, type AssistantScope, type ReloadConversationData,
} from "./assistant-api";
import { proposalsOf, type ShownChat } from "./read-chat";

/** Waits between looks at a stopped turn: the server needs a moment to notice the Stop and store how the turn ended. */
const LOOK_AFTER_MS = [0, 400, 800, 1600] as const;
/** Looks before a turn the server doesn't hold is taken as never sent. */
const LOOKS_FOR_MISSING = 3;

export type StoppedTurn =
  /** The server holds the turn. It may still be pending. */
  | ({ kind: "held" } & ShownChat)
  /** Another question took the turn first, from another tab or an earlier try. The stopped one wasn't asked. */
  | ({ kind: "other" } & ShownChat)
  /** The server doesn't hold the question. */
  | { kind: "not-found" }
  /** It couldn't be checked. */
  | { kind: "unknown"; conversationId: string | null; error: AssistantApiErrorOutcome };

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * How a stopped turn ended, as the server stored it, so the next question has
 * the right number. A stopped first question has no chat id in this browser
 * yet; the chat it started is the one listed with its start key. Rejects only
 * when `signal` aborts.
 */
export async function findStoppedTurn(params: {
  scope: AssistantScope; turn: number; message: string; conversationId?: string; startKey?: string;
  /** Earlier turns of this chat still being waited for. */
  waiting: readonly number[]; signal: AbortSignal;
}): Promise<StoppedTurn> {
  const { scope, turn, message, startKey, waiting, signal } = params;
  const shown = async (kind: "held" | "other", chat: ReloadConversationData): Promise<StoppedTurn> =>
    ({ kind, chat, proposals: await proposalsOf(chat, [...waiting, turn], scope, signal) });
  let conversationId = params.conversationId ?? null;
  let held: ReloadConversationData | null = null;
  for (const [look, wait] of LOOK_AFTER_MS.entries()) {
    if (wait > 0) await pause(wait, signal);
    if (!conversationId) {
      const listed = await listConversations({ scope, signal });
      if (listed.kind !== "ok") return { kind: "unknown", conversationId, error: listed };
      conversationId = listed.data.find((chat) => chat.startKey === startKey)?.id ?? null;
    }
    if (conversationId) {
      const read = await reloadConversation({ scope, conversationId, signal });
      if (read.kind !== "ok") return { kind: "unknown", conversationId, error: read };
      const stored = read.data.turns.find((item) => item.turn === turn);
      if (stored) {
        if (stored.personText !== message) return shown("other", read.data);
        held = read.data;
        if (stored.status !== "pending") return shown("held", held);
      }
    }
    if (!held && look + 1 >= LOOKS_FOR_MISSING) return { kind: "not-found" };
  }
  return held ? shown("held", held) : { kind: "not-found" };
}
