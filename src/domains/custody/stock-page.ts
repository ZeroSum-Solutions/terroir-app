import { z } from "zod";
import { custodyId, custodyScopeSchema, parseContract, stateVersion, wholeMl } from "./contract";
import { placeNameLength } from "./place-name";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  constantTimeEqual,
  generateEphemeralCursorSecret,
  hmacSha256,
} from "./stock-cursor-hmac";
import { stockIdentitySchema } from "./stock-read";

export const STOCK_PAGE_DEFAULT_LIMIT = 25;
export const STOCK_PAGE_MAX_LIMIT = 100;

const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const STOCK_SUMMARY_KEY_RE = new RegExp(
  `^(?:1:${UUID_PATTERN}:${UUID_PATTERN}|2:${UUID_PATTERN}|3:${UUID_PATTERN}:${UUID_PATTERN}:(?:sealed|closed))$`,
);
const CURSOR_TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

let ephemeralCursorSecret: string | undefined;

export function resolveStockCursorSecret(): string {
  const envSecret = typeof process !== "undefined"
    ? (process.env.TERROIR_CURSOR_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.PILOT_STOCK_CURSOR_SECRET)
    : undefined;
  if (envSecret && envSecret.length > 0) return envSecret;
  ephemeralCursorSecret ??= generateEphemeralCursorSecret();
  return ephemeralCursorSecret;
}

export const stockSummaryKeySchema = z.string().regex(STOCK_SUMMARY_KEY_RE);
export const stockFingerprintSchema = z.string().min(1).max(64).regex(/^[0-9a-f]+$/i).transform((v) => v.toLowerCase());

export class StockCursorError extends Error {
  constructor(public readonly code: "cursor_malformed" | "cursor_invalid_signature" | "cursor_scope_mismatch") {
    super(code);
    this.name = "StockCursorError";
  }
}

const cursorPayloadSchema = z.strictObject({
  v: z.literal(1),
  businessId: custodyId,
  venueId: custodyId,
  lastKey: stockSummaryKeySchema,
  fingerprint: stockFingerprintSchema,
});

export type StockCursorPayload = Omit<z.infer<typeof cursorPayloadSchema>, "v">;
export type StockCursorScope = { businessId: string; venueId: string };

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function encodeStockCursor(payload: StockCursorPayload, secret?: string): string {
  const signingSecret = secret ?? resolveStockCursorSecret();
  if (signingSecret.length === 0) throw new StockCursorError("cursor_invalid_signature");
  const parsed = cursorPayloadSchema.parse({ v: 1, ...payload });
  const encoded = bytesToBase64Url(utf8Encoder.encode(JSON.stringify(parsed)));
  const sig = bytesToBase64Url(hmacSha256(utf8Encoder.encode(signingSecret), utf8Encoder.encode(encoded)));
  return `${encoded}.${sig}`;
}

export function decodeStockCursor(cursor: string, expectedScope: StockCursorScope, secret?: string): StockCursorPayload {
  const signingSecret = secret ?? resolveStockCursorSecret();
  if (signingSecret.length === 0) throw new StockCursorError("cursor_invalid_signature");
  const scope = z.strictObject({ businessId: custodyId, venueId: custodyId }).parse(expectedScope);
  if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 1024 || !CURSOR_TOKEN_RE.test(cursor)) {
    throw new StockCursorError("cursor_malformed");
  }
  const [payloadPart, sigPart] = cursor.split(".");
  const expectedSig = bytesToBase64Url(hmacSha256(utf8Encoder.encode(signingSecret), utf8Encoder.encode(payloadPart)));
  if (!constantTimeEqual(sigPart, expectedSig)) throw new StockCursorError("cursor_invalid_signature");
  const decodedBytes = base64UrlToBytes(payloadPart);
  if (!decodedBytes) throw new StockCursorError("cursor_malformed");
  let raw: unknown;
  try { raw = JSON.parse(utf8Decoder.decode(decodedBytes)); } catch { throw new StockCursorError("cursor_malformed"); }
  const parsed = cursorPayloadSchema.safeParse(raw);
  if (!parsed.success) throw new StockCursorError("cursor_malformed");
  if (parsed.data.businessId !== scope.businessId || parsed.data.venueId !== scope.venueId) {
    throw new StockCursorError("cursor_scope_mismatch");
  }
  return {
    businessId: parsed.data.businessId,
    venueId: parsed.data.venueId,
    lastKey: parsed.data.lastKey,
    fingerprint: parsed.data.fingerprint,
  };
}

const limitParamSchema = z.preprocess(
  (value) => (value === undefined || value === "" ? STOCK_PAGE_DEFAULT_LIMIT
    : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value),
  z.number().int().min(1).max(STOCK_PAGE_MAX_LIMIT),
);

