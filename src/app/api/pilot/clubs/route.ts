import { notReady } from "@/lib/pilot/not-ready";

/** Clubs: clubs, tastings and shared notes. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
