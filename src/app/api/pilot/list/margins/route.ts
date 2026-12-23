import { marginsGet } from "../list-http";

/** Margin on the list price, only for someone who may see cost. */
export async function GET(request: Request): Promise<Response> {
  return marginsGet(request);
}
