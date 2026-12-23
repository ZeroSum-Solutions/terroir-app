import { z } from "zod";

import { winePricesSchema } from "@/domains/pilot/pricing/contract";
import { packageWords } from "@/domains/pilot/pricing/package-words";
import { SETUP_REFUSALS, vintageKindSchema, wineLineSchema } from "@/domains/setup/onboarding-contract";
import { describeVintage, describeVolume } from "@/domains/setup/wine-csv";

/** The wine list (migrations 0180 and 0185) and the plain message for everything the database refuses about it or its prices. */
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

/**
 * What the corrected wine was when the person confirmed: not known here, already on the list, or removed from it.
 * Another state at the save means somebody changed it in between, so the person looks again.
 */
export const replaceTargetSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("new") }).strict(),
  z.object({ state: z.literal("listed"), approvalId: UUID }).strict(),
  z.object({ state: z.literal("removed"), approvalId: UUID }).strict(),
]);
export type ReplaceTarget = z.infer<typeof replaceTargetSchema>;
/** The account the page was opened with: another one signed in since then is refused before anything is sent on. */
const named = { requestKey: UUID, accountId: UUID, businessId: UUID, venueId: UUID, approvalId: UUID };
export const listChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("remove"), ...named }).strict(),
  z.object({ action: z.literal("put_back"), ...named }).strict(),
  z.object({ action: z.literal("replace"), ...named, wine: wineLineSchema, target: replaceTargetSchema }).strict(),
]);
export type ListChange = z.infer<typeof listChangeSchema>;

const answered = { version: z.literal(1), businessId: UUID, venueId: UUID, approvalId: UUID, wine: listedWineSchema, replayed: z.boolean() };
const resultWith = <Extra extends z.ZodRawShape>(extra: Extra) => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("remove"), ...answered, ...extra }).strict(),
  z.object({ kind: z.literal("put_back"), ...answered, ...extra }).strict(),
  z.object({ kind: z.literal("replace"), ...answered, ...extra, replaced: listedWineSchema, outcome: z.literal("added") }).strict(),
]);
/** What the database answers. */
export const listChangeResultSchema = resultWith({});
export type ListChangeResult = z.infer<typeof listChangeResultSchema>;
/** What the route answers: the same, with the account whose session made the change. */
export const listChangeAnswerSchema = resultWith({ accountId: UUID });
export type ListChangeAnswer = z.infer<typeof listChangeAnswerSchema>;

