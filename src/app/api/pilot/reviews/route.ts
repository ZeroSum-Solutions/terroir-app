import { commandReviews } from "./reviews-http";
import { readReviews } from "./reviews-reads";

/** Reviews: what members think of a wine, its rating, and the prices they add. */
export async function GET(request: Request): Promise<Response> {
  return readReviews(request);
}

export async function POST(request: Request): Promise<Response> {
  return commandReviews(request);
}
