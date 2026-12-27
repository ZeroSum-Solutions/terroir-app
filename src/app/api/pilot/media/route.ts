import { notReady } from "@/lib/pilot/not-ready";

/** Media: photo upload, and photos after an access check. Not connected yet. */
export async function GET(): Promise<Response> {
  return notReady();
}

export async function POST(): Promise<Response> {
  return notReady();
}
