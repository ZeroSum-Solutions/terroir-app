import { commandLearn } from "./learn-http";
import { readLearn } from "./learn-reads";

/** Learn: lessons by Terroir, and which ones a person has finished. A lesson by a producer is refused until producers have pages. */
export async function GET(request: Request): Promise<Response> {
  return readLearn(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandLearn(request);
}
