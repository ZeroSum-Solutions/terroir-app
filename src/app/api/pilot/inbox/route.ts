import { commandInbox } from "./inbox-http";
import { readInbox } from "./inbox-reads";

/** Inbox: chats between two people, requests, the rooms of clubs, chats with a producer's page, and notices. */
export async function GET(request: Request): Promise<Response> {
  return readInbox(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandInbox(request);
}
