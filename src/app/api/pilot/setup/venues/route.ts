import { addVenue, updateVenue } from "@/adapters/pilot/setup/onboarding";
import { venueRequestSchema } from "@/domains/setup/onboarding-contract";
import { pilotJson } from "@/lib/pilot/scope-context";

import { noQuery, setupBody, setupRoute } from "../setup-http";

/** Owner only: add a venue (keyed for retries), or rename one and add rooms to it. */
export async function POST(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return setupRoute(async ({ client }) => {
    const body = await setupBody(request, venueRequestSchema);
    return body.action === "add"
      ? addVenue(client, body)
      : updateVenue(client, body);
  });
}
