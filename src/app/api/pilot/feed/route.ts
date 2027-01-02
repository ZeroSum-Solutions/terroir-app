import { commandFeed } from "./feed-http";
import { readFeed } from "./feed-reads";

/** Feed: posts and the comments below them, for members and for everyone. It also says which producers somebody follows. Likes and a change of words are not open yet. */
export async function GET(request: Request): Promise<Response> {
  return readFeed(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandFeed(request);
}
