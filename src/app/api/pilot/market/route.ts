import { commandMarket } from "./market-http";
import { readMarket } from "./market-reads";

/** Market: listings, enquiries and offers between two members. They finish a sale outside Terroir. */
export async function GET(request: Request): Promise<Response> {
  return readMarket(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandMarket(request);
}