export const LIST_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: SETUP_REFUSALS.SETUP_ACTOR_DISABLED,
  SETUP_DENIED: SETUP_REFUSALS.SETUP_DENIED,
  SETUP_NOT_OWNER: { status: 403, message: "Only the restaurant's owner can change the wine list and its prices, or see removed wines and their prices." },
  SETUP_REQUEST_INVALID: SETUP_REFUSALS.SETUP_REQUEST_INVALID,
  SETUP_KEY_CONFLICT: SETUP_REFUSALS.SETUP_KEY_CONFLICT,
  LIST_DENIED: { status: 403, message: "You don't have access to this venue's wine list." },
  LIST_COST_DENIED: { status: 403, message: "You don't have access to cost at this venue." },
  LIST_CHANGED: { status: 409, message: "This wine changed on the list after you opened the page. Nothing was saved. Look at it again below." },
  LIST_TILL_ITEM: { status: 409, message: "A till item points to this wine. On the Count page, point that till item to another wine first." },
  LIST_DELIVERY_WAITING: { status: 409, message: "A delivery of this wine is waiting for a yes or no. Decide on it in Receiving first." },
  LIST_DELIVERY_OPEN: { status: 409, message: "Someone has an unfinished delivery of this wine. It has to be finished or discarded in Receiving first." },
  LIST_SAME_WINE: { status: 400, message: "That is the same wine. Only capitals, spaces or the way an accent is stored are different, so there is nothing to replace." },
  LIST_CURRENCY_NOT_SET: { status: 409, message: "Choose this venue's currency in its settings before you add prices." },
  LIST_TIME_ZONE_NOT_SET: { status: 409, message: "Choose this venue's time zone in its settings before you plan a later price." },
  LIST_CURRENCY_CHANGED: { status: 409, message: "This venue's currency changed after you opened the page. Nothing was saved. Reload the page." },
  LIST_PRICE_STALE: { status: 409, message: "The price in effect or the planned one changed after you opened it: someone saved a change, or a planned price started. Nothing was saved. Check the current price below." },
  LIST_OTHER_ACCOUNT: { status: 403, message: "Another account is signed in now. Nothing was sent. Sign in with the account that made this change." },
  LIST_BOTTLE_ONLY: { status: 409, message: "Only a bottle can have a bottle price or be corrected here. Nothing was saved." },
  LIST_TARGET_CHANGED: { status: 409, message: "The corrected wine was added or removed on this list after you checked it. Nothing was saved. Check the correction again." },
  LIST_TARGET_EXISTS: { status: 409, message: "The corrected wine, or one whose name differs only in accents, spaces or punctuation, is already on this list or was removed from it earlier. Nothing was saved. Remove the wrong wine instead, and put the other one back if it was removed." },
  LIST_TIME_ZONE_CHANGED: { status: 409, message: "This venue's time zone changed after you opened the page. Nothing was saved. Set the prices again." },
  LIST_START_REPEATED: { status: 400, message: "The clocks go back that night, so this time happens twice. Choose another time." },
  LIST_PLAN_WAITING: { status: 409, message: "One of these prices already has a planned change that starts earlier. Nothing was saved. Cancel that planned change first, starting now, then plan the new one." },
  LIST_PLAN_SAME: { status: 409, message: "One of these prices is already planned exactly like this. Nothing was saved. Leave that one out, or change it." },
  LIST_PRICE_LIMIT: { status: 409, message: "One of these prices was changed too many times to change again. Nothing was saved." },
  LIST_SAVED_ACCESS_ENDED: { status: 403, message: "Your change was saved. Your access to this restaurant changed since then, so its details are not shown." },
  LIST_NOT_SAVED_ACCESS_ENDED: { status: 403, message: "Nothing was saved. Your access to this restaurant changed, so the reason is not shown." },
  SETUP_REQUEST_TOO_LARGE: { status: 413, message: "That is too much to send at once. Send one change to the list, or up to 100 prices, at a time." },
  LIST_PAGE_OUTDATED: { status: 409, message: "This page is out of date. Nothing was saved. Reload it and try again." },
  LIST_MARGIN_LIMIT: { status: 409, message: "This venue has more deliveries than margins can be worked out from here." },
  LIST_MARGIN_MOVING: { status: 409, message: "Prices or deliveries changed while the margins were worked out. Try again." },
  LIST_START_INVALID: { status: 400, message: "Choose a start later than now and within a year. If the clocks change that night, choose another time." },
} as const satisfies Record<string, { status: number; message: string }>;
export type ListRefusalCode = keyof typeof LIST_REFUSALS;
export function isListRefusal(code: string): code is ListRefusalCode {
  return Object.hasOwn(LIST_REFUSALS, code);
}

/** "Domaine Test Rouge, 2019, 750 ml". */
export function wineWords(wine: Pick<ListedWine, "producer" | "wine"> & WineDetails): string {
  return `${wine.producer} ${wine.wine}, ${wineDetails(wine)}`;
}
type WineDetails = Pick<ListedWine, "vintageKind" | "vintageYear" | "volumeMl"> & { packageKind?: string };
/** A package that is not a bottle says what it is: "2020, 20 L keg". */
export function wineDetails(wine: WineDetails): string {
  const kind = wine.packageKind === undefined || wine.packageKind === "bottle" ? "" : ` ${packageWords(wine.packageKind).toLowerCase()}`;
  return `${describeVintage({ vintageKind: wine.vintageKind, vintageYear: wine.vintageYear ?? undefined })}, ${describeVolume(wine.volumeMl)}${kind}`;
}
