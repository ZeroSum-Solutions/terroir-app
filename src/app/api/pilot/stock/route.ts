import { physicalContext } from "@/adapters/pilot/physical-api";
import { markCountedToZero } from "@/adapters/pilot/counted-to-zero";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import { readExactPackageBottles, readPagedStockSummary } from "@/adapters/pilot/stock-query";
import { custodyId, sameScope } from "@/domains/custody/contract";
import {
  decodeStockCursor,
  exactPackageBottlesResponseSchema,
  pagedStockResponseSchema,
  parsePagedStockSearchParams,
  resolveStockCursorSecret,
  StockCursorError,
} from "@/domains/custody/stock-page";
import { FINISHED_BOTTLES_MAX, STOCK_TOO_LARGE_MESSAGE, StockTooLargeError, stockWorkspaceSchema } from "@/domains/custody/stock-read";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

async function confirmFinalAuthority(
  request: Request,
  context: Extract<Awaited<ReturnType<typeof physicalContext>>, { kind: "resolved" }>,
): Promise<Response | null> {
  const final = await resolvePilotScope(request, context.client);
  if (final.kind === "response") return final.response;
  const currentScope = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
  if (final.actorUserId !== context.actorUserId || !sameScope(currentScope, context.scope)) {
    return pilotJson("Venue access changed. Request stock again.", 403);
  }
  return null;
}

/** `bottleId`, repeated: finished bottles the screen still refers to. Null when the list is not usable. */
export function parseFinishedBottleIds(searchParams: URLSearchParams): string[] | null {
  const parsed = custodyId.array().max(FINISHED_BOTTLES_MAX).safeParse(searchParams.getAll("bottleId"));
  return parsed.success ? [...new Set(parsed.data)] : null;
}

export async function GET(request: Request) {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;

    const searchParams = new URL(request.url).searchParams;
    const modes = searchParams.getAll("mode");
    if (modes.length === 0) {
      const finishedIds = parseFinishedBottleIds(searchParams);
      if (!finishedIds) return pilotJson("Choose a valid stock request.", 400);
      let stock;
      try {
        stock = finishedIds.length === 0 ? await readPhysicalStock(context.client, context.scope)
          : await readPhysicalStock(context.client, context.scope, undefined, finishedIds);
      } catch (error) {
        if (!(error instanceof StockTooLargeError)) throw error;
        const denied = await confirmFinalAuthority(request, context);
        if (denied) return denied;
        return Response.json({ code: "stock_too_large", message: STOCK_TOO_LARGE_MESSAGE, actorUserId: context.actorUserId, scope: context.scope },
          { status: 413, headers: NO_STORE });
      }
      const body = stockWorkspaceSchema.parse({
        ...stock,
        lots: await markCountedToZero(context.client, context.scope, stock.lots),
        scope: context.scope,
        actorUserId: context.actorUserId,
        context: { businessName: context.context.businessName, venueName: context.context.venueName },
      });
      const denied = await confirmFinalAuthority(request, context);
      if (denied) return denied;
      return Response.json(body, { headers: NO_STORE });
    }

    if (modes.length > 1 || modes[0] !== "paged") {
      return pilotJson("Choose a valid stock request.", 400);
    }

    const parsed = parsePagedStockSearchParams(searchParams);
    if (!parsed.ok) return pilotJson("Choose a valid stock page request.", 400);
    const query = parsed.data;
    const cursorSecret = resolveStockCursorSecret();

    if (query.packageId !== undefined) {
      const exact = await readExactPackageBottles(context.client, context.scope, query.packageId, query.limit, {
        placeId: query.placeId,
        afterBottleId: query.afterBottleId,
      });
      const body = exactPackageBottlesResponseSchema.parse({
        mode: "paged",
        detail: "exact-bottles",
        actorUserId: context.actorUserId,
        scope: context.scope,
        ...exact,
      });
      const denied = await confirmFinalAuthority(request, context);
      if (denied) return denied;
      return Response.json(body, { headers: NO_STORE });
    }

    let decodedCursor;
    if (query.cursor !== undefined) {
      try {
        decodedCursor = decodeStockCursor(
          query.cursor,
          { businessId: context.scope.tenantId, venueId: context.scope.venueId },
          cursorSecret,
        );
      } catch (error) {
        if (error instanceof StockCursorError) return pilotJson("Choose a valid stock page cursor.", 400);
        throw error;
      }
      if (query.expectedFingerprint !== undefined && query.expectedFingerprint !== decodedCursor.fingerprint) {
        return pilotJson("Choose a valid stock page cursor.", 400);
      }
    }

    const page = await readPagedStockSummary(context.client, context.scope, {
      limit: query.limit,
      decodedCursor,
      query: query.query,
      placeId: query.placeId,
      expectedFingerprint: query.expectedFingerprint,
      cursorSecret,
    });
    const body = pagedStockResponseSchema.parse({
      mode: "paged",
      actorUserId: context.actorUserId,
      scope: context.scope,
      context: { businessName: context.context.businessName, venueName: context.context.venueName },
      fingerprint: page.fingerprint,
      staleFingerprint: page.staleFingerprint,
      items: page.items,
      nextCursor: page.nextCursor,
      totalSummaryRows: page.totalSummaryRows,
      asOf: page.asOf,
    });
    const denied = await confirmFinalAuthority(request, context);
    if (denied) return denied;
    return Response.json(body, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("Stock is temporarily unavailable.", 503);
  }
}
