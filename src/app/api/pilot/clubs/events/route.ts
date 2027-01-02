import { commandEvents } from "../clubs-http";
import { readEvents } from "./events-reads";

/** The tastings of clubs: who comes, which wines there are, and what people wrote about them. */
export async function GET(request: Request): Promise<Response> {
  return readEvents(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandEvents(request);
}
