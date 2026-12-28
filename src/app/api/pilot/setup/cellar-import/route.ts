import { importCellar } from "@/adapters/pilot/setup/onboarding";
import { importCellarRequestSchema } from "@/domains/setup/cellar-import/contract";
import { pilotJson } from "@/lib/pilot/scope-context";

import { noQuery, setupBody, setupRoute } from "../setup-http";

/** Owner only: save up to 200 rows of a cellar file, each as a listed wine and one delivery of its bottles. */
export async function POST(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return setupRoute(async ({ client }) => importCellar(client, await setupBody(request, importCellarRequestSchema)));
}
