import { z } from "zod";

import { createApprovedCatalogAdapter, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { matchDeliveryRows, type RowMatch } from "@/domains/pilot/receiving/match-rows";
import { MAX_DELIVERY_ROWS, MAX_NAMED_LENGTH } from "@/domains/pilot/receiving/delivery-import";
import { noteFailure } from "@/lib/observability/note-failure";
import { pilotBodyResponse, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE, PILOT_UUID, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { createClient } from "@/lib/supabase/server";

/**
 * Suggestions for the rows of a delivery list, scoped exactly like the product lookup. It only reads: the caller's
 * venue comes from the verified session and the query string, never from the body, and nothing is saved.
 */
export const MATCH_BODY_LIMIT = 262144;

const said = (length: number) => z.string().max(length).refine((text) => text.trim() !== "");
const rowSchema = z.strictObject({ id: PILOT_UUID, text: said(200), verbatim: z.boolean().optional(), producer: said(MAX_NAMED_LENGTH).optional(), wine: said(MAX_NAMED_LENGTH).optional() })
  .refine((row) => (row.producer === undefined) === (row.wine === undefined));
const bodySchema = z.strictObject({
  rows: z.array(rowSchema).min(1).max(MAX_DELIVERY_ROWS),
}).refine((body) => new Set(body.rows.map((row) => row.id)).size === body.rows.length);

function matchDto({ id, preselected, suggestions }: RowMatch) {
  return { id, preselected, suggestions: suggestions.map(({ candidate, differs, confirmable }) => ({
    differs, confirmable,
    candidate: {
      approvalId: candidate.approvalId, packageId: candidate.packageId, producerName: candidate.producerName, wineName: candidate.wineName,
      vintageKind: candidate.vintageKind, vintageYear: candidate.vintageYear, packageKind: candidate.packageKind, volumeMl: candidate.volumeMl,
      countryCode: candidate.countryCode, canonicalIdentity: candidate.canonicalIdentity,
    },
  })) };
}

/** `POST /api/pilot/receiving/match`: the whole route. */
export async function matchDelivery(request: Request): Promise<Response> {
  try {
    const client: ReceivingDb = await createClient();
    const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;

    const body = bodySchema.safeParse(await readPilotJson(request, MATCH_BODY_LIMIT));
    if (!body.success) return pilotJson(`Send between 1 and ${MAX_DELIVERY_ROWS} delivery rows to match.`, 400);

    const { businessId, venueId } = resolution.context;
    const matches = await matchDeliveryRows({ scope: { businessId, venueId }, rows: body.data.rows }, { catalog: createApprovedCatalogAdapter(client) });
    return Response.json({
      scope: { ...resolution.context, actorUserId: resolution.actorUserId },
      matches: matches.map(matchDto),
    }, { status: 200, headers: NO_STORE });
  } catch (error) {
    const refused = pilotBodyResponse(error);
    if (refused) return refused;
    noteFailure(error);
    // The name only: a message may carry identifiers.
    console.error("[pilot/receiving/match] match failed", { name: error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error" });
    return pilotJson("Pilot data is temporarily unavailable.", 503);
  }
}
