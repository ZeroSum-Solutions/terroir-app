import { z } from "zod";

import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { SLOT_LEFT_REASONS } from "../storage/port";
import { isAfter } from "./rules";

/**
 * Bottles port, lane L6: where one personal bottle has been, opening, finishing and taking it out, and what its owner knows of its
 * past. It is also the request to lane S for the migrations `personal_bottle_out`, `personal_wine_year` and
 * `personal_bottle_history`, which comes after Wines' and Storage's. `./rules` holds the order of a history and what a stock
 * command does. What the database must do beyond the types is said beside them, and the functions are listed at the end.
 *
 * WHOSE BOTTLE. A bottle is the reader's own when it has no venue, their actor owns its personal tenant, that tenant isn't
 *   archived, and their grant on it is active with `can_manage_collection`: the same bottles as on the collection page. A person
 *   can own more than one such tenant, so the tenant is found from the bottle and never sent. For anybody else's bottle, a
 *   restaurant's and an id that doesn't exist the answer is BOTTLES_NOT_FOUND. An account that never had an actor owns nothing.
 * NO MEMBER NEEDED. Nothing here is shown to another person, so nothing asks for a profile, an age, a consent, a suspension or
 *   an allowance, and `assert_can_act` is not called. People kept bottles here before there were members. Someone who closes
 *   their profile keeps their bottles and everything below.
 * TWO KINDS OF TRUTH. What Terroir recorded comes from the receipt, the stock ledger and the storage map, with the server's
 *   time. What the owner says about the past is a claim: it has a source and a confidence, never a server time as its date, and
 *   looks different on every screen. A claim changes no stock. A corrected year is the owner's word too, but it has no source or
 *   confidence, and stands at the server's time.
 * NOTHING IS REWRITTEN. Receipts, stock events, slot events and claims only gain rows. So an `entryId`, the id of the row,
 *   always says the same thing. Only `undone`, `takenBackAt`, `earlier` and the names of places can change around it.
 */
export { claimIsAhead, finishCommands, orderHistory, stateAfter, undoCommand } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds: `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`. */
const at = z.string().datetime({ precision: 6 });
const one = z.literal(1);
/** `physical_bottles.id`. */
export const bottleIdSchema = id;
const amountMl = z.number().int().min(1).max(30_000);
const levelMl = z.number().int().min(0).max(30_000);
/** From the smallest bottle that the stock ledger takes to the largest one that the collection takes. */
const capacityMl = z.number().int().min(50).max(30_000);
/** `physical_bottles.state_version`. Each stock event raises it by one, so it puts them in order whatever the clock did. */
const bottleVersion = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);

/* ---------------------------------------------------------------- What the owner says about the past */

export const CLAIM_KINDS = {
  bought: "Bought", gift: "Received as a gift", inherited: "Inherited", stored: "Kept somewhere", inspected: "Looked at closely", other: "Something else",
} as const;
export type ClaimKind = keyof typeof CLAIM_KINDS;
export const claimKindSchema = z.enum(Object.keys(CLAIM_KINDS) as [ClaimKind, ...ClaimKind[]]);
/** How the owner knows it. */
export const CLAIM_SOURCES = {
  memory: "I was there", paper: "A receipt or other paper", bottle: "The bottle or its label", seller: "The seller said so",
  someone: "Somebody else told me", unknown: "I don't know where this comes from",
} as const;
export type ClaimSource = keyof typeof CLAIM_SOURCES;
export const claimSourceSchema = z.enum(Object.keys(CLAIM_SOURCES) as [ClaimSource, ...ClaimSource[]]);
export const CLAIM_CONFIDENCES = { sure: "Sure", likely: "Probably", unsure: "Not sure" } as const;
export type ClaimConfidence = keyof typeof CLAIM_CONFIDENCES;
export const claimConfidenceSchema = z.enum(Object.keys(CLAIM_CONFIDENCES) as [ClaimConfidence, ...ClaimConfidence[]]);

/**
 * As much of the date as the owner knows: "2019", "2019-05" or "2019-05-17", from 1800 on. Null is "not known", and is shown so.
 * One that hasn't begun is BOTTLES_DATE_AHEAD (`claimIsAhead`), also when it is a retry with a new key.
 */
export const claimDateSchema = z.string().regex(/^(1[89]|2[01])\d\d(-(0[1-9]|1[0-2])(-\d\d)?)?$/)
  .refine((date) => date.length < 10 || z.iso.date().safeParse(date).success);
