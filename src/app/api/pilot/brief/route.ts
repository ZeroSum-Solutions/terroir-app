import { briefRoute } from "./brief-http";

/** The advice on Today for one venue. */
export async function GET(request: Request): Promise<Response> {
  return briefRoute(request);
}
