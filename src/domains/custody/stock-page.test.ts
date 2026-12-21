// @vitest-environment node
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decodeStockCursor,
  encodeStockCursor,
  exactPackageBottlesResponseSchema,
  pagedStockQuerySchema,
  pagedStockResponseSchema,
  parseExactPackageBottlesResponse,
  parsePagedStockResponse,
  parsePagedStockSearchParams,
  resolveStockCursorSecret,
  STOCK_PAGE_DEFAULT_LIMIT,
  StockCursorError,
} from "./stock-page";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BUSINESS_A = ID(1);
const VENUE_A = ID(2);
const BUSINESS_B = ID(3);
const VENUE_B = ID(4);
const LOT_1 = ID(10);
const ACCOUNT_1 = ID(11);
const BOTTLE_1 = ID(12);
const PLACE_1 = ID(13);
const WINE_1 = ID(14);
const PACKAGE_1 = ID(15);
const ACTOR_1 = ID(16);
const USER_1 = ID(17);
const FP_1 = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

describe("stock-page cursor encode/decode", () => {
  it("round-trips a signed base64url scope-bound cursor for all 0174 key kinds", () => {
    const keys = [
      `1:${LOT_1}:${ACCOUNT_1}`,
      `2:${BOTTLE_1}`,
      `3:${LOT_1}:${PLACE_1}:sealed`,
      `3:${LOT_1}:${PLACE_1}:closed`,
    ];
    for (const lastKey of keys) {
      const token = encodeStockCursor({ businessId: BUSINESS_A.toUpperCase(), venueId: VENUE_A, lastKey, fingerprint: FP_1.toUpperCase() });
      expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      const decoded = decodeStockCursor(token, { businessId: BUSINESS_A, venueId: VENUE_A });
      expect(decoded).toEqual({ businessId: BUSINESS_A, venueId: VENUE_A, lastKey, fingerprint: FP_1 });
    }
  });

  it("produces an HMAC-SHA-256 signature matching node:crypto bit-for-bit", () => {
    const secret = "test-signing-key-longer-than-64-bytes-".repeat(3);
    const token = encodeStockCursor({ businessId: BUSINESS_A, venueId: VENUE_A, lastKey: `2:${BOTTLE_1}`, fingerprint: FP_1 }, secret);
    const [payloadPart, sigPart] = token.split(".");
    const expected = createHmac("sha256", secret).update(payloadPart).digest("base64url");
    expect(sigPart).toBe(expected);
  });

  it("fails closed on cross-scope cursors (different venue or business)", () => {
    const token = encodeStockCursor({ businessId: BUSINESS_A, venueId: VENUE_A, lastKey: `2:${BOTTLE_1}`, fingerprint: FP_1 });
    expect(() => decodeStockCursor(token, { businessId: BUSINESS_A, venueId: VENUE_B })).toThrow(StockCursorError);
    expect(() => decodeStockCursor(token, { businessId: BUSINESS_B, venueId: VENUE_A })).toThrow(StockCursorError);
    try {
      decodeStockCursor(token, { businessId: BUSINESS_A, venueId: VENUE_B });
    } catch (err) {
      expect(err).toBeInstanceOf(StockCursorError);
      expect((err as StockCursorError).code).toBe("cursor_scope_mismatch");
    }
  });

  it("fails closed on tampered payload, wrong secret, or malformed cursor strings", () => {
    const token = encodeStockCursor({ businessId: BUSINESS_A, venueId: VENUE_A, lastKey: `2:${BOTTLE_1}`, fingerprint: FP_1 }, "secret-a");
    const [payload, sig] = token.split(".");
    const flipped = `${payload.slice(0, -1)}${payload.endsWith("A") ? "B" : "A"}.${sig}`;
    const tamperedSig = `${payload}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;

    for (const bad of ["", "not-a-cursor", "a.b.c", "===.===", flipped, tamperedSig, "a".repeat(1025)]) {
      expect(() => decodeStockCursor(bad, { businessId: BUSINESS_A, venueId: VENUE_A }, "secret-a")).toThrow(StockCursorError);
    }
    expect(() => decodeStockCursor(token, { businessId: BUSINESS_A, venueId: VENUE_A }, "secret-b")).toThrow(StockCursorError);
  });

  it("rejects cursors signed with known static strings when using the default process secret", () => {
    const knownStaticSecrets = ["terroir:pilot-stock-cursor:v1", "secret", "default-cursor-secret"];
    for (const staticSecret of knownStaticSecrets) {
      const forged = encodeStockCursor(
        { businessId: BUSINESS_A, venueId: VENUE_A, lastKey: `2:${BOTTLE_1}`, fingerprint: FP_1 },
        staticSecret,
      );
      let caught: unknown;
      try {
        decodeStockCursor(forged, { businessId: BUSINESS_A, venueId: VENUE_A });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(StockCursorError);
      expect((caught as StockCursorError).code).toBe("cursor_invalid_signature");
    }
    expect(resolveStockCursorSecret().length).toBeGreaterThanOrEqual(32);
  });
});

describe("stock-page query schemas", () => {
  it("applies default limit 25 and parses valid query parameters", () => {
    const parsed = parsePagedStockSearchParams(new URLSearchParams({ mode: "paged" }));
    expect(parsed).toEqual({ ok: true, data: { mode: "paged", limit: STOCK_PAGE_DEFAULT_LIMIT } });

    const withAll = parsePagedStockSearchParams(new URLSearchParams({
      mode: "paged",
      limit: "50",
      query: "  Margaux  ",
      placeId: PLACE_1.toUpperCase(),
      expectedFingerprint: FP_1.toUpperCase(),
    }));
    expect(withAll).toEqual({
      ok: true,
      data: { mode: "paged", limit: 50, query: "Margaux", placeId: PLACE_1, expectedFingerprint: FP_1 },
    });
  });

  it("rejects out-of-range limits, non-numeric limits, duplicate params, and mixed packageId params", () => {
    expect(pagedStockQuerySchema.safeParse({ mode: "paged", limit: 0 }).success).toBe(false);
    expect(pagedStockQuerySchema.safeParse({ mode: "paged", limit: 101 }).success).toBe(false);
    expect(parsePagedStockSearchParams(new URLSearchParams({ mode: "paged", limit: "10abc" })).ok).toBe(false);
    expect(parsePagedStockSearchParams(new URLSearchParams({ mode: "paged", placeId: "not-a-uuid" })).ok).toBe(false);
    expect(parsePagedStockSearchParams(new URLSearchParams([["mode", "paged"], ["limit", "10"], ["limit", "20"]])).ok).toBe(false);
    expect(parsePagedStockSearchParams(new URLSearchParams({ mode: "paged", packageId: PACKAGE_1, query: "abc" })).ok).toBe(false);
    expect(parsePagedStockSearchParams(new URLSearchParams({ mode: "paged", afterBottleId: BOTTLE_1 })).ok).toBe(false);
    expect(parsePagedStockSearchParams(new URLSearchParams({ mode: "paged", packageId: PACKAGE_1, limit: "20" })).ok).toBe(true);
    expect(parsePagedStockSearchParams(new URLSearchParams({ mode: "paged", packageId: PACKAGE_1, afterBottleId: BOTTLE_1, limit: "25" }))).toEqual({
      ok: true,
      data: { mode: "paged", packageId: PACKAGE_1, afterBottleId: BOTTLE_1, limit: 25 },
    });
  });
});

describe("stock-page response schemas", () => {
  const identity = {
    wineId: WINE_1,
    packageId: PACKAGE_1,
    producerName: "Domaine Test",
    wineName: "Reserve",
    vintageKind: "year" as const,
    vintageYear: 2020,
    volumeMl: 750,
  };
  const scope = { actorId: ACTOR_1, tenantId: BUSINESS_A, venueId: VENUE_A };
  const baseResponse = {
    mode: "paged" as const,
    actorUserId: USER_1,
    scope,
    context: { businessName: "Cellar Co", venueName: "Main" },
    fingerprint: FP_1,
    staleFingerprint: false,
    items: [{
      key: `3:${LOT_1}:${PLACE_1}:sealed`,
      kind: "group" as const,
      lotId: LOT_1,
      custodyLocationId: PLACE_1,
      locationLabel: "Rack 1",
      identity,
      status: "sealed" as const,
      bottleCount: 24,
      remainingMl: 750,
      capturedCapacityMl: 750,
      representativeBottleId: BOTTLE_1,
      isDisplayRepresentativeOnly: true as const,
    }],
    nextCursor: "abc.def",
    totalSummaryRows: 12_500,
    asOf: "2026-10-16T12:00:00.000Z",
  };

  it("accepts valid paged stock responses with display-only representatives and >10,000 summary rows", () => {
    expect(parsePagedStockResponse(baseResponse).totalSummaryRows).toBe(12_500);
    expect(pagedStockResponseSchema.safeParse({
      ...baseResponse,
      items: [{ ...baseResponse.items[0], isDisplayRepresentativeOnly: false }],
    }).success).toBe(false);
  });

  it("requires staleFingerprint responses to omit items and nextCursor", () => {
    expect(pagedStockResponseSchema.safeParse({ ...baseResponse, staleFingerprint: true, items: [], nextCursor: null }).success).toBe(true);
    expect(pagedStockResponseSchema.safeParse({ ...baseResponse, staleFingerprint: true }).success).toBe(false);
  });

  it("accepts valid exact package bottle responses", () => {
    const exact = {
      mode: "paged" as const,
      detail: "exact-bottles" as const,
      actorUserId: USER_1,
      scope,
      packageId: PACKAGE_1,
      placeId: PLACE_1,
      limit: 25,
      hasMore: false,
      nextAfterBottleId: null,
      bottles: [{
        bottleId: BOTTLE_1,
        lotId: LOT_1,
        custodyLocationId: PLACE_1,
        locationLabel: "Rack 1",
        status: "sealed" as const,
        remainingMl: 750,
        capturedCapacityMl: 750,
        stateVersion: 1,
        identity,
        isDisplayRepresentativeOnly: false as const,
      }],
      asOf: "2026-10-16T12:00:00.000Z",
    };
    expect(parseExactPackageBottlesResponse(exact).bottles[0].bottleId).toBe(BOTTLE_1);
    expect(exactPackageBottlesResponseSchema.safeParse({ ...exact, hasMore: true, nextAfterBottleId: BOTTLE_1 }).success).toBe(true);
    expect(exactPackageBottlesResponseSchema.safeParse({ ...exact, hasMore: true, nextAfterBottleId: null }).success).toBe(false);
    expect(exactPackageBottlesResponseSchema.safeParse({ ...exact, hasMore: false, nextAfterBottleId: BOTTLE_1 }).success).toBe(false);
    expect(exactPackageBottlesResponseSchema.safeParse({
      ...exact,
      bottles: [{ ...exact.bottles[0], isDisplayRepresentativeOnly: true }],
    }).success).toBe(false);
  });
});