export const CLAIM_WORDS_MAX = 500;
/** Trimmed here. Line breaks (U+000A) are fine. The database refuses other control characters, blank text and text over the limit. */
const claimWords = z.string().trim().min(1).max(CLAIM_WORDS_MAX)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));
const claimFields = { kind: claimKindSchema, when: claimDateSchema.nullable(), source: claimSourceSchema, confidence: claimConfidenceSchema };
/** A form fills in nothing for the person. "Something else" needs words. No price, and no field for a person's name. */
export const claimSchema = z.strictObject({ ...claimFields, words: claimWords.nullable() })
  .refine(({ kind, words }) => kind !== "other" || words !== null);
export type Claim = z.infer<typeof claimSchema>;
/** Rows of `bottle_claims` that say something, corrections included, on one bottle. One more is BOTTLES_CLAIMS_FULL. */
export const CLAIMS_MAX = 100;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/bottles */

/** How an open bottle is kept, in the ledger's own words. */
export const preservationSchema = z.enum(["none", "vacuum", "argon", "coravin"]);
/** Why wine was thrown away. The ledger takes any words, so what it holds is read as text. */
export const WASTE_REASONS = { corked: "Corked", spoiled: "Past its best", spilled: "Spilled", other: "Another reason" } as const;
export type WasteReason = keyof typeof WASTE_REASONS;
/** Why a sealed bottle left the collection. No price, and no field for who has it now. */
export const OUT_REASONS = {
  sold: "Sold", given_away: "Given away", broken: "Broken", lost: "Lost or stolen", mistake: "Added by mistake", other: "Another reason",
} as const;
export type OutReason = keyof typeof OUT_REASONS;
const reasonOf = <R extends string>(reasons: Record<R, string>) => z.enum(Object.keys(reasons) as [R, ...R[]]);

const bottleId = id;
/** `expectedVersion` is the bottle's version that the person saw, and `remainingMl` what was left in it then. */
const seen = { bottleId, expectedVersion: bottleVersion };
const drawn = { ...seen, remainingMl: levelMl, amountMl };
const fits = (command: { amountMl: number; remainingMl: number }) => command.amountMl <= command.remainingMl;
/**
 * One command is one stock event and raises the version by one. The first five are operations of the existing ledger,
 * `pilot_commit_physical_service`, which this port doesn't change. The last two have a function of their own. The time comes from
 * the server, so an opening of last week can only be a claim.
 */
export const stockCommandSchema = z.discriminatedUnion("kind", [
  /** A sealed bottle. Can't be undone. */
  z.strictObject({ kind: z.literal("open"), ...seen, preservation: preservationSchema }),
  z.strictObject({ kind: z.literal("pour"), ...drawn }).refine(fits),
  z.strictObject({ kind: z.literal("waste"), ...drawn, reason: reasonOf(WASTE_REASONS) }).refine(fits),
  /** Finished: an open bottle with nothing left. Can't be undone, and no pour can be undone after it. */
  z.strictObject({ kind: z.literal("close"), ...seen }),
  /** Puts back the whole amount of one pour or waste. `undoesKey` is that entry's `operationKey`. The person says it is the same bottle. */
  z.strictObject({ kind: z.literal("undo"), ...drawn, undoesKey: id, sameBottleHere: z.literal(true) }).refine((back) => back.remainingMl + back.amountMl <= 30_000),
  /** A sealed bottle leaves the collection. It stays sealed and full, and is `gone`. "Another reason" needs a note. */
  z.strictObject({ kind: z.literal("take_out"), ...seen, reason: reasonOf(OUT_REASONS), note: claimWords.nullable() })
    .refine(({ reason, note }) => reason !== "other" || note !== null),
  /** Undoes the taking out, when that was the last event. The bottle is back in its place, and in no slot. */
  z.strictObject({ kind: z.literal("put_back"), ...seen, undoesKey: id, sameBottleHere: z.literal(true) }),
]);
export type StockCommand = z.infer<typeof stockCommandSchema>;
/**
 * One command is one row of `bottle_claims`. `entryId` is the claim's entry as the person saw it. When a correction or a taking
 * back came first, the answer is BOTTLES_CLAIM_CHANGED, and also for an id that is no claim of this bottle: of two corrections at
 * once, one wins. A claim that was taken back stays so. Taking back is never refused for being full.
 */
