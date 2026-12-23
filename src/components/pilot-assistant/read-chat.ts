import type { AnyProposalView } from "@/domains/agents";
import {
  listConversations, loadProposalDetail, reloadConversation,
  type AssistantApiErrorOutcome, type AssistantScope, type ReloadConversationData,
} from "./assistant-api";

/** A chat by its id, or by the key this browser started it with when its id never arrived. */
export type ChatTarget = { id: string; startKey?: string } | { id?: undefined; startKey: string };
/** A chat as the server holds it, with the full proposals of the turns that were being waited for. */
export type ShownChat = { chat: ReloadConversationData; proposals: AnyProposalView[] };

/** The full proposals `turns` prepared. One that can't be loaded is left out; its turn still says where to confirm it. */
export async function proposalsOf(
  chat: ReloadConversationData, turns: readonly number[], scope: AssistantScope, signal: AbortSignal,
): Promise<AnyProposalView[]> {
  const ids = chat.turns.flatMap((turn) => (turn.proposalId && turns.includes(turn.turn) ? [turn.proposalId] : []));
  const details = await Promise.all(ids.map((proposalId) => loadProposalDetail({ scope, proposalId, signal })));
  return details.flatMap((detail) => (detail.kind === "ok" ? [detail.data.proposal] : []));
}

/** Reads a chat, looking it up by its start key first when it has no id yet. Rejects only when `signal` aborts. */
export async function readChat(params: {
  scope: AssistantScope; target: ChatTarget; waitingIn: (id: string) => readonly number[]; signal: AbortSignal;
}): Promise<({ kind: "ok" } & ShownChat) | AssistantApiErrorOutcome> {
  const { scope, target, waitingIn, signal } = params;
  let id = target.id;
  if (id === undefined) {
    const listed = await listConversations({ scope, signal });
    if (listed.kind !== "ok") return { kind: "unavailable", message: "We couldn’t look for that chat. Try again, or start a new chat." };
    id = listed.data.find((chat) => chat.startKey === target.startKey)?.id;
    if (id === undefined) return { kind: "conflict", status: 404, message: "We couldn’t find that chat. You can start a new one." };
  }
  const read = await reloadConversation({ scope, conversationId: id, signal });
  if (read.kind !== "ok") return read;
  return { kind: "ok", chat: read.data, proposals: await proposalsOf(read.data, waitingIn(id), scope, signal) };
}
