import { createClient } from "@/lib/supabase/server";
import { NO_STORE, PILOT_UUID, resolvePilotScope, pilotJson } from "@/lib/pilot/scope-context";
import { canReceiveCost, readCostRecord, writeCostRecord } from "@/adapters/pilot/receiving-cost";
import { currencyRefusalMessage } from "@/adapters/pilot/receiving-currency";
import { CURRENCY_REFUSAL_CODE } from "@/domains/pilot/receiving/currency-refusal";
import { costDraftWriteSchema } from "@/domains/pilot/receiving/cost-contract";
import { readPilotJson, pilotBodyResponse } from "@/lib/pilot/request-body";
import { isReceivingError } from "@/domains/pilot/receiving";
import { noteFailure } from "@/lib/observability/note-failure";

async function handle(request: Request, write: boolean): Promise<Response> {
  let currencyRefused: (() => Promise<string>) | null = null;
  try {
    const client = await createClient();
    const first = await resolvePilotScope(request, client);
    if (first.kind === "response") return first.response;
    const scope = { actorUserId: first.actorUserId, businessId: first.context.businessId, venueId: first.context.venueId };
    if (!await canReceiveCost(client, scope, first.actorId)) return pilotJson("Pilot access is not assigned.", 403);
    let value;
    if (write) {
      const command = costDraftWriteSchema.safeParse(await readPilotJson(request));
      if (!command.success || (command.data.action === "save" && JSON.stringify(command.data.draft.scope) !== JSON.stringify(scope))) return pilotJson("Check the receiving review.", 400);
      const sent = command.data.action === "prepare" ? command.data.submission.cost?.currency ?? null : null;
      currencyRefused = () => currencyRefusalMessage(client, scope, sent);
      value = await writeCostRecord(client, scope, command.data);
    } else {
      const ids = new URL(request.url).searchParams.getAll("id");
      if (ids.length > 1 || (ids.length === 1 && !PILOT_UUID.safeParse(ids[0]).success)) return pilotJson("Check the receiving review.", 400);
      value = await readCostRecord(client, scope, ids[0] ?? null);
    }
    // A capability/session change while the private RPC was in flight must not expose its result.
    const final = await resolvePilotScope(request, client);
    if (final.kind === "response") return final.response;
    if (final.actorUserId !== first.actorUserId || final.actorId !== first.actorId || final.context.businessId !== scope.businessId
      || final.context.venueId !== scope.venueId || !await canReceiveCost(client, scope, final.actorId)) return pilotJson("Pilot access is not assigned.", 403);
    return Response.json({ scope, record: value }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    const body = pilotBodyResponse(error); if (body) return body;
    if (isReceivingError(error)) {
      if (error.code === "STOCK_CURRENCY_MISMATCH" && currencyRefused) return Response.json({ code: CURRENCY_REFUSAL_CODE, message: await currencyRefused() }, { status: 400, headers: NO_STORE });
      if (error.code === "STOCK_PERMISSION_DENIED") return pilotJson("Pilot access is not assigned.", 403);
      if (error.code === "STOCK_OPERATION_CONFLICT") return pilotJson("The saved receiving review changed. Reload it before continuing.", 409);
      if (error.code === "STOCK_COMMAND_INVALID") return pilotJson("Check the receiving review.", 400);
    }
    return pilotJson("Pilot data is temporarily unavailable.", 503);
  }
}
export function GET(request: Request) { return handle(request, false); }
export function POST(request: Request) { return handle(request, true); }