export const claimCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("add_claim"), bottleId, claim: claimSchema }),
  z.strictObject({ kind: z.literal("correct_claim"), bottleId, entryId: id, claim: claimSchema }),
  z.strictObject({ kind: z.literal("take_back_claim"), bottleId, entryId: id }),
]);
export type ClaimCommand = z.infer<typeof claimCommandSchema>;

const vintageKind = z.enum(["unknown", "non_vintage", "year"]);
const vintageSchema = z.strictObject({ vintageKind, vintageYear: z.number().int().nullable() });
export type BottleVintage = z.infer<typeof vintageSchema>;
/** A year has a number, and nothing else has one. No stored vintage breaks this. */
const isWhole = (now: BottleVintage) => (now.vintageKind === "year") === (now.vintageYear !== null);
/**
 * Corrects the year of the wine that this bottle was added under, so it goes for every bottle of that wine: `sameWine` of the read
 * says how many. `seen` is the vintage on the page; another one now is BOTTLES_CHANGED. A year that hasn't begun is BOTTLES_DATE_AHEAD.
 * Receipts keep what was typed then, and all else shows the corrected year: this port's reads, the collection page's bottles and
 * saved wines, also for a bottle that is added later, and `page` with the vintage of that year. It changes no stock.
 */
export const yearCommandSchema = z.strictObject({
  kind: z.literal("correct_year"), bottleId, vintageKind, vintageYear: z.number().int().min(1800).max(2200).nullable(), seen: vintageSchema.refine(isWhole),
}).refine(isWhole)
  .refine((now) => now.vintageKind !== now.seen.vintageKind || now.vintageYear !== now.seen.vintageYear);
export type YearCommand = z.infer<typeof yearCommandSchema>;
export const bottleCommandSchema = z.union([stockCommandSchema, claimCommandSchema, yearCommandSchema]);
export type BottleCommand = z.infer<typeof bottleCommandSchema>;
export const isStockCommand = (command: BottleCommand): command is StockCommand => stockCommandSchema.options.some(({ shape }) => shape.kind.value === command.kind);

/**
 * `accountId` is the account the page shows. It can only stop the command (ACCOUNT_CHANGED), never choose whose it is.
 * The same key with the same command gives the first answer again with `replayed: true`, whatever happened to the bottle since.
 * The same key with another command is BOTTLES_KEY_CONFLICT. A refusal uses up no key, except that nobody knows it after
 * BOTTLES_UNCONFIRMED. No refusal says anything about an earlier try of the same request, because some are checked before the key.
 * So a page keeps the request and its key until a receipt comes or the person changes the command. The row that a command wrote
 * holds its key, so a key outlives the person's profile. The ledger keeps its keys for each personal tenant, so for bottles of two
 * tenants one key can stand for two commands: it is a conflict only within one. A corrected year is an operation of the ledger without
 * a stock effect, so it shares its keys with the stock commands. `bottle_claims` keeps its own for each actor. Make a new key every time.
 */
export const bottleRequestSchema = z.strictObject({ version: one, accountId: id, operationKey: id, command: bottleCommandSchema });
export type BottleRequest = z.infer<typeof bottleRequestSchema>;

export const bottleStateSchema = z.strictObject({ status: z.enum(["sealed", "open", "closed"]), remainingMl: levelMl, version: bottleVersion })
  .refine(({ status, remainingMl }) => status === "open" || (status === "closed") === (remainingMl === 0));
export type BottleState = z.infer<typeof bottleStateSchema>;
/**
 * `entryId` is the row that the command wrote; for a taking back no history shows it. `state` is the bottle just after a stock command,
 * (`isAfter`: no other state is a receipt), and null for the others. Only the receipt of a corrected year has `bottles`: how many it goes for.
 */
export const bottleReceiptSchema = z.strictObject({
  version: one, operationKey: id, replayed: z.boolean(), command: bottleCommandSchema, entryId: id, state: bottleStateSchema.nullable(), bottles: z.number().int().min(1).optional(),
}).refine(({ command, state, bottles }) => (isStockCommand(command) ? state !== null && isAfter(command, state) : state === null) && (command.kind === "correct_year") === (bottles !== undefined));
export type BottleReceipt = z.infer<typeof bottleReceiptSchema>;

