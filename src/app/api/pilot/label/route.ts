import { notReady } from "@/lib/pilot/not-ready";

/** Label scan: likely wines for a label photo. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
