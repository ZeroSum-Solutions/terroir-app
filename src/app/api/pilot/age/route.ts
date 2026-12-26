import { notReady } from "@/lib/pilot/not-ready";

/** Age check: asks once and remembers the answer. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
