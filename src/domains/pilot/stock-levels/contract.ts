import { z } from "zod";

import { custodyId } from "@/domains/custody/contract";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";

/**
 * Stock levels (migration 0183): how many sealed packages of one wine a venue wants to keep at least. A level is
 * advice: nothing that reads one may create an order, a receipt or a proposal. Null means no level, never zero.
 */
export const MAX_STOCK_LEVEL = 9999;

/** Read in either case and always given in lower case, as the database answers, so two spellings of one id are equal. */
const UUID = custodyId;
const versionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const minPackagesSchema = z.number().int().min(1).max(MAX_STOCK_LEVEL).nullable();

export const packageKindSchema = z.enum(["bottle", "can", "bag_in_box", "keg"]);
export type PackageKind = z.infer<typeof packageKindSchema>;

export const stockLevelSchema = z.object({
  packageId: UUID,
  producerName: z.string(), wineName: z.string(),
  vintageKind: z.enum(["unknown", "non_vintage", "year"]), vintageYear: z.number().int().nullable(),
  packageKind: packageKindSchema, volumeMl: z.number().int().positive(),
  minPackages: minPackagesSchema,
  /** 0 when this wine never had a level. Clearing keeps the count going. */
  levelVersion: versionSchema,
}).strict();
export type StockLevel = z.infer<typeof stockLevelSchema>;

export const stockLevelsSchema = z.object({
  version: z.literal(1), businessId: UUID, venueId: UUID,
  /** Whether this person may set levels here: owners and managers. */
  canEdit: z.boolean(),
  levels: z.array(stockLevelSchema),
}).strict();
export type StockLevels = z.infer<typeof stockLevelsSchema>;
/** The levels as the route answers them, with the verified account they were read for. */
export const stockLevelsViewSchema = stockLevelsSchema.extend({ accountId: UUID }).strict();
export type StockLevelsView = z.infer<typeof stockLevelsViewSchema>;

export const saveStockLevelRequestSchema = z.object({
  requestKey: UUID, businessId: UUID, venueId: UUID, packageId: UUID,
  /** The version the person was looking at: 0 when the wine had no level yet. */
  expectedVersion: versionSchema,
  /** Null clears the level. It must be sent: a missing number is not a clear. */
  minPackages: minPackagesSchema,
}).strict();
export type SaveStockLevelRequest = z.infer<typeof saveStockLevelRequestSchema>;

export const saveStockLevelResultSchema = z.object({
  version: z.literal(1), kind: z.literal("stock_level"), businessId: UUID, venueId: UUID, packageId: UUID,
  levelVersion: versionSchema, minPackages: minPackagesSchema,
  outcome: z.enum(["saved", "unchanged"]), replayed: z.boolean(),
}).strict();
export type SaveStockLevelResult = z.infer<typeof saveStockLevelResultSchema>;

/** Whether an answer is the answer to this save: the same wine at the same venue, the number sent, and the version that follows. */
export function answersStockLevelSave(sent: SaveStockLevelRequest, answer: SaveStockLevelResult): boolean {
  const same = (["businessId", "venueId", "packageId"] as const).every((name) => sent[name].toLowerCase() === answer[name]);
  return same && answer.minPackages === sent.minPackages && answer.levelVersion === sent.expectedVersion + (answer.outcome === "saved" ? 1 : 0);
}

const NOT_ALLOWED = { status: 403, message: "Only an owner or manager of this venue can set this. Nothing was saved." } as const;

/** Every refusal the two functions raise, with the status and the plain message a route answers. */
export const STOCK_LEVEL_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: SETUP_REFUSALS.SETUP_ACTOR_DISABLED,
  SETUP_DENIED: NOT_ALLOWED,
  SETUP_REQUEST_INVALID: SETUP_REFUSALS.SETUP_REQUEST_INVALID,
  SETUP_KEY_CONFLICT: SETUP_REFUSALS.SETUP_KEY_CONFLICT,
  STOCK_LEVEL_DENIED: NOT_ALLOWED,
  STOCK_LEVEL_NOT_LISTED: { status: 409, message: "This wine isn't on this venue's list now, so its level can't change. Nothing was saved." },
  STOCK_LEVEL_STALE: { status: 409, message: "Someone changed this after you opened it. Nothing was saved." },
} as const satisfies Record<string, { status: number; message: string }>;
export type StockLevelRefusalCode = keyof typeof STOCK_LEVEL_REFUSALS;
export function isStockLevelRefusal(code: string): code is StockLevelRefusalCode {
  return Object.hasOwn(STOCK_LEVEL_REFUSALS, code);
}

const PACKAGE_WORDS: Record<PackageKind, readonly [one: string, many: string]> = {
  bottle: ["bottle", "bottles"], can: ["can", "cans"], bag_in_box: ["box", "boxes"], keg: ["keg", "kegs"],
};
/** "1 sealed bottle", "6 sealed kegs". */
export function sealedWords(count: number, kind: PackageKind): string {
  return `${count.toLocaleString("en-US")} sealed ${PACKAGE_WORDS[kind][count === 1 ? 0 : 1]}`;
}

/** What someone typed: a level, null for an empty field, or undefined when it is not a level. */
export function parseLevel(text: string): number | null | undefined {
  const typed = text.trim();
  if (typed === "") return null;
  const value = /^\d{1,4}$/.test(typed) ? Number(typed) : 0;
  return value >= 1 && value <= MAX_STOCK_LEVEL ? value : undefined;
}
