import { commandClubs } from "./clubs-http";
import { readClubs } from "./clubs-reads";

/** Clubs, and who is in them. Their tastings have a route of their own below this one. */
export async function GET(request: Request): Promise<Response> {
  return readClubs(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandClubs(request);
}
