import { revokeTeamAccess } from "@/adapters/pilot/setup/onboarding";
import { revokeAccessRequestSchema } from "@/domains/setup/onboarding-contract";
import { pilotJson } from "@/lib/pilot/scope-context";

import { noQuery, setupBody, setupRoute } from "../../setup/setup-http";

/** Owner only: remove one person's access. The last owner cannot be removed. */
export async function POST(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return setupRoute(async ({ client }) => revokeTeamAccess(client, await setupBody(request, revokeAccessRequestSchema)));
}
