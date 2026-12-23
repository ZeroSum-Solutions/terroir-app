import {
  listConversations, reloadConversation, type AssistantApiErrorOutcome, type AssistantScope, type ReloadConversationData,
} from "./assistant-api";
import { READ_DEADLINE_MS, TOOK_TOO_LONG, withinDeadline } from "./deadline";
import { moment } from "./decision-order";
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

/** What one look found: the turn, a failure, or nothing yet. */
type Looked = { kind: "held" | "other"; chat: ReloadConversationData } | AssistantApiErrorOutcome | null;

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
 * yet; the chat it started is the one listed with its start key. All the looks
 * share one deadline, since a hanging connection is a likely reason to press
 * Stop. Rejects only when `signal` aborts.
 */
export async function findStoppedTurn(params: {
  scope: AssistantScope; turn: number; message: string; conversationId?: string; startKey?: string;
  /** Earlier turns of this chat still being waited for. */
  waiting: readonly number[]; signal: AbortSignal;
}): Promise<StoppedTurn> {
  const { scope, turn, message, startKey, waiting, signal } = params, asOf = moment();
  const shown = async (kind: "held" | "other", chat: ReloadConversationData): Promise<StoppedTurn> =>
    ({ kind, asOf, chat, proposals: await proposalsOf(chat, [...waiting, turn], scope, signal) });
  let conversationId = params.conversationId ?? null;
  let held: ReloadConversationData | null = null;
  const look = async (within: AbortSignal): Promise<Looked> => {
    if (!conversationId) {
      const listed = await listConversations({ scope, signal: within });
      if (listed.kind !== "ok") return listed;
      conversationId = listed.data.find((chat) => chat.startKey === startKey)?.id ?? null;
    }
    if (conversationId) {
      const read = await reloadConversation({ scope, conversationId, signal: within });
      if (read.kind !== "ok") return read;
      const stored = read.data.turns.find((item) => item.turn === turn);
      if (stored && stored.personText !== message) return { kind: "other", chat: read.data };
      if (stored) held = read.data;
      if (stored && stored.status !== "pending") return { kind: "held", chat: read.data };
    }
    return null;
  };
  const looked = await withinDeadline<Looked>(signal, READ_DEADLINE_MS, TOOK_TOO_LONG, async (within) => {
    for (const [index, wait] of LOOK_AFTER_MS.entries()) {
      if (wait > 0) await pause(wait, within);
      const found = await look(within);
      if (found) return found;
      if (!held && index + 1 >= LOOKS_FOR_MISSING) return null;
    }
    return null;
  });
  if (looked && "chat" in looked) return shown(looked.kind, looked.chat);
  // Seen unfinished once is enough to show it, whatever became of a later look.
  if (held) return shown("held", held);
  return looked ? { kind: "unknown", conversationId, error: looked } : { kind: "not-found" };
}