/** The receipt when it answers exactly this request, or null. Null leaves the outcome unknown: keep the request and retry. */
export function matchBottleReceipt(sent: BottleRequest, answer: unknown): BottleReceipt | null {
  const { operationKey, command } = bottleRequestSchema.parse(sent);
  const parsed = bottleReceiptSchema.safeParse(answer);
  return parsed.success && parsed.data.operationKey === operationKey
    && JSON.stringify(parsed.data.command) === JSON.stringify(command) ? parsed.data : null;
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/bottles */

const stored = z.string(); // A read never refuses words already stored, so one odd row can't close a page.
/** The names from the top place down, as they are now, also when a place is no longer in use. */
const placeSchema = z.strictObject({ locationId: id, path: z.array(stored).min(1) });
/** Storage keeps the words of the day: the unit may have another name now, or be gone. */
const slot = { unitId: id, unitName: stored, slotName: stored };
/** What the owner typed when they added the wine, with the year as they corrected it last. */
const wineSchema = z.strictObject({ producerName: stored, wineName: stored, ...vintageSchema.shape });

const entry = { entryId: id, at };
/** `version` is the bottle's version after a stock event, so never 0. For a slot event it is the version at that time. */
const step = { ...entry, version: bottleVersion.min(1) };
/** `undone`: a later `undo` put this amount back. The database says so, because that entry may be on another page. */
const draw = { ...step, amountMl, remainingMl: levelMl, operationKey: id, undone: z.boolean() };
const held = (gone: { amountMl: number; remainingMl: number }) => gone.amountMl + gone.remainingMl <= 30_000;
const claimRow = { ...entry, said: z.strictObject({ ...claimFields, words: stored.nullable() }) };
/**
 * One line of a history. The ledger's entries have the ledger's words, and Storage's have Storage's. `at` is when Terroir
 * recorded it. An event of any other kind on a personal bottle is a fault, never left out.
 */
export const historyEntrySchema = z.discriminatedUnion("kind", [
  /** The receipt, which stands for "acquired": when the bottle came into Terroir. Bottles added together share it, `count` in all. */
  z.strictObject({ kind: z.literal("added"), ...entry, count: z.number().int().min(1), place: placeSchema, note: stored }),
  z.strictObject({ kind: z.literal("open"), ...step, preservation: preservationSchema }),
  z.strictObject({ kind: z.literal("pour"), ...draw }).refine(held),
  z.strictObject({ kind: z.literal("waste"), ...draw, reason: stored }).refine(held),
  /** `undoes` is the `entryId` of the pour or waste that it put back. */
  z.strictObject({ kind: z.literal("undo"), ...step, amountMl, remainingMl: levelMl, undoes: id }).refine((back) => back.remainingMl >= back.amountMl),
  z.strictObject({ kind: z.literal("close"), ...step }),
  /** Somebody measured the open bottle and set what is left. Nothing before it can be undone any more. This port has no command for it. */
  z.strictObject({ kind: z.literal("count"), ...step, remainingMl: levelMl }),
  z.strictObject({ kind: z.literal("move"), ...step, from: placeSchema, to: placeSchema }),
  /** `undone`: it was put back. `undoes` is the `entryId` of the taking out. */
  z.strictObject({ kind: z.literal("take_out"), ...step, operationKey: id, undone: z.boolean(), reason: stored, note: stored.nullable() }),
  z.strictObject({ kind: z.literal("put_back"), ...step, undoes: id }),
  /**
   * Storage's `slot_events`. When a stock event emptied the slot, both have the same `version` and the stock event comes first.
   * Only a stock event raises the version, so each later slot event of a bottle has a later `at`, also when the server's clock went
   * back. Only the two rows of one change of slot share a time, and "left" comes first.
   */
  z.strictObject({ kind: z.literal("placed"), ...step, version: bottleVersion, ...slot }),
  z.strictObject({ kind: z.literal("left"), ...step, version: bottleVersion, ...slot, reason: z.enum(SLOT_LEFT_REASONS) }),
  /**
   * What the owner says now. `at` is when they wrote that down, and `said.when` is the date they give. `earlier` is what they said
   * before, oldest first. One that was taken back keeps its last words and says when.
   */
  z.strictObject({ kind: z.literal("claim"), ...claimRow, takenBackAt: at.nullable(), earlier: z.array(z.strictObject(claimRow)).max(CLAIMS_MAX - 1) }),
  /**
   * A corrected year, on each bottle of that wine that was added before it, with the same `entryId`. It stands by its `at`, which is
   * later than those receipts and than the correction before it, also when the server's clock went back.
   */
  z.strictObject({ kind: z.literal("year"), ...entry, before: vintageSchema, after: vintageSchema }),
]);
export type HistoryEntry = z.infer<typeof historyEntrySchema>;
export type EntryKind = HistoryEntry["kind"];
/** Where an entry comes from. Every line of a history shows it. */
export const ENTRY_SOURCES = {
  added: "receipt", open: "ledger", pour: "ledger", waste: "ledger", undo: "ledger", close: "ledger", count: "ledger", move: "ledger",
  take_out: "ledger", put_back: "ledger", placed: "storage", left: "storage", claim: "owner", year: "owner",
} as const satisfies Record<EntryKind, "receipt" | "ledger" | "storage" | "owner">;
export const entryKindSchema = z.enum(Object.keys(ENTRY_SOURCES) as [EntryKind, ...EntryKind[]]);

/**
 * `gone`: retired, so no longer in the collection; the history stays readable. Its last `take_out` says when and why. No entry does
 * for a bottle that was retired in another way.
 * `canService`: the owner's grant has `can_service`. Joining Terroir turns it on for the oldest of their tenants only, so it can be off
 * for somebody who has joined. A screen offers joining only to somebody who hasn't.
 * `slot` comes from Storage's `bottle_spot`, these three fields of it: only a sealed bottle that isn't gone has one. And `page` from Wines' `linked_wine`: the wine page that the owner linked, if any, and
 * its vintage of the wine's year as it is now, or null while the page has none.
 */
export const ownBottleSchema = z.strictObject({
  bottleId, wine: wineSchema, capacityMl, state: bottleStateSchema, gone: z.boolean(), canService: z.boolean(),
  place: placeSchema, slot: z.strictObject(slot).nullable(), page: z.strictObject({ wineId: id, editionId: id.nullable() }).nullable(),
}).refine(({ state, capacityMl: full, gone, slot: spot }) => (state.status === "sealed" ? state.remainingMl === full : state.remainingMl <= full && spot === null) && !(gone && spot));
export type OwnBottle = z.infer<typeof ownBottleSchema>;

export const BOTTLES_PAGE_LIMIT = 100;
/** Opaque: send `next` back as `after`. It is null on the last page. */
const cursor = z.string().min(1).max(200).regex(/^[^\u0000-\u001f]*$/);
const pageOf = <T extends z.ZodType>(row: T) => ({ rows: z.array(row).max(BOTTLES_PAGE_LIMIT), next: cursor.nullable() });
const count = z.number().int().min(0);
/** Every read, by its `view`. Each is for the signed-in person only, and shows their own bottles only. */
export const BOTTLES_VIEWS = {
  /**
   * One bottle and its history in the order of `orderHistory`. A cursor holds a place in that order, not the id of a row. What is
   * recorded later comes after all that was recorded before it, so pages never repeat it. It can be missing until the next look only
   * when its `at` is before the moment of a claim that a page already ended on, or when the server's clock went back and either it or the
   * line that a page ended on is a corrected year. A claim that is written, corrected or taken back between two pages can come twice or be missing until the next look.
   */
  bottle: z.strictObject({
    bottle: ownBottleSchema,
    /** All bottles that were added under its wine: this one, finished ones and those that are gone too. Two saved wines with the same words are two. */
    sameWine: z.number().int().min(1),
    ...pageOf(historyEntrySchema),
  }),
  /**
   * For the wine page: the bottles whose `page` is this wine, and this vintage when one is chosen. An old id of a page or vintage that
   * was merged answers for the one it was merged into. Open ones first, then sealed, then finished, then by id. None that are gone. A
   * bottle that changes or is added between two pages can come twice or be missing until the next look, so a screen keeps the newest
   * row of each `bottleId`.
   */
  wine: z.strictObject({ counts: z.strictObject({ sealed: count, open: count, closed: count }), ...pageOf(ownBottleSchema) }),
  /** Those that are gone, by bottle id, so one that turns up again can be found and put back. */
  gone: z.strictObject(pageOf(ownBottleSchema)),
  /**
   * Every entry of every bottle, for a copy of one's own data: by bottle id, then in the order of its history. Those that are gone
   * too. Each page has `wine`, `gone` and the entries as they are when it is read.
   */
  records: z.strictObject(pageOf(z.strictObject({ bottleId, wine: wineSchema, capacityMl, gone: z.boolean(), entry: historyEntrySchema }))),
} as const;
export type BottlesView = keyof typeof BOTTLES_VIEWS;
export type BottlesRead<V extends BottlesView> = z.infer<(typeof BOTTLES_VIEWS)[V]>;
export const bottlesQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("bottle"), id: bottleId, after: cursor.optional() }),
  z.strictObject({ view: z.literal("wine"), wineId: id, editionId: id.optional(), after: cursor.optional() }),
  z.strictObject({ view: z.literal("gone"), after: cursor.optional() }),
  z.strictObject({ view: z.literal("records"), after: cursor.optional() }),
]);
export type BottlesQuery = z.infer<typeof bottlesQuerySchema>;
/** A read as the route answers it, with the signed-in account it was made for. */
export const bottlesViewAnswerSchema = <V extends BottlesView>(view: V) =>
  z.strictObject({ version: one, accountId: id, view: z.literal(view), body: BOTTLES_VIEWS[view] });

