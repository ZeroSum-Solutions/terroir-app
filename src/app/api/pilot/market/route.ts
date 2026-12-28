import { pilotFakesOn } from "@/lib/pilot/fakes";
import { notReady } from "@/lib/pilot/not-ready";
import { commandMarket, readMarket } from "./market-http";

/** Market: listings, enquiries and offers. Not connected yet. A development server can show it with invented people and bottles. */
export async function GET(request: Request): Promise<Response> {
  if (!pilotFakesOn()) return notReady();
  return readMarket(request);
}

export async function POST(request: Request): Promise<Response> {
  if (!pilotFakesOn()) return notReady();
  return commandMarket(request);
}