export const pagedStockQuerySchema = z.strictObject({
  mode: z.literal("paged"),
  limit: limitParamSchema.default(STOCK_PAGE_DEFAULT_LIMIT),
  cursor: z.string().min(1).max(1024).optional(),
  query: z.string().trim().min(1).max(200).optional(),
  placeId: custodyId.optional(),
  expectedFingerprint: stockFingerprintSchema.optional(),
  packageId: custodyId.optional(),
  afterBottleId: custodyId.optional(),
}).superRefine((value, ctx) => {
  if (value.packageId !== undefined && (value.cursor !== undefined || value.expectedFingerprint !== undefined || value.query !== undefined)) {
    ctx.addIssue({ code: "custom", message: "Exact package detail cannot be combined with cursor, query, or expectedFingerprint." });
  }
  if (value.afterBottleId !== undefined && value.packageId === undefined) {
    ctx.addIssue({ code: "custom", message: "afterBottleId requires packageId." });
  }
});

export type PagedStockQuery = z.infer<typeof pagedStockQuerySchema>;

const SINGLE_KEYS = ["mode", "limit", "cursor", "query", "placeId", "expectedFingerprint", "packageId", "afterBottleId"] as const;

export function parsePagedStockSearchParams(params: URLSearchParams): { ok: true; data: PagedStockQuery } | { ok: false } {
  const input: Record<string, string | undefined> = {};
  for (const key of SINGLE_KEYS) {
    const all = params.getAll(key);
    if (all.length > 1) return { ok: false };
    if (all.length === 1) {
      if (key === "query" && all[0].trim() === "") continue;
      input[key] = all[0];
    }
  }
  const parsed = pagedStockQuerySchema.safeParse(input);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false };
}

export const pagedStockItemSchema = z.strictObject({
  key: stockSummaryKeySchema,
  kind: z.enum(["lot", "open", "group"]),
  lotId: custodyId,
  custodyLocationId: custodyId,
  locationLabel: placeNameLength,
  identity: stockIdentitySchema,
  status: z.enum(["sealed", "open", "closed"]),
  bottleCount: wholeMl,
  remainingMl: wholeMl.nullable(),
  capturedCapacityMl: wholeMl.min(1),
  representativeBottleId: custodyId.nullable(),
  isDisplayRepresentativeOnly: z.literal(true),
});

export const pagedStockResponseSchema = z.strictObject({
  mode: z.literal("paged"),
  actorUserId: custodyId,
  scope: custodyScopeSchema,
  context: z.strictObject({ businessName: z.string().min(1), venueName: z.string().min(1) }),
  fingerprint: stockFingerprintSchema,
  staleFingerprint: z.boolean(),
  items: z.array(pagedStockItemSchema).max(STOCK_PAGE_MAX_LIMIT),
  nextCursor: z.string().min(1).max(1024).nullable(),
  totalSummaryRows: z.number().int().min(0),
  asOf: z.string().datetime({ offset: true }),
}).superRefine((value, ctx) => {
  if (value.staleFingerprint && (value.items.length > 0 || value.nextCursor !== null)) {
    ctx.addIssue({ code: "custom", message: "Stale fingerprint response must not return items or nextCursor." });
  }
});

export const exactBottleItemSchema = z.strictObject({
  bottleId: custodyId,
  lotId: custodyId,
  custodyLocationId: custodyId,
  locationLabel: placeNameLength,
  status: z.enum(["sealed", "open", "closed"]),
  remainingMl: wholeMl,
  capturedCapacityMl: wholeMl.min(1),
  stateVersion,
  identity: stockIdentitySchema,
  isDisplayRepresentativeOnly: z.literal(false),
});

export const exactPackageBottlesResponseSchema = z.strictObject({
  mode: z.literal("paged"),
  detail: z.literal("exact-bottles"),
  actorUserId: custodyId,
  scope: custodyScopeSchema,
  packageId: custodyId,
  placeId: custodyId.nullable(),
  limit: z.number().int().min(1).max(STOCK_PAGE_MAX_LIMIT),
  hasMore: z.boolean(),
  nextAfterBottleId: custodyId.nullable(),
  bottles: z.array(exactBottleItemSchema).max(STOCK_PAGE_MAX_LIMIT),
  asOf: z.string().datetime({ offset: true }),
}).superRefine((value, ctx) => {
  if (value.hasMore && value.nextAfterBottleId === null) {
    ctx.addIssue({ code: "custom", message: "hasMore requires nextAfterBottleId." });
  }
  if (!value.hasMore && value.nextAfterBottleId !== null) {
    ctx.addIssue({ code: "custom", message: "nextAfterBottleId must be null when hasMore is false." });
  }
});

export type PagedStockItem = z.infer<typeof pagedStockItemSchema>;
export type PagedStockResponse = z.infer<typeof pagedStockResponseSchema>;
export type ExactBottleItem = z.infer<typeof exactBottleItemSchema>;
export type ExactPackageBottlesResponse = z.infer<typeof exactPackageBottlesResponseSchema>;

export function parsePagedStockResponse(value: unknown): PagedStockResponse {
  return parseContract(pagedStockResponseSchema, value);
}

export function parseExactPackageBottlesResponse(value: unknown): ExactPackageBottlesResponse {
  return parseContract(exactPackageBottlesResponseSchema, value);
}
