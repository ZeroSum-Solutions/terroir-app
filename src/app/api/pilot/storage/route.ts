import { notReady } from "@/lib/pilot/not-ready";

/** Storage: racks, slots and where a bottle is. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
