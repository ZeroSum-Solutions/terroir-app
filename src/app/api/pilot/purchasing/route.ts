import { purchasingGet } from "./purchasing-http";

/** One venue's usage, days of supply and, with the cost grant, what it paid. */
export async function GET(request: Request): Promise<Response> {
  return purchasingGet(request);
}
