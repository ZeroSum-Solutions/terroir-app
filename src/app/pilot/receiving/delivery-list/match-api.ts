import { z } from "zod";
import { reviewedPackageSchema } from "@/domains/pilot/receiving/review-draft";
import { MAX_SUGGESTIONS, SUGGESTION_FIELDS, type MatchQuestion } from "@/domains/pilot/receiving/match-rows";
import { limitRead } from "@/lib/pilot/read-fetch";
import { receivingScopeQuery } from "../history-api";
import type { PilotScopeView } from "../receiving-api";

const matchSchema = z.object({
  id: z.string(), preselected: z.boolean(),
  suggestions: z.array(z.object({ candidate: reviewedPackageSchema, differs: z.array(z.enum(SUGGESTION_FIELDS)), confirmable: z.boolean() })).max(MAX_SUGGESTIONS),
  // The server decides; the screen still never takes a conflicting or doubled wine as chosen.
}).transform((match) => ({ ...match, preselected: match.preselected && match.suggestions[0]?.confirmable === true && match.suggestions[0].differs.length === 0 }));
const bodySchema = z.object({ scope: z.object({ actorUserId: z.string(), businessId: z.string(), venueId: z.string() }), matches: z.array(matchSchema) });
export type RowMatchView = z.infer<typeof matchSchema>;

/** Suggestions per row id, or null when they can't be had right now: matching by hand still works. */
export async function loadMatches(scope: PilotScopeView, rows: MatchQuestion[]): Promise<Map<string, RowMatchView> | null> {
  try {
    // A POST that only reads. The limit covers the body too.
    const answer = await limitRead(async (signal) => {
      const response = await fetch(`/api/pilot/receiving/match${receivingScopeQuery(scope)}`, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows }), signal });
      return response.ok ? await response.json() as unknown : null;
    });
    const body = bodySchema.safeParse(answer);
    if (!body.success || body.data.scope.actorUserId !== scope.actorUserId || body.data.scope.businessId !== scope.businessId || body.data.scope.venueId !== scope.venueId) return null;
    const asked = new Set(rows.map((row) => row.id));
    return new Map(body.data.matches.filter((match) => asked.has(match.id)).map((match) => [match.id, match]));
  } catch { return null; }
}
