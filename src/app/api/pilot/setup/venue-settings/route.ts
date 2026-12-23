import * as handler from "./handler";

/** One venue's time zone, day start and currency, for any member of the venue. */
export async function GET(request: Request): Promise<Response> {
  return handler.GET(request);
}

/** Owner only: save the settings the owner confirmed. */
export async function POST(request: Request): Promise<Response> {
  return handler.POST(request);
}
