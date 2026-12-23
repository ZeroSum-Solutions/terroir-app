import { pricesGet, pricesPost } from "../list-http";

/** The selling prices of named wines at one venue. No cost is read. */
export async function GET(request: Request): Promise<Response> {
  return pricesGet(request);
}

/** Adds new price versions. The database lets only an owner do it. */
export async function POST(request: Request): Promise<Response> {
  return pricesPost(request);
}
