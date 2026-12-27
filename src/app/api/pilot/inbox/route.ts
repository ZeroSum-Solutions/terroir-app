import { notReady } from "@/lib/pilot/not-ready";

/** Inbox: conversations, requests and notices. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
