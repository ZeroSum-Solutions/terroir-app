import { notReady } from "@/lib/pilot/not-ready";

/** Safety: blocks, mutes, reports and moderation. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
