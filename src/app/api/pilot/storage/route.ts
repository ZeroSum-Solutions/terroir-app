import { pilotFakesOn } from "@/lib/pilot/fakes";
import { notReady } from "@/lib/pilot/not-ready";
import { commandStorage, readStorage } from "./storage-http";

/** Storage: racks, slots and where a bottle is. Not connected yet. A development server can answer from invented racks. */
export async function GET(request: Request): Promise<Response> {
  if (!pilotFakesOn()) return notReady();
  return readStorage(request, await invented());
}

export async function POST(request: Request): Promise<Response> {
  if (!pilotFakesOn()) return notReady();
  return commandStorage(request, await invented());
}

const invented = async () => (await import("@/domains/pilot/storage/demo")).demoStorage;
