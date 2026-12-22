import { addWines } from "@/adapters/pilot/setup/onboarding";
import { addWinesRequestSchema } from "@/domains/setup/onboarding-contract";
import { pilotJson } from "@/lib/pilot/scope-context";

import { noQuery, setupBody, setupRoute } from "../setup-http";

/** Owner only: add up to 200 wines to one venue's approved list, so they can be received at once. */
export async function POST(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return setupRoute(async ({ client }) => addWines(client, await setupBody(request, addWinesRequestSchema)));
}
