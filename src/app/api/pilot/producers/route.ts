import { commandProducers } from "./producers-http";
import { readProducers } from "./producers-reads";

/** Producers: pages, claims and teams. Photos on a page and chats with one come later. */
export async function GET(request: Request): Promise<Response> {
  return readProducers(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandProducers(request);
}
