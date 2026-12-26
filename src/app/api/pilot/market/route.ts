import { notReady } from "@/lib/pilot/not-ready";

/** Market: listings, enquiries and offers. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
