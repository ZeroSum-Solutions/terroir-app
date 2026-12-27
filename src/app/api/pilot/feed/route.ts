import { notReady } from "@/lib/pilot/not-ready";

/** Feed: posts, comments and follows. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
