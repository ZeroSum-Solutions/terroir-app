import { readTeam, setTeamAccess } from "@/adapters/pilot/setup/onboarding";
import { setAccessRequestSchema } from "@/domains/setup/onboarding-contract";
import { PILOT_UUID, pilotJson } from "@/lib/pilot/scope-context";

import { noQuery, setupBody, setupRoute } from "../setup/setup-http";

/** Owner only: who has access to the business, by email, role and venue. */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const ids = params.getAll("businessId");
  const businessId = PILOT_UUID.safeParse(ids[0]);
  if (params.size !== 1 || ids.length !== 1 || !businessId.success) return pilotJson("Choose a restaurant first.", 400);
  return setupRoute(({ client }) => readTeam(client, businessId.data));
}

/** Owner only: give an existing account access by email, or change the access it has. */
export async function POST(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return setupRoute(async ({ client }) => setTeamAccess(client, await setupBody(request, setAccessRequestSchema)));
}
