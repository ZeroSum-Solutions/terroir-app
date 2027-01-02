import { notReady } from "@/lib/pilot/not-ready";

/** The tastings of clubs: plans, seats, wines and notes. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