/* ---------------------------------------------------------------- Refusals */

/** With the status and the plain message a route answers. The database raises the code as its message. The last one is the server's own. */
export const BOTTLES_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now." },
  BOTTLES_REQUEST_INVALID: { status: 400, message: "Check the details and try again." },
  BOTTLES_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for missing, somebody else's and a restaurant's. */
  BOTTLES_NOT_FOUND: { status: 404, message: "We can't find this bottle in your collection." },
  /** The owner's grant has no `can_service`. */
  BOTTLES_SERVICE_OFF: { status: 403, message: "Opening and pouring aren't turned on for this collection. If you haven't joined Terroir yet, do that first." },
  /** The bottle isn't in the state that the person saw. */
  BOTTLES_CHANGED: { status: 409, message: "This bottle isn't as this page showed it. Look at it again. Nothing was saved." },
  BOTTLES_UNDO_UNAVAILABLE: { status: 409, message: "This can't be undone any more. Nothing was saved." },
  BOTTLES_CLAIM_CHANGED: { status: 409, message: "This note changed after you opened this page. Look at it again. Nothing was saved." },
  BOTTLES_CLAIMS_FULL: { status: 409, message: "This bottle can't hold more notes about its past. Nothing was saved." },
  BOTTLES_DATE_AHEAD: { status: 422, message: "That date is still to come. Choose an earlier one, or leave it out." },
  /** For `bottle_history_items`: one answer for an entry that isn't this bottle's, and a claim that was corrected or taken back. */
  BOTTLES_ENTRY_CHANGED: { status: 409, message: "The history of this bottle changed after you opened it. Look at it again. Nothing was saved." },
  /** The outcome is unknown. The same request can be sent again. */
  BOTTLES_UNCONFIRMED: { status: 503, message: "We couldn't confirm this. Try again. Nothing will be saved twice." },
} as const satisfies Record<string, { status: number; message: string }>;
export type BottlesRefusalCode = keyof typeof BOTTLES_REFUSALS;
export function isBottlesRefusal(code: string): code is BottlesRefusalCode {
  return Object.hasOwn(BOTTLES_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

export type BottlesAnswer<T> = { ok: true; value: T } | { ok: false; refusal: BottlesRefusalCode };
/**
 * One signed-in person's way in: no method takes an actor. Both check in this order: signed in, the request, ACCOUNT_CHANGED, an
 * account that is turned off, and then what the function checks. A fault that is not a refusal is thrown.
 */
export interface BottlesPort {
  run(request: BottleRequest): Promise<BottlesAnswer<BottleReceipt>>;
  read<Q extends BottlesQuery>(query: Q): Promise<BottlesAnswer<BottlesRead<Q["view"]>>>;
}

/* ---------------------------------------------------------------- The functions of the migration */

/**
 * TABLE `bottle_claims`, append-only: the bottle and its tenant, the actor, the operation key (unique for each actor), the
 *   claim's fields or a taking back, the server's time from `clock_timestamp()`, and the row it replaces. That row is of the same
 *   bottle, and only one row can replace it. No API role has rights on it. Rows stay when the profile closes, like the bottle.
 *
 * To `authenticated`. The person is read from the verified token. An account that is turned off gets SETUP_ACTOR_DISABLED first.
 *   read_personal_bottle_history(p_bottle_id uuid, p_after text), read_my_bottles_of_wine(p_wine_id uuid, p_edition_id uuid,
 *     p_after text), read_my_gone_bottles(p_after text) and read_my_bottle_records(p_after text) answer `BOTTLES_VIEWS`
 *     of "bottle", "wine", "gone" and "records", and the route adds the account. An `after` that this read didn't give is BOTTLES_REQUEST_INVALID. For an account
 *     that never had an actor all but the first are empty. They read every place and slot event themselves, so a place that is no
 *     longer in use still has its name. A chain of stock events with a gap or an unknown kind is a fault. For a bottle that is gone
 *     the version may be past its last event.
 *   record_bottle_claim(p_operation_key uuid, p_command jsonb) takes a `claimCommandSchema` and answers `bottleReceiptSchema`.
 *     It checks in this order: the request, a known key, whose bottle it is, whether the claim changed, whether the bottle can
 *     hold more, the date. A claim can also be made on a bottle that is open, finished or gone.
 *   take_out_personal_bottle(p_operation_key uuid, p_command jsonb) takes "take_out" and "put_back", and
 *     correct_personal_wine_year(p_operation_key uuid, p_command jsonb) takes a `yearCommandSchema`. Both answer
 *     `bottleReceiptSchema` and need no `can_service`. They check in this order: the request, whose bottle it is, a known key, the
 *     state or the vintage that the person saw, the date. A year can also be corrected on a bottle that is open, finished or gone.
 *     A retry finds its key also while the bottle is gone. BOTTLES_UNDO_UNAVAILABLE is for an `undoesKey` that isn't the bottle's
 *     last event. A note has the rules of a claim's words. A taking out empties the slot. The corrected year goes into the private
 *     release, so Wines' `linked_wine` follows it, and into every view that answers an `identity_snapshot` for a personal tenant.
 *     The view `collection_wines` answers the saved wines with it.
 *
 * Internal.
 *   bottle_history_items(p_actor uuid, p_bottle_id uuid, p_entry_ids uuid[]) answers an array of `historyEntrySchema` in the order
 *     of the history, for a listing's fixed copy (Market). It answers all of them or none: BOTTLES_ENTRY_CHANGED for an id that
 *     isn't on the bottle and for a claim that was corrected or taken back, and BOTTLES_NOT_FOUND when the bottle isn't this
 *     actor's. It holds what only the owner sees, and Market leaves all of it out of its copy: every `entryId` and `undoes` (bottles
 *     added together share a receipt, so two listings would show that; the copy numbers its own lines), the time of every `at` (its day
 *     stays, for the same reason), every place, storage unit and slot with its id, every `note`, the receipt's `count`, every
 *     `operationKey`, every `version` (it counts the moves that the seller didn't choose), and `earlier`. A waste `reason` that isn't one of
 *     WASTE_REASONS is free text, so the copy says "Another reason". What a claim says now may be shown, and every corrected year.
 *
 * LOCKS. A claim takes the account lock first, since nobody but the owner writes one, and asks for no other. Its reference to the
 *   bottle can still wait for a stock command that is running on that bottle, and the other way round. So nothing that holds a
 *   bottle may ask for the account lock. A correction of a year calls `lock_physical_scope` for the
 *   collection and then locks the wine, in the order of adding bottles, before it reads the vintage and the time.
 *
 * THE LEDGER'S FIVE COMMANDS need no new function. The adapter first calls `read_personal_bottle_history` for the bottle, and a
 *   refusal from it is the answer: it says whether the account is turned off and whose bottle it is. Then it reads the bottle's
 *   tenant, lot, wine and capacity, which never change, and calls `pilot_commit_physical_service` with a null venue. What a bottle
 *   held before is its capacity for `open` and nothing for `close`, so a retry builds the same command. The order is: whose bottle
 *   it is, the grant, a known key, then the bottle. PHYSICAL_PERMISSION_DENIED is BOTTLES_SERVICE_OFF, PHYSICAL_OPERATION_CONFLICT
 *   is BOTTLES_KEY_CONFLICT and PHYSICAL_REVERSAL_INVALID is BOTTLES_UNDO_UNAVAILABLE. A stale or unfitting state is
 *   BOTTLES_CHANGED, also PHYSICAL_IDENTITY_MISMATCH, which a bottle that is gone answers. Anything else is BOTTLES_UNCONFIRMED.
 */
