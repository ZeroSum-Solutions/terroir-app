import { listConversations } from "./list-conversations";

/** The caller's own past chats in one venue. */
export async function GET(request: Request): Promise<Response> {
  return listConversations(request);
}
