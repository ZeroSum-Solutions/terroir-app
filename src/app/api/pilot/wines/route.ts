import { commandWines } from "./wines-http";
import { readWines } from "./wines-reads";

/** Wines: one page for each wine, its vintages, and the links from people's own wines to it. Finding a wine is not connected yet. */
export async function GET(request: Request): Promise<Response> {
  return readWines(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandWines(request);
}
