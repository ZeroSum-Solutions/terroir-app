import { commandBottles, readBottles } from "./bottles-http";

/** Bottles: a personal bottle's history, one's own bottles of a wine and those that left, the lines of all of them, opening, pouring and finishing one, taking it out of the collection, correcting the year of its wine, and what its owner says of its past. */
export async function GET(request: Request): Promise<Response> {
  return readBottles(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandBottles(request);
}
