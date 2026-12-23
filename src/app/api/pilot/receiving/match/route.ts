import { matchDelivery } from "./match-http";

/** Suggests wines for the rows of a delivery list. It reads only; nothing is saved. */
export async function POST(request: Request): Promise<Response> {
  return matchDelivery(request);
}
