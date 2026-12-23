import { z } from "zod";

import { winePricesSchema } from "@/domains/pilot/pricing/contract";
import { SETUP_REFUSALS, vintageKindSchema, wineLineSchema } from "@/domains/setup/onboarding-contract";
import { describeVintage, describeVolume } from "@/domains/setup/wine-csv";

/** The wine list (migration 0180) and the plain message for everything the database refuses about it or its prices. */
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const instant = z.string().refine((value) => Number.isFinite(Date.parse(value)));
export const LIST_PAGE_SIZE = 50;
export const LIST_SEARCH_LIMIT = 200;
export const listViewSchema = z.enum(["listed", "removed"]);
export type ListView = z.infer<typeof listViewSchema>;

const wineShape = {
  packageId: UUID, producer: z.string(), wine: z.string(), vintageKind: vintageKindSchema, vintageYear: z.number().int().nullable(),
  packageKind: z.string(), volumeMl: z.number().int().positive(),
};
export const listedWineSchema = z.object(wineShape).strict();
export type ListedWine = z.infer<typeof listedWineSchema>;
export const listRowSchema = z.object({
  ...wineShape, approvalId: UUID, removedAt: instant.nullable(), replacedBy: listedWineSchema.nullable(), replaces: listedWineSchema.nullable(),
}).strict();
export type ListRow = z.infer<typeof listRowSchema>;

export const wineListSchema = z.object({
  version: z.literal(1), businessId: UUID, venueId: UUID, view: listViewSchema, canEdit: z.boolean(), total: z.number().int().nonnegative(),
  wines: z.array(listRowSchema), nextCursor: UUID.nullable(),
}).strict();
export type WineList = z.infer<typeof wineListSchema>;

/** One page as the route answers it. `canSeeMargin` only says whether to offer margins; the margins route checks again. */
export const listPageSchema = z.object({
  accountId: UUID, businessName: z.string(), venueName: z.string(), canSeeMargin: z.boolean(), list: wineListSchema, prices: winePricesSchema,
}).strict();
export type ListPage = z.infer<typeof listPageSchema>;

const named = { requestKey: UUID, businessId: UUID, venueId: UUID, approvalId: UUID };
export const listChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("remove"), ...named }).strict(),
  z.object({ action: z.literal("put_back"), ...named }).strict(),
  z.object({ action: z.literal("replace"), ...named, wine: wineLineSchema }).strict(),
]);
export type ListChange = z.infer<typeof listChangeSchema>;

const answered = { version: z.literal(1), businessId: UUID, venueId: UUID, approvalId: UUID, wine: listedWineSchema, replayed: z.boolean() };
export const listChangeResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("remove"), ...answered }).strict(),
  z.object({ kind: z.literal("put_back"), ...answered }).strict(),
  z.object({ kind: z.literal("replace"), ...answered, replaced: listedWineSchema, outcome: z.enum(["added", "already_listed", "listed_again"]) }).strict(),
]);
export type ListChangeResult = z.infer<typeof listChangeResultSchema>;

export const LIST_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: SETUP_REFUSALS.SETUP_ACTOR_DISABLED,
  SETUP_DENIED: SETUP_REFUSALS.SETUP_DENIED,
  SETUP_NOT_OWNER: { status: 403, message: "Only the restaurant's owner can change the wine list and its prices." },
  SETUP_REQUEST_INVALID: SETUP_REFUSALS.SETUP_REQUEST_INVALID,
  SETUP_KEY_CONFLICT: SETUP_REFUSALS.SETUP_KEY_CONFLICT,
  LIST_DENIED: { status: 403, message: "You don't have access to this venue's wine list." },
  LIST_COST_DENIED: { status: 403, message: "You don't have access to cost at this venue." },
  LIST_CHANGED: { status: 409, message: "This wine changed on the list after you opened the page. Nothing was saved. Look at it again below." },
  LIST_TILL_ITEM: { status: 409, message: "A till item points to this wine. On the Count page, point that till item to another wine first." },
  LIST_DELIVERY_WAITING: { status: 409, message: "A delivery of this wine is waiting for a yes or no. Decide on it in Receiving first." },
  LIST_DELIVERY_OPEN: { status: 409, message: "Someone has an unfinished delivery of this wine. It has to be finished or discarded in Receiving first." },
  LIST_SAME_WINE: { status: 400, message: "That is the same wine. Only capitals or spaces are different, so there is nothing to replace." },
  LIST_CURRENCY_NOT_SET: { status: 409, message: "Choose this venue's currency in its settings before you add prices." },
  LIST_TIME_ZONE_NOT_SET: { status: 409, message: "Choose this venue's time zone in its settings before you plan a later price." },
  LIST_CURRENCY_CHANGED: { status: 409, message: "This venue's currency changed after you opened the page. Nothing was saved. Reload the page." },
  LIST_PRICE_STALE: { status: 409, message: "Someone changed a price after you opened it. Nothing was saved. Check the current price below." },
  LIST_START_INVALID: { status: 400, message: "Choose a start later than now and within a year. If the clocks change that night, choose another hour." },
} as const satisfies Record<string, { status: number; message: string }>;
export type ListRefusalCode = keyof typeof LIST_REFUSALS;
export function isListRefusal(code: string): code is ListRefusalCode {
  return Object.hasOwn(LIST_REFUSALS, code);
}

/** "Domaine Test Rouge, 2019, 750 ml". */
export function wineWords(wine: Pick<ListedWine, "producer" | "wine" | "vintageKind" | "vintageYear" | "volumeMl">): string {
  return `${wine.producer} ${wine.wine}, ${wineDetails(wine)}`;
}
export function wineDetails(wine: Pick<ListedWine, "vintageKind" | "vintageYear" | "volumeMl">): string {
  return `${describeVintage({ vintageKind: wine.vintageKind, vintageYear: wine.vintageYear ?? undefined })}, ${describeVolume(wine.volumeMl)}`;
}
