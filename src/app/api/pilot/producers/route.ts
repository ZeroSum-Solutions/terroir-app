import { commandProducers } from "./producers-http";
import { readProducers } from "./producers-reads";

/** Producers: pages, claims and teams. Chats with a page are Inbox's. */
export async function GET(request: Request): Promise<Response> {
  return readProducers(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandProducers(request);
}
