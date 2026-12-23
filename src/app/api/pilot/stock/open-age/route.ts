import { openAgeRoute } from "./open-age-http";

/** How long each open bottle in one venue has been open. */
export async function GET(request: Request): Promise<Response> {
  return openAgeRoute(request);
}
