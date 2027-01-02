import { commandLearn } from "./learn-http";
import { readLearn } from "./learn-reads";

/** Learn: lessons, and which ones a person has finished. One by a producer's page is refused until the database has 0243. */
export async function GET(request: Request): Promise<Response> {
  return readLearn(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandLearn(request);
}
