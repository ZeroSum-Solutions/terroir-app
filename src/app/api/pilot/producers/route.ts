import { notReady } from "@/lib/pilot/not-ready";

/** Producers: pages, claims and teams. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
