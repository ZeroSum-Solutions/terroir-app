import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import {
  parseExactPackageBottlesResponse,
  parsePagedStockResponse,
  type ExactPackageBottlesResponse,
  type PagedStockResponse,
} from "@/domains/custody/stock-page";
import { readFetch } from "@/lib/pilot/read-fetch";

export type PagedStockLoad =
  | { kind: "loaded"; data: PagedStockResponse }
  | { kind: "signed-out" | "denied" | "unavailable" };

export type ExactBottlesLoad =
  | { kind: "loaded"; data: ExactPackageBottlesResponse }
  | { kind: "signed-out" | "denied" | "unavailable" };

export async function fetchPagedStock(params: {
  actorUserId: string;
  scope: CustodyScope;
  limit: number;
  cursor: string | null;
  query: string;
  placeId?: string;
  expectedFingerprint: string | null;
  signal?: AbortSignal;
}): Promise<PagedStockLoad> {
  const search = new URLSearchParams({
    businessId: params.scope.tenantId,
    venueId: params.scope.venueId,
    mode: "paged",
    limit: String(params.limit),
  });
  if (params.cursor) search.set("cursor", params.cursor);
  if (params.query.trim()) search.set("query", params.query.trim());
  if (params.placeId) search.set("placeId", params.placeId);
  if (params.expectedFingerprint) search.set("expectedFingerprint", params.expectedFingerprint);

  try {
    const response = await readFetch(`/api/pilot/stock?${search.toString()}`, {
      cache: "no-store",
      signal: params.signal,
    });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403) return { kind: "denied" };
    if (!response.ok) return { kind: "unavailable" };
    const data = parsePagedStockResponse(await response.json());
    if (data.actorUserId !== params.actorUserId || !sameScope(data.scope, params.scope)) {
      return { kind: "unavailable" };
    }
    return { kind: "loaded", data };
  } catch {
    return { kind: "unavailable" };
  }
}

export async function fetchExactPackageBottles(params: {
  actorUserId: string;
  scope: CustodyScope;
  packageId: string;
  placeId?: string;
  limit?: number;
  afterBottleId?: string;
  signal?: AbortSignal;
}): Promise<ExactBottlesLoad> {
  const search = new URLSearchParams({
    businessId: params.scope.tenantId,
    venueId: params.scope.venueId,
    mode: "paged",
    packageId: params.packageId,
    limit: String(params.limit ?? 25),
  });
  if (params.placeId) search.set("placeId", params.placeId);
  if (params.afterBottleId) search.set("afterBottleId", params.afterBottleId);

  try {
    const response = await readFetch(`/api/pilot/stock?${search.toString()}`, {
      cache: "no-store",
      signal: params.signal,
    });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 403) return { kind: "denied" };
    if (!response.ok) return { kind: "unavailable" };
    const data = parseExactPackageBottlesResponse(await response.json());
    if (
      data.actorUserId !== params.actorUserId
      || !sameScope(data.scope, params.scope)
      || data.packageId !== params.packageId
    ) {
      return { kind: "unavailable" };
    }
    return { kind: "loaded", data };
  } catch {
    return { kind: "unavailable" };
  }
}
