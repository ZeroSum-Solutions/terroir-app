import type { z } from "zod";

import { readOnList } from "@/adapters/pilot/list/catalog";
import { ListRefusal } from "@/adapters/pilot/list/rpc";
import { changeWineList, readWineList, type VenueRef } from "@/adapters/pilot/list/wine-list";
import { physicalContext } from "@/adapters/pilot/physical-api";
import { readMarginRows } from "@/adapters/pilot/pricing/margins";
import { readWinePrices, setWinePrices } from "@/adapters/pilot/pricing/prices";
import { readCostAccess } from "@/adapters/pilot/purchasing";
import { PurchasingReadError } from "@/adapters/pilot/purchasing/pages";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupUnavailable } from "@/adapters/pilot/setup/onboarding";
import { sameScope } from "@/domains/custody/contract";
import {
  LIST_REFUSALS, LIST_SEARCH_LIMIT, listChangeSchema, listPageSchema, listViewSchema, type ListPage, type ListRefusalCode,
} from "@/domains/pilot/list/contract";
import { marginsSchema, PRICE_READ_LIMIT, setPricesRequestSchema, type Margins, type PricesAnswer } from "@/domains/pilot/pricing/contract";
import { NO_STORE, PILOT_UUID, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";
import { PilotBodyError } from "@/lib/pilot/request-body";
import { noQuery, setupBody, setupErrorResponse, SetupInputError, setupRoute } from "../setup/setup-http";

/**
 * Handlers for the wine list and its prices, exported by the route files:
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
  if (error instanceof PurchasingReadError && error.code === "row_limit") return refusalResponse("LIST_MARGIN_LIMIT");
  if (error instanceof PurchasingReadError && error.code === "records_changed") return refusalResponse("LIST_MARGIN_MOVING");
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

function packageIdsOf(params: Map<string, string>): string[] {
  const ids = (params.get("packageIds") ?? "").split(",");
  if (ids.length > PRICE_READ_LIMIT || !ids.every((id) => PILOT_UUID.safeParse(id).success)) throw new SetupInputError();
  return ids.map((id) => id.toLowerCase());
}

/**
 * An answer with something only an owner may read (removed wines, planned prices, the newest price id) goes back only
 * while the caller is still an owner. Asked last, after the reads.
 */
async function stillOwner(client: ReceivingDb, venue: VenueRef): Promise<boolean> {
  return (await readWinePrices(client, venue, [])).canEdit;
}

const PAGE_ATTEMPTS = 3;

/**
 * One page and its prices. A wine that leaves the list between the two reads has no price in the second one, and would
 * say "No price yet": every listed row must still be on the list after the prices were read, or both are read again.
 * Removed wines come without prices, since one that is put back between the reads would have one: `pricesGet` gives them
 * to an owner who asks.
 */
async function readPricedPage(context: Context, page: Parameters<typeof readWineList>[2]): Promise<Pick<ListPage, "list" | "prices">> {
  const venue = venueOf(context);
  for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt += 1) {
    const list = await readWineList(context.client, venue, page), listed = page.view === "listed";
    const prices = await readWinePrices(context.client, venue, listed ? list.wines.map((wine) => wine.packageId) : []);
    if (!listed) return { list, prices };
    const still = new Set((await readOnList(context.client, venue, "approval_id", list.wines.map((wine) => wine.approvalId))).map((wine) => wine.approvalId));
    if (list.wines.every((wine) => still.has(wine.approvalId))) return { list, prices };
  }
  throw new SetupUnavailable(true);
}

export function listGet(request: Request): Promise<Response> {
  return readRoute<ListPage>(request, async (context) => {
    const params = query(request, ["view", "search", "after"]);
    const view = listViewSchema.safeParse(params.get("view") ?? "listed"), search = params.get("search") ?? "", after = params.get("after") ?? null;
    if (!view.success || search.length > LIST_SEARCH_LIMIT || (after !== null && !PILOT_UUID.safeParse(after).success)) throw new SetupInputError();
    const [{ list, prices }, canSeeMargin] = await Promise.all([
      readPricedPage(context, { view: view.data, search, after }),
      readCostAccess(context.client, context.scope),
    ]);
    return listPageSchema.parse({ accountId: context.actorUserId, businessName: context.context.businessName, venueName: context.context.venueName, canSeeMargin, list, prices });
  }, async (context, value) => !(value.list.canEdit || value.prices.canEdit) || stillOwner(context.client, venueOf(context)));
}

