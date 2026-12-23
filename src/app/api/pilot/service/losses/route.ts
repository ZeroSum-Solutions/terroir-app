import { getLosses } from "./losses-http";

/** What the venue lost or gave away in a period. Read only. */
export async function GET(request: Request): Promise<Response> {
  return getLosses(request);
}
