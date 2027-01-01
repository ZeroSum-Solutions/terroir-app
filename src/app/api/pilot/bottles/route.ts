import { commandBottles, readBottles } from "./bottles-http";

/** Bottles: a personal bottle's history, one's own bottles of a wine, and opening, pouring and finishing one. */
export async function GET(request: Request): Promise<Response> {
  return readBottles(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandBottles(request);
}