/**
 * `offList=yes` asks for wines off the list too: the price that would apply if the wine went back on now, which is not
 * always one that was charged. The database refuses it to anyone but an owner.
 */
export function pricesGet(request: Request): Promise<Response> {
  return readRoute<PricesAnswer>(request, async (context) => {
    const params = query(request, ["packageIds", "offList"]), offList = params.get("offList");
    if (offList !== undefined && offList !== "yes") throw new SetupInputError();
    return { accountId: context.actorUserId, ...await readWinePrices(context.client, venueOf(context), packageIdsOf(params), { offList: offList === "yes" }) };
  },
    async (context, value) => !value.canEdit || stillOwner(context.client, venueOf(context)));
}

/** No cost query is sent without view_cost, and the figures are dropped when that access ended during the read. */
export async function marginsGet(request: Request): Promise<Response> {
  return readRoute<Margins>(request, async (context) => {
    const packageIds = packageIdsOf(query(request, ["packageIds"]));
    const read = await readMarginRows(context.client, context.scope, () => readWinePrices(context.client, venueOf(context), packageIds));
    if (!read) throw new ListRefusal("LIST_COST_DENIED");
    return marginsSchema.parse({ version: 1, accountId: context.actorUserId, ...venueOf(context), ...read });
  }, (context) => readCostAccess(context.client, context.scope));
}

/** Refusals about who is asking. They say nothing about the list, so they need no second look at the caller. */
const ABOUT_THE_CALLER: ReadonlySet<ListRefusalCode> = new Set(["SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "SETUP_DENIED", "SETUP_NOT_OWNER", "LIST_DENIED", "LIST_OTHER_ACCOUNT"]);

/** Whether the caller may still get an owner's answer. No access at all is a no; a failed read is no answer and goes on as one. */
async function ownerNow(client: ReceivingDb, venue: VenueRef): Promise<boolean> {
  try {
    return await stillOwner(client, venue);
  } catch (error) {
    if (error instanceof ListRefusal) return false;
    throw error;
  }
}

/**
 * One change by the account the page was opened with. Another account signed in since then is refused before the
 * database is asked. A refusal is an answer: it goes back only after the session was checked again, like a saved change.
 * What was saved, and why something was not, is for an owner: someone who stopped being one meanwhile only learns which
 * of the two happened. An answer that changed nothing counts as nothing saved.
 */
async function writeRoute<B extends VenueRef & { accountId: string }, T extends object>(request: Request, schema: z.ZodType<B>, work: (client: ReceivingDb, body: B) => Promise<T>, changed: (answer: T) => boolean = () => true): Promise<Response> {
  if (!noQuery(request)) return setupErrorResponse(new SetupInputError());
  return setupRoute<{ value: T & { accountId: string } } | { refused: ListRefusalCode }>(async ({ client, userId }) => {
    const refuse = (error: unknown, code: ListRefusalCode) => { noteFailure(error); return { refused: code }; };
    let body: B;
    try {
      body = await setupBody(request, schema);
    } catch (error) {
      if (error instanceof PilotBodyError && error.reason === "too_large") return refuse(error, "SETUP_REQUEST_TOO_LARGE");
      throw error;
    }
    try {
      if (body.accountId !== userId) throw new ListRefusal("LIST_OTHER_ACCOUNT");
      const answer = await work(client, body);
      if (await ownerNow(client, body)) return { value: { ...answer, accountId: userId } };
      return { refused: changed(answer) ? "LIST_SAVED_ACCESS_ENDED" : "LIST_NOT_SAVED_ACCESS_ENDED" };
    } catch (error) {
      if (!(error instanceof ListRefusal)) throw error;
      return refuse(error, ABOUT_THE_CALLER.has(error.code) || await ownerNow(client, body) ? error.code : "LIST_NOT_SAVED_ACCESS_ENDED");
    }
  }, (answer) => "refused" in answer ? refusalResponse(answer.refused) : Response.json(answer.value, { headers: NO_STORE }));
}

export async function listPost(request: Request): Promise<Response> {
  return writeRoute(request, listChangeSchema, changeWineList);
}

export async function pricesPost(request: Request): Promise<Response> {
  return writeRoute(request, setPricesRequestSchema, setWinePrices, (answer) => answer.lines.some((line) => line.outcome === "saved"));
}
