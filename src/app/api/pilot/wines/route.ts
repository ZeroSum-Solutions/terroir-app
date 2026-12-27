import { notReady } from "@/lib/pilot/not-ready";

/** Wines: finding, reading and linking wine pages. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
