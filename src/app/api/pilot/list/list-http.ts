import { ListRefusal } from "@/adapters/pilot/list/rpc";
import { changeWineList, readWineList, type VenueRef } from "@/adapters/pilot/list/wine-list";
import { physicalContext } from "@/adapters/pilot/physical-api";
import { marginRows, readLatestCosts } from "@/adapters/pilot/pricing/margins";
import { readWinePrices, setWinePrices } from "@/adapters/pilot/pricing/prices";
import { readCostAccess } from "@/adapters/pilot/purchasing";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { sameScope } from "@/domains/custody/contract";
import {
  LIST_REFUSALS, LIST_SEARCH_LIMIT, listChangeSchema, listPageSchema, listViewSchema, type ListPage, type ListRefusalCode,
} from "@/domains/pilot/list/contract";
import { marginsSchema, PRICE_READ_LIMIT, setPricesRequestSchema, type Margins, type WinePrices } from "@/domains/pilot/pricing/contract";
import { NO_STORE, PILOT_UUID, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";
import { noQuery, setupBody, setupErrorResponse, SetupInputError, setupRoute } from "../setup/setup-http";

/**
 * Handlers for the wine list and its prices. The route files that export them, the route policy and the inventories
 * belong to the integrator.
 *   /api/pilot/list          GET listGet      POST listPost
 *   /api/pilot/list/prices   GET pricesGet    POST pricesPost
 *   /api/pilot/list/margins  GET marginsGet
 * The database decides who may do what; these only carry the answer.
 */
type Context = Extract<Awaited<ReturnType<typeof physicalContext>>, { kind: "resolved" }>;

function refusalResponse(code: ListRefusalCode): Response {
  return Response.json({ code, message: LIST_REFUSALS[code].message }, { status: LIST_REFUSALS[code].status, headers: NO_STORE });
}

function failure(error: unknown): Response {
  if (error instanceof SetupInputError) return refusalResponse("SETUP_REQUEST_INVALID");
  noteFailure(error);
  if (error instanceof ListRefusal) return refusalResponse(error.code);
  return pilotJson("The wine list is unavailable right now. Try again in a moment.", 503);
}

/** Reads one venue with the caller's own session; the scope is resolved again before anything is answered. */
async function readRoute<T>(request: Request, work: (context: Context) => Promise<T>, stillAllowed?: (context: Context, value: T) => Promise<boolean>): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const value = await work(context);
    const final = await resolvePilotScope(request, context.client);
    if (final.kind === "response") return final.response;
    const current = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
    if (final.actorUserId !== context.actorUserId || !sameScope(current, context.scope)
      || (stillAllowed && !await stillAllowed(context, value))) return pilotJson("Your access changed. Open the wine list again.", 403);
    return Response.json(value, { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

const venueOf = (context: Context): VenueRef => ({ businessId: context.scope.tenantId, venueId: context.scope.venueId });

/** Exactly the named keys, each at most once; anything else is refused before a read. */
function query(request: Request, keys: readonly string[]): Map<string, string> {
  const params = new URL(request.url).searchParams, values = new Map<string, string>();
  for (const [key, value] of params) {
    if (key === "businessId" || key === "venueId") continue;
    if (!keys.includes(key) || values.has(key)) throw new SetupInputError();
    values.set(key, value);
  }
  return values;
}

function packageIdsOf(request: Request): string[] {
  const ids = (query(request, ["packageIds"]).get("packageIds") ?? "").split(",");
  if (ids.length > PRICE_READ_LIMIT || !ids.every((id) => PILOT_UUID.safeParse(id).success)) throw new SetupInputError();
  return ids.map((id) => id.toLowerCase());
}

export function listGet(request: Request): Promise<Response> {
  return readRoute<ListPage>(request, async (context) => {
    const params = query(request, ["view", "search", "after"]);
    const view = listViewSchema.safeParse(params.get("view") ?? "listed"), search = params.get("search") ?? "", after = params.get("after") ?? null;
    if (!view.success || search.length > LIST_SEARCH_LIMIT || (after !== null && !PILOT_UUID.safeParse(after).success)) throw new SetupInputError();
    const list = await readWineList(context.client, venueOf(context), { view: view.data, search, after });
    const [prices, canSeeMargin] = await Promise.all([
      readWinePrices(context.client, venueOf(context), list.wines.map((wine) => wine.packageId)),
      readCostAccess(context.client, context.scope),
    ]);
    return listPageSchema.parse({ accountId: context.actorUserId, businessName: context.context.businessName, venueName: context.context.venueName, canSeeMargin, list, prices });
  });
}

export function pricesGet(request: Request): Promise<Response> {
  return readRoute<WinePrices>(request, (context) => readWinePrices(context.client, venueOf(context), packageIdsOf(request)));
}

/** No cost query is sent without view_cost, and the figures are dropped when that access ended during the read. */
export async function marginsGet(request: Request): Promise<Response> {
  return readRoute<Margins>(request, async (context) => {
    const packageIds = packageIdsOf(request);
    if (!await readCostAccess(context.client, context.scope)) throw new ListRefusal("LIST_COST_DENIED");
    const prices = await readWinePrices(context.client, venueOf(context), packageIds);
    const costs = await readLatestCosts(context.client, context.scope);
    return marginsSchema.parse({ version: 1, ...venueOf(context), readAt: prices.readAt, rows: marginRows(prices, costs) });
  }, (context) => readCostAccess(context.client, context.scope));
}

/** A refusal is an answer: it goes back only after the session was checked again, like a saved change. */
async function writeRoute<T>(work: (client: ReceivingDb) => Promise<T>): Promise<Response> {
  return setupRoute<{ value: T } | { refused: ListRefusalCode }>(async ({ client }) => {
    try {
      return { value: await work(client) };
    } catch (error) {
      if (!(error instanceof ListRefusal)) throw error;
      noteFailure(error);
      return { refused: error.code };
    }
  }, (answer) => "refused" in answer ? refusalResponse(answer.refused) : Response.json(answer.value, { headers: NO_STORE }));
}

export async function listPost(request: Request): Promise<Response> {
  if (!noQuery(request)) return setupErrorResponse(new SetupInputError());
  return writeRoute(async (client) => changeWineList(client, await setupBody(request, listChangeSchema)));
}

export async function pricesPost(request: Request): Promise<Response> {
  if (!noQuery(request)) return setupErrorResponse(new SetupInputError());
  return writeRoute(async (client) => setWinePrices(client, await setupBody(request, setPricesRequestSchema)));
}
