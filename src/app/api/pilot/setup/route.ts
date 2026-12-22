import { createRestaurant, readSetupStatus } from "@/adapters/pilot/setup/onboarding";
import { createRestaurantRequestSchema } from "@/domains/setup/onboarding-contract";
import { pilotJson } from "@/lib/pilot/scope-context";

import { noQuery, setupBody, setupRoute } from "./setup-http";

/**
 * What the signed-in account has: no actor yet, the restaurants it owns, and whether it has other access. The answer
 * names the verified account, so the page keeps typing and request keys apart per account.
 */
export async function GET(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return setupRoute(async ({ client, userId }) => ({ ...await readSetupStatus(client), accountId: userId }));
}

/** Creates the signed-in account's restaurant: one business, its first venue and places, and owner access. */
export async function POST(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return setupRoute(async ({ client }) => createRestaurant(client, await setupBody(request, createRestaurantRequestSchema)));
}
