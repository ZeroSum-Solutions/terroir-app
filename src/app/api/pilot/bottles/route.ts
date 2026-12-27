import { notReady } from "@/lib/pilot/not-ready";

/** Bottles: a personal bottle's history and past claims. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
