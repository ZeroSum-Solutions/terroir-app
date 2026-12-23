import type { AnyProposalView } from "@/domains/agents";
import {
  listConversations, loadProposalDetail, reloadConversation,
  type AssistantApiErrorOutcome, type AssistantApiOutcome, type AssistantScope, type ReloadConversationData,
} from "./assistant-api";
import { CARD_DEADLINE_MS, READ_DEADLINE_MS, TOOK_TOO_LONG, withinDeadline } from "./deadline";
import { moment } from "./decision-order";

/** A chat by its id, or by the key this browser started it with when its id never arrived. */
export type ChatTarget = { id: string; startKey?: string } | { id?: undefined; startKey: string };
/** A chat as the server held it when it was asked at `asOf`, with the full proposals of the turns that were being waited for. */
export type ShownChat = { chat: ReloadConversationData; proposals: AnyProposalView[]; asOf: number };

/** One full proposal, or null when it can't be loaded in time: its turn still says where to confirm it. */
export async function proposalCard(proposalId: string, scope: AssistantScope, signal: AbortSignal): Promise<AnyProposalView | null> {
  const detail = await withinDeadline(signal, CARD_DEADLINE_MS, TOOK_TOO_LONG, (within) => loadProposalDetail({ scope, proposalId, signal: within }));
  return detail.kind === "ok" ? detail.data.proposal : null;
}

/** The full proposals `turns` prepared. One that can't be loaded is left out; its turn still says where to confirm it. */
export async function proposalsOf(
  chat: ReloadConversationData, turns: readonly number[], scope: AssistantScope, signal: AbortSignal,
): Promise<AnyProposalView[]> {
  const ids = chat.turns.flatMap((turn) => (turn.proposalId && turns.includes(turn.turn) ? [turn.proposalId] : []));
  const cards = await Promise.all(ids.map((proposalId) => proposalCard(proposalId, scope, signal)));
  return cards.filter((card) => card !== null);
}

/** Reads a chat, looking it up by its start key first when it has no id yet. Gives up on a connection that hangs. Rejects only when `signal` aborts. */
export async function readChat(params: {
  scope: AssistantScope; target: ChatTarget; waitingIn: (id: string) => readonly number[]; signal: AbortSignal;
}): Promise<({ kind: "ok" } & ShownChat) | AssistantApiErrorOutcome> {
  const { scope, target, waitingIn, signal } = params, asOf = moment();
  const read = await withinDeadline(signal, READ_DEADLINE_MS, TOOK_TOO_LONG, (within) => findChat(scope, target, within));
  if (read.kind !== "ok") return read;
  return { kind: "ok", asOf, chat: read.data, proposals: await proposalsOf(read.data, waitingIn(read.data.conversation.id), scope, signal) };
}

async function findChat(scope: AssistantScope, target: ChatTarget, signal: AbortSignal): Promise<AssistantApiOutcome<ReloadConversationData>> {
  let id = target.id;
  if (id === undefined) {
    const listed = await listConversations({ scope, signal });
    if (listed.kind !== "ok") return { kind: "unavailable", message: "We couldn’t look for that chat. Try again, or start a new chat." };
    id = listed.data.find((chat) => chat.startKey === target.startKey)?.id;
    if (id === undefined) return { kind: "conflict", status: 404, message: "We couldn’t find that chat. You can start a new one." };
  }
  return reloadConversation({ scope, conversationId: id, signal });
}
