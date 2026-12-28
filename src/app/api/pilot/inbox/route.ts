import { commandInbox } from "./inbox-http";
import { readInbox } from "./inbox-reads";

/** Inbox: chats between two people, and requests. Notices are not open yet. */
export async function GET(request: Request): Promise<Response> {
  return readInbox(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandInbox(request);
}
