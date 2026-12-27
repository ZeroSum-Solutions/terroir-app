import { notReady } from "@/lib/pilot/not-ready";

/** Story: a wine's story and watched wines. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
