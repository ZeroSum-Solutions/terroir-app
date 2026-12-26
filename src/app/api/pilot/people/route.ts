import { notReady } from "@/lib/pilot/not-ready";

/** People: joining, profile and privacy. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
