import { readStockLevels, saveStockLevel, StockLevelRefusal } from "@/adapters/pilot/stock-levels/stock-levels";
import { saveStockLevelRequestSchema, STOCK_LEVEL_REFUSALS } from "@/domains/pilot/stock-levels/contract";
import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE, PILOT_UUID, pilotJson } from "@/lib/pilot/scope-context";

import { noQuery, setupBody, setupRoute } from "../../setup/setup-http";

type Session = Parameters<Parameters<typeof setupRoute>[0]>[0];
type Answer = { kind: "value"; value: object } | { kind: "refused"; refusal: StockLevelRefusal };

/** One business, one venue and at most one wine; the database decides whether the caller may see them. */
function askedFor(request: Request): { businessId: string; venueId: string; packageId: string | null } | null {
  const params = new URL(request.url).searchParams, wine = params.get("packageId");
  const businessId = PILOT_UUID.safeParse(params.get("businessId")), venueId = PILOT_UUID.safeParse(params.get("venueId"));
  const packageId = PILOT_UUID.nullable().safeParse(wine);
  if (params.size !== (wine === null ? 2 : 3) || !businessId.success || !venueId.success || !packageId.success) return null;
  return { businessId: businessId.data.toLowerCase(), venueId: venueId.data.toLowerCase(), packageId: packageId.data?.toLowerCase() ?? null };
}

const NOT_VISIBLE = "You can't see this venue's stock levels. Ask the restaurant's owner for access.";

/** Turns this contract's refusals into answers. Every other failure keeps setupRoute's own answers. */
function levelsRoute(work: (session: Session) => Promise<object>, denied?: string): Promise<Response> {
  return setupRoute<Answer>(async (session) => {
    try {
      return { kind: "value", value: await work(session) };
    } catch (error) {
      if (error instanceof StockLevelRefusal) return { kind: "refused", refusal: error };
      throw error;
    }
  }, (answer) => {
    if (answer.kind === "value") return Response.json(answer.value, { headers: NO_STORE });
    noteFailure(answer.refusal);
    const { code } = answer.refusal, { status, message } = STOCK_LEVEL_REFUSALS[code];
    return Response.json({ code, message: status === 403 && denied ? denied : message }, { status, headers: NO_STORE });
  });
}

/** The levels of one venue, or of one wine there, for any member who can see its wines. */
export async function GET(request: Request): Promise<Response> {
  const asked = askedFor(request);
  if (!asked) return pilotJson("Check the details and try again.", 400);
  return levelsRoute(async ({ client, userId }) => ({ ...await readStockLevels(client, asked, asked.packageId), accountId: userId }), NOT_VISIBLE);
}

/** Saves the one level an owner or manager pressed Save for. */
export async function POST(request: Request): Promise<Response> {
  if (!noQuery(request)) return pilotJson("Check the details and try again.", 400);
  return levelsRoute(async ({ client }) => saveStockLevel(client, await setupBody(request, saveStockLevelRequestSchema)));
}
