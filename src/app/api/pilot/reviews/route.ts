import { notReady } from "@/lib/pilot/not-ready";

/** Reviews: ratings and notes on a wine. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
