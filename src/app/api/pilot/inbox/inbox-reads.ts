import type { z } from "zod";

import { INBOX_REFUSALS, INBOX_VIEWS, inboxQuerySchema, type InboxQuery } from "@/domains/pilot/inbox/port";
import { openAccountReader } from "@/lib/pilot/public-read";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, words } from "./inbox-answers";

/** The views that have a database function: migration 0216, and `room` from the one that brings the clubs. Before that it is not ready. */
type Connected = Exclude<InboxQuery, { view: "notices" }>;
const isConnected = (query: InboxQuery): query is Connected => query.view !== "notices";

const INVALID = { status: 400, message: "Something in this request isn't right." };
/** A read changes nothing, so its words don't speak of that. */
const REFUSALS = { ...INBOX_REFUSALS, INBOX_REQUEST_INVALID: INVALID };

function callFor(query: Connected): [name: string, args: Record<string, unknown>] {
  switch (query.view) {
    case "counts": return ["read_inbox_counts", {}];
    case "chats": return ["read_my_chats", { p_after: query.after ?? null }];
    case "requests": return ["read_my_requests", { p_after: query.after ?? null }];
    case "chat": return ["read_chat", { p_chat_id: query.id, p_before: query.before ?? null }];
    case "with": return ["read_chat_with", { p_member_id: query.id }];
    case "room": return ["read_room", { p_club_id: query.clubId }];
    case "received": return ["read_received_messages", { p_after: query.after ?? null }];
    case "records": return ["read_my_messages", { p_after: query.after ?? null }];
  }
}

/** An answer for another account, another view, another chat, another club or another person is no answer. */
function answerFor(query: Connected, accountId: string): z.ZodType {
  if (query.view === "chat") return INBOX_VIEWS.chat.refine((answer) => answer.accountId === accountId && answer.chat.chatId === query.id);
  if (query.view === "with") return INBOX_VIEWS.with.refine(({ accountId: owner, other }) => owner === accountId && other.state !== "former" && other.memberId === query.id);
  if (query.view === "room") return INBOX_VIEWS.room.refine(({ accountId: owner, room }) => owner === accountId && room.other.clubId === query.clubId);
  const schema: z.ZodType<{ accountId: string }> = INBOX_VIEWS[query.view];
  return schema.refine((answer) => answer.accountId === accountId);
}

/** GET /api/pilot/inbox. All of it is the signed-in person's own, read under their token: there is no other way in. */
export async function readInbox(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const { data: query } = inboxQuerySchema.safeParse(Object.fromEntries(asked));
  if (!query || asked.size !== Object.values(query).filter((value) => value !== undefined).length) return words("INBOX_REQUEST_INVALID", INVALID.message, INVALID.status);
  if (!isConnected(query)) return refuse("SAFETY_NOT_OPEN");
  const reader = await openAccountReader();
  // The screens look for the code, to ask again who is signed in.
  if (reader instanceof Response) return reader.status === 401 ? refuse("SETUP_AUTH_REQUIRED") : reader;
  const [name, args] = callFor(query);
  const answer = await reader.read<unknown>(name, args, answerFor(query, reader.accountId), REFUSALS);
  return answer instanceof Response ? answer : Response.json(answer.value, { headers: NO_STORE });
}
