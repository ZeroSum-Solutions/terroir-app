import { commandFeed } from "./feed-http";
import { readFeed } from "./feed-reads";

/** Feed: posts and the comments below them. Likes, following wines, a change of words and reading without an account are not open yet. */
export async function GET(request: Request): Promise<Response> {
  return readFeed(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandFeed(request);
}
