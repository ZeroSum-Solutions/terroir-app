import { commandStory } from "./story-http";
import { readStory } from "./story-reads";

/** Story: what reached a wine's page over time, and the wines a person watches. */
export async function GET(request: Request): Promise<Response> {
  return readStory(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandStory(request);
}
