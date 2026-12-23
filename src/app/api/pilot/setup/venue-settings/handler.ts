import { readVenueSettings, saveVenueSettings, VenueSettingsRefusal } from "@/adapters/pilot/venue-settings/venue-settings";
import { VENUE_SETTINGS_REFUSALS } from "@/domains/pilot/venue-settings/contract";
import { saveVenueSettingsBodySchema } from "@/domains/pilot/venue-settings/save-request";
import type { VenueScope } from "@/domains/pilot/venue-settings/currency-port";
import { noteFailure } from "@/lib/observability/note-failure";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { NO_STORE, PILOT_UUID, pilotJson } from "@/lib/pilot/scope-context";

import { noQuery, setupBody, setupRoute } from "../setup-http";

/** Exactly one business and one venue; the database decides whether the caller may see them. */
function scopeOf(request: Request): VenueScope | null {
  const params = new URL(request.url).searchParams;
  const businessId = PILOT_UUID.safeParse(params.get("businessId")), venueId = PILOT_UUID.safeParse(params.get("venueId"));
  return params.size === 2 && businessId.success && venueId.success ? { businessId: businessId.data, venueId: venueId.data } : null;
}

type Answer = { kind: "value"; value: object } | { kind: "refused"; refusal: VenueSettingsRefusal };

/** Turns this contract's refusals into answers. Every other failure keeps setupRoute's own answers. */
function settingsRoute(work: (session: Parameters<Parameters<typeof setupRoute>[0]>[0]) => Promise<object>): Promise<Response> {
  return setupRoute<Answer>(async (session) => {
    try {
      return { kind: "value", value: await work(session) };
    } catch (error) {
      if (error instanceof VenueSettingsRefusal) return { kind: "refused", refusal: error };
      throw error;
    }
  }, (answer) => {
    if (answer.kind === "value") return Response.json(answer.value, { headers: NO_STORE });
    const { code } = answer.refusal;
    noteFailure(answer.refusal);
    const { status, message } = VENUE_SETTINGS_REFUSALS[code];
    return Response.json({ code, message }, { status, headers: NO_STORE });
  });
}

/** One venue's settings, for any member of the venue. A value nobody chose is null. */
export async function GET(request: Request): Promise<Response> {
  const scope = scopeOf(request);
  if (!scope) return pilotJson("Check the details and try again.", 400);
  return settingsRoute(async ({ client, userId }) => ({ ...await readVenueSettings(client, scope), accountId: userId }));
}

/** Saves the settings an owner confirmed on their own page, made from the version they were looking at. */
export async function POST(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return settingsRoute(async ({ client, userId }) => {
    const { accountId, ...save } = await setupBody(request, saveVenueSettingsBodySchema);
    if (accountId !== userId) throw new VenueSettingsRefusal(ACCOUNT_CHANGED);
    return saveVenueSettings(client, save);
  });
}
