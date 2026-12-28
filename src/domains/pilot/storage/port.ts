import { z } from "zod";

import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { MAX_COLLECTION_LOCATION_DEPTH } from "../collection/contract";
import { photoDescriptionSchema, shownPhotosSchema } from "../media/port";
import { canHoldGrid, slotCount } from "./rules";

/**
 * Storage port, lane L5: a person's own racks, fridges and bins, and which bottle is in which slot. It is also the request
 * to lane S for the `storage_maps` migration. `./rules` holds the grid and search rules as plain functions. The schemas say
 * what goes in and comes out. What the database must do beyond them stands here, and the functions are listed at the end.
 *
 * WHOSE. A unit belongs to one personal cellar: a tenant of kind personal. Only its owner reads or changes it.
 *   `tenantId` says which cellar, because one person can own several. It can only narrow: the caller must own that tenant
 *   and hold an active grant with `can_manage_collection`. Otherwise STORAGE_CELLAR_CLOSED, whatever the reason.
 * STANDING. Making or changing a unit adds words and a photo, so it asks `assert_can_act(actor, 'storage_map', null)` for the caller's
 *   own actor. Nothing else here does, and nothing else has an allowance, like the collection's own `add` and `move`. Someone who
 *   withdrew consent, is suspended or closed their profile keeps their bottles, so they can still find them, put them in slots,
 *   take them out and delete a unit. Reads never ask for an age.
 * PLACE. A unit stands in one place of the collection: an active place of the same tenant with no venue, of any kind. Several units can
 *   share a place. When a place is closed later, its units and bottles go on as before: `find` shows them too, with the usual path and
 *   no mark, and only `places` leaves it out. No command closes a personal place today. "In the unit's place" means that exact place,
 *   never one above or inside it. The stock ledger says where a bottle is, and nothing here writes to the ledger or to
 *   `physical_bottles`. A bottle that is recorded somewhere else is refused with STORAGE_BOTTLE_ELSEWHERE: the person records the
 *   move first, with the collection's own command.
 * SLOTS. In this file a sealed bottle is one with the status sealed that is not retired. Only such a bottle can have a slot. A
 *   bottle has one slot at most and a slot one bottle at most: two unique rules hold that when two phones act at once. A bottle
 *   without a slot is loose. That is normal, and it is no table: loose bottles are the sealed ones in a place that have no slot.
 * EMPTIED BY THE LEDGER. A row trigger after each update of `physical_bottles` empties the bottle's slot in the same
 *   transaction when the row's place, status or `retired` changed. It compares old and new values, because a pour also names the
 *   status and raises `state_version`. It never refuses, asks who is signed in or takes a lock on a person, because it also runs
 *   inside stock commands. For a bottle without a slot it does nothing. Nothing ever puts a bottle back by itself: after lane L6's
 *   `take_out` and its undo, `put_back`, the bottle is loose. No personal command finishes a sealed bottle in one step today, so
 *   only the migration's own checks can prove that case.
 * SUGGESTIONS. A slot that a photo suggests is never stored. It exists on the screen until the person confirms it, which
 *   sends the commands below. So every row here is something the person said. How the screen asks for suggestions comes with
 *   its own slice and needs nothing from the database.
 * LEAVING. Closing the profile changes nothing here. So the migration also replaces `end_membership`: while the account stays, the
 *   keys and answers of these commands stay too, as Media's do. They hold only ids and versions. When the account goes, Media
 *   deletes its photos. The rest stays for nobody to read, like the bottles, until there is a retention rule.
 * SAFETY AND MEDIA. The migration adds `storage_unit` to `can_see`: yes only for the actor who can open the unit's cellar as WHOSE says, so
 *   with an active grant and a tenant that isn't archived, for a unit that still exists. For everyone else, a visitor and a moderator too, it answers no and never raises, because the same photo
 *   can also be on a post. It adds no row to `surface_switches`: nobody can report a storage map.
 */
export { canHoldGrid, folded, hasSlot, matchesSearch, searchText, slotAfter, slotCount, slotName } from "./rules";

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
const at = z.string().datetime({ precision: 6 });
const version = z.literal(1);
const count = z.number().int().min(0);

export const STORAGE_UNITS_MAX = 100;
export const STORAGE_ROWS_MAX = 40;
export const STORAGE_COLUMNS_MAX = 40;
/** Enough for a full wall of 24 columns by 23 rows, two bottles deep. */
export const STORAGE_SLOTS_MAX = 1200;
export const STORAGE_DEPTH_MAX = 3;
export const STORAGE_PILE_MAX = 100;
/** As many bottles as one `add` of the collection records. */
export const STORAGE_ARRANGE_MAX = 100;
export const STORAGE_NAME_MAX = 80;
export const STORAGE_PAGE_LIMIT = 50;
/** The row this migration adds to `write_allowances`: how often one person may make or change a unit in a rolling hour. */
export const STORAGE_HOURLY_ALLOWANCE = { storage_map: 60 } as const;

/* ---------------------------------------------------------------- The grid */

/** How the screen draws the unit. It changes no rule. */
export const STORAGE_LOOKS = { rack: "Rack", diamond: "Diamond bins", fridge: "Wine fridge", case: "Wooden cases", other: "Something else" } as const;
export type StorageLook = keyof typeof STORAGE_LOOKS;
const look = z.enum(Object.keys(STORAGE_LOOKS) as [StorageLook, ...StorageLook[]]);

const column = z.number().int().min(1).max(STORAGE_COLUMNS_MAX);
/**
 * One row of openings, as you face the unit. Rows can differ, because fridge shelves and magnum rows do.
 *   holds    how many bottles go in one opening. In a deep row they lie one behind the other: 1 is in front, the last is at the back.
 *   pile     the opening holds a loose pile, like a diamond bin. Its bottles have no order, so no answer numbers them.
 *   missing  the columns with no opening, from left to right.
 *   height   how high the row is next to the others, to fit the grid to a photo. A usual row is 10.
 */
const rowShape = {
  columns: column, holds: z.number().int().min(1).max(STORAGE_PILE_MAX), pile: z.boolean(),
  missing: z.array(column).max(STORAGE_COLUMNS_MAX - 1), height: z.number().int().min(2).max(100),
};
type RowShape = { columns: number; holds: number; pile: boolean; missing: number[] };
const isRow = ({ columns, holds, pile, missing }: RowShape) => (pile ? holds > 1 : holds <= STORAGE_DEPTH_MAX) && missing.length < columns
  && missing.every((gap, index) => gap <= columns && (index === 0 || missing[index - 1] < gap));
export const rowSchema = z.strictObject(rowShape).refine(isRow);
export type Row = z.infer<typeof rowSchema>;
/**
 * A row in a change. `from` is the row it was before, counted in the rows that the person saw, and `shift` how many columns
 * were added on its left (below zero: taken away). So a missed row on top or column on the left moves no bottle. A new row has null.
 */
export const newRowSchema = z.strictObject({
  ...rowShape,
  from: z.strictObject({ row: z.number().int().min(1).max(STORAGE_ROWS_MAX), shift: z.number().int().min(1 - STORAGE_COLUMNS_MAX).max(STORAGE_COLUMNS_MAX - 1) }).nullable(),
}).refine(isRow);
export type NewRow = z.infer<typeof newRowSchema>;
const fits = (rows: Row[]) => slotCount(rows) <= STORAGE_SLOTS_MAX;
export const rowsSchema = z.array(rowSchema).min(1).max(STORAGE_ROWS_MAX).refine(fits);
const newRowsSchema = z.array(newRowSchema).min(1).max(STORAGE_ROWS_MAX).refine(fits)
  .refine((rows) => new Set(rows.map(({ from }, index) => from?.row ?? -index)).size === rows.length);

/** One slot in a unit. `place` counts from the front, and is null in a pile. */
const address = { row: z.number().int().min(1).max(STORAGE_ROWS_MAX), column, place: z.number().int().min(1).max(STORAGE_DEPTH_MAX).nullable() };
export const addressSchema = z.strictObject(address);
export type Address = z.infer<typeof addressSchema>;

const share = z.number().int().min(-10_000).max(20_000);
const corner = z.strictObject({ x: share, y: share });
/**
 * The grid's top left, top right, bottom right and bottom left, in ten-thousandths of the upright photo's width and height. A
 * corner may lie outside the photo, up to one width or height away, because a rack is often cut off in its picture.
 */
export const cornersSchema = z.tuple([corner, corner, corner, corner]).refine(canHoldGrid);
export type Corners = [Corner, Corner, Corner, Corner];
type Corner = z.infer<typeof corner>;

/* ---------------------------------------------------------------- Commands: the body of POST /api/pilot/storage */

const words = (max: number) => z.string().trim().min(1).max(max)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u001f\u007f-\u009f]/.test(text));
/**
 * What a person says about a unit, always as a whole. A unit has one photo or none. The function calls `attach_media` with
 * `photos` as `[{mediaId, description}]` or `[]`, and as `shown` the one that is on the unit, so a new photo replaces the old one.
 * `corners` belong to this photo alone and Media never gets them: the unit keeps them beside the photo's id, with no foreign key. A photo that Media has deleted since is
 * MEDIA_NOT_FOUND here and null in a read. Bottles stay where they are, whatever happens to the photo.
 */
const said = {
  name: words(STORAGE_NAME_MAX), look, placeId: id,
  photo: z.strictObject({ mediaId: id, description: photoDescriptionSchema.nullable(), corners: cornersSchema.nullable() }).nullable(),
};
/** `expectedVersion` is the `unitVersion` the person saw. Any other is STORAGE_UNIT_STALE: another phone may have renumbered the rows. */
const known = { unitId: id, expectedVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1) };
/** How many bottles the person was told will lose their slot. If it is another number by now, STORAGE_COUNT_CHANGED and nothing changes. */
const takesOut = count.max(STORAGE_SLOTS_MAX);

const sameSlot = (one: Address, other: Address) => one.row === other.row && one.column === other.column && one.place === other.place;
/**
 * One bottle and where it goes. `from` is the slot the page showed it in, or null for a loose one. If it is somewhere else
 * now, STORAGE_BOTTLE_MOVED. `to` is a slot of the command's unit. Null takes the bottle out of this unit, and it stays in its place.
 */
const moveSchema = z.strictObject({ bottleId: id, from: z.strictObject({ unitId: id, ...address }).nullable(), to: addressSchema.nullable() });

export const storageCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create_unit"), ...said, rows: rowsSchema }),
  /**
   * Bottles go along with their rows, as `slotAfter` says. Those that lose their slot stay in their place, loose. After
   * `slotAfter`, no opening of a pile may have more bottles than its new `holds`, also when it was a deep row before:
   * STORAGE_PILE_TOO_SMALL, because nobody could say which bottle goes. If the
   * database numbers the places in a pile, a change numbers them again from 1, so none is above the new `holds`. Another
   * `placeId` needs a unit that no bottle stays in: otherwise STORAGE_PLACE_IN_USE.
   */
  z.strictObject({ kind: z.literal("change_unit"), ...known, ...said, rows: newRowsSchema, takesOut }),
  /** Deletes the map and never a bottle. Calls `detach_media`. */
  z.strictObject({ kind: z.literal("delete_unit"), ...known, takesOut }),
  /**
   * Puts bottles in slots, moves them and takes them out: all of them or none. Every listed bottle leaves its slot first, so
   * two bottles can change places. Then each `to` must be free, or STORAGE_SLOT_TAKEN. In a pile the database takes any free
   * place, so two phones can fill one bin.
   */
  z.strictObject({ kind: z.literal("arrange"), ...known, moves: z.array(moveSchema).min(1).max(STORAGE_ARRANGE_MAX) }),
]).refine((command) => {
  if (command.kind !== "arrange") return true;
  const { unitId, moves } = command;
  /** Outside a pile a slot has one bottle, so two can't come from it or go to it. */
  const slots = moves.flatMap(({ from, to }) => [from && { ...from, side: "from" }, to && { ...to, unitId, side: "to" }])
    .flatMap((slot) => slot && slot.place !== null ? [`${slot.side} ${slot.unitId}/${slot.row}/${slot.column}/${slot.place}`] : []);
  return new Set(moves.map(({ bottleId }) => bottleId)).size === moves.length && new Set(slots).size === slots.length
    && moves.every(({ from, to }) => {
      if (from === null || to === null) return from === null ? to !== null : from.unitId === unitId;
      return from.unitId !== unitId || !sameSlot(from, to);
    });
});
export type StorageCommand = z.infer<typeof storageCommandSchema>;

/**
 * `accountId` is the account the page shows. It can only stop the command (ACCOUNT_CHANGED), never choose whose it is.
 * The same key with the same command gives the first answer again with `replayed: true`. Only the request's
 * shape, the caller, the lock on grants and whose cellar it is come before that. The same key with another command, or for another cellar that this account may open, is
 * STORAGE_KEY_CONFLICT. A refused command keeps nothing, so its key can be sent again.
 */
export const storageRequestSchema = z.strictObject({ version, accountId: id, tenantId: id, operationKey: id, command: storageCommandSchema });
export type StorageRequest = z.infer<typeof storageRequestSchema>;

/** `unitVersion` is the unit's version after the command, and null once it is deleted. `arrange` does not raise it. */
export const storageResultSchema = z.strictObject({
  version, operationKey: id, replayed: z.boolean(), kind: z.enum(["create_unit", "change_unit", "delete_unit", "arrange"]),
  unitId: id, unitVersion: z.number().int().min(1).nullable(),
});
export type StorageResult = z.infer<typeof storageResultSchema>;

/** Whether an answer proves that this request was carried out. The route already refused it if another account was signed in. Any other answer leaves the outcome unknown: keep the request and retry. */
export function matchesStorageResult({ operationKey, command }: StorageRequest, result: StorageResult): boolean {
  if (result.operationKey !== operationKey || result.kind !== command.kind) return false;
  if (command.kind === "create_unit") return result.unitVersion === 1;
  const after = { change_unit: command.expectedVersion + 1, arrange: command.expectedVersion, delete_unit: null }[command.kind];
  return result.unitId === command.unitId && result.unitVersion === after;
}

/* ---------------------------------------------------------------- Reads: the query of GET /api/pilot/storage */

/** `after` is the `next` of the page before. */
const page = { after: id.optional() };
const search = words(100);
export const storageQuerySchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("units"), tenantId: id }),
  z.strictObject({ view: z.literal("unit"), tenantId: id, id }),
  z.strictObject({ view: z.literal("find"), tenantId: id, text: search, ...page }),
  z.strictObject({ view: z.literal("loose"), tenantId: id, id, text: search.optional(), ...page }),
  z.strictObject({ view: z.literal("places"), tenantId: id, ...page }),
]);
export type StorageQuery = z.infer<typeof storageQuerySchema>;
export type StorageView = StorageQuery["view"];

/** Words already stored. A read never refuses them, so one odd row can't close a page. */
const stored = z.string();
/**
 * The names from the cellar down to this place, because two places can have the same name. The walk up stops after 100 names, and
 * the outermost names of a deeper place are left out. So a read never refuses one.
 */
const placeSchema = z.strictObject({ placeId: id, path: z.array(stored).min(1).max(MAX_COLLECTION_LOCATION_DEPTH) });
/**
 * Bottles with the same `packageId` are the same wine, vintage and size. A wine that was saved twice has two. The vintage is the one
 * that the owner corrected last, with lane L6's `correct_year`. A corrected one changes these words and `searchText`, and moves no bottle.
 */
export const storedBottleSchema = z.strictObject({
  bottleId: id, packageId: id, producerName: stored, wineName: stored,
  vintageKind: z.enum(["unknown", "non_vintage", "year"]), vintageYear: z.number().int().nullable(), volumeMl: z.number().int().min(1),
});
export type StoredBottle = z.infer<typeof storedBottleSchema>;
/** Where a bottle is now. `slotName` is what `slotName` in `./rules` says. */
export const spotSchema = z.strictObject({ unitId: id, unitName: stored, slotName: stored, ...address });
export type Spot = z.infer<typeof spotSchema>;

const unitSchema = z.strictObject({
  unitId: id, unitVersion: z.number().int().min(1), name: stored, look, place: placeSchema, rows: rowsSchema,
  photo: shownPhotosSchema.element.extend({ corners: cornersSchema.nullable() }).nullable(),
  /** How many slots have a bottle. `slotCount(rows)` is how many there are. */
  filled: count,
});
export type StorageUnit = z.infer<typeof unitSchema>;
/** `bottleVersion` is the bottle's `state_version`. The collection's `move` asks for it, when the person records that a bottle was moved here. */
const foundSchema = z.strictObject({ bottle: storedBottleSchema, bottleVersion: count, place: placeSchema, spot: spotSchema.nullable() });
const pageOf = <T extends z.ZodType>(row: T) => z.strictObject({ rows: z.array(row).max(STORAGE_PAGE_LIMIT), next: id.nullable() });

/**
 * Every read, by the `view` the route takes. Each is of one cellar of the signed-in person. A unit that is not in it is
 * STORAGE_NOT_FOUND.
 *   units   all of them, in the order they were made.
 *   unit    one, with the bottle in each filled slot by row, column, place and bottle id, and how many loose bottles its place has.
 *   find    the sealed bottles that `matchesSearch`, loose ones too, by `searchText`, then by bottle id.
 *   loose   the loose bottles in the place of unit `id`, in the same order. `spot` is null in every row.
 *   places  the active places by the path that is shown, each name `folded`, then by id, with how many sealed bottles are in each.
 *           For the choice of a new unit's place.
 * Text sorts by code point, as `collate "C"` does, also when a page starts after a row.
 * `next` is the id of the last row, and null on the last page. No bottle is ever deleted, so a page starts in the right spot also when
 * that one was opened or taken out of the collection since. It starts after the spot that the bottle has now. So when a vintage was
 * corrected between two pages, a row can come twice, or be missing until the list is read again. An `after` that this cellar doesn't
 * know is STORAGE_REQUEST_INVALID.
 */
export const STORAGE_VIEWS = {
  units: z.strictObject({ units: z.array(unitSchema).max(STORAGE_UNITS_MAX) }),
  unit: z.strictObject({
    unit: unitSchema, bottles: z.array(z.strictObject({ bottle: storedBottleSchema, ...address })).max(STORAGE_SLOTS_MAX), loose: count,
  }),
  find: pageOf(foundSchema),
  loose: pageOf(foundSchema),
  places: pageOf(placeSchema.extend({ sealed: count })),
} as const;
export type StorageRead<V extends StorageView> = z.infer<(typeof STORAGE_VIEWS)[V]>;
/** A read as the route answers it, with the account and the cellar it was made for. */
export const storageViewAnswerSchema = <V extends StorageView>(view: V) =>
  z.strictObject({ version, accountId: id, tenantId: id, view: z.literal(view), body: STORAGE_VIEWS[view] });

/* ---------------------------------------------------------------- What happened: for lane L6, which shows a bottle's past */

/**
 * One row of `slot_events`, append-only. `eventId` is the row's `id`. Moving from slot to slot is one "left" and one "placed".
 *   at                  `clock_timestamp()`, read once when the command holds its locks, and never `now()`. So a slot is not
 *                       emptied earlier than the stock event that caused it, unless the server's clock went back between them. It is at least one microsecond after the bottle's newest
 *                       `at`, also when the server's clock went back. Only the "left" and "placed" of one move share it, "left" first.
 *   unitName, slotName  the words as they were. Renaming, changing or deleting the unit never changes or removes a row.
 *   reason              null for "placed". For "left": the owner took it out or moved it, the unit's rows changed, the unit was
 *                       deleted, or what the ledger did. If several are true, the first of retired, finished, opened, moved.
 *   bottleVersion       the bottle's `state_version` after the change. After moved, opened and finished it names the ledger's own
 *                       event, by the unique index of 0161 on bottle and version. That event is added after the trigger ran,
 *                       so its id can't be kept here. After retired it does so for lane L6's `take_out`. A bottle that a count
 *                       retired has no event of its own.
 * New rows can give a bottle's slot another number. The bottle did not move, so that adds no row.
 */
export const SLOT_LEFT_REASONS = ["owner", "unit_changed", "unit_deleted", "moved", "opened", "finished", "retired"] as const;
export const slotEventSchema = z.strictObject({
  eventId: id, bottleId: id, kind: z.enum(["placed", "left"]), unitId: id, unitName: stored, slotName: stored,
  reason: z.enum(SLOT_LEFT_REASONS).nullable(), bottleVersion: count, at,
}).refine(({ kind, reason }) => (kind === "placed") === (reason === null));
export type SlotEvent = z.infer<typeof slotEventSchema>;

/* ---------------------------------------------------------------- Refusals */

/**
 * The refusals of this port, with the status and the plain message a route answers. The database raises the code as its
 * message, except two that are the server's own: ACCOUNT_CHANGED before it calls the function, and STORAGE_UNCONFIRMED. The words of
 * those that a read can get say nothing about saving. Making or changing a unit can also get any refusal of `assert_can_act` and of
 * `attach_media`. Those keep their own lane's words.
 */
export const STORAGE_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now. Look at the page again." },
  STORAGE_CELLAR_CLOSED: { status: 403, message: "This cellar isn't open to this account." },
  STORAGE_REQUEST_INVALID: { status: 400, message: "Check the details and try again." },
  STORAGE_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for a unit, a bottle or a place that is missing, deleted or somebody else's. */
  STORAGE_NOT_FOUND: { status: 404, message: "We can't find that in this cellar. It may have been removed." },
  STORAGE_TOO_MANY_UNITS: { status: 409, message: `A cellar can have up to ${STORAGE_UNITS_MAX} racks and other units. Nothing was saved.` },
  STORAGE_UNIT_STALE: { status: 409, message: "This was changed after you opened it. Nothing was saved. Look at it again." },
  STORAGE_COUNT_CHANGED: { status: 409, message: "The number of bottles that would lose their slot has changed. Nothing was saved. Look at it again." },
  STORAGE_PILE_TOO_SMALL: { status: 409, message: "An opening has more bottles in it than it would hold. Take some out first. Nothing was saved." },
  STORAGE_PLACE_IN_USE: { status: 409, message: "There are bottles in it, so it can't change to another place. Take them out first. Nothing was saved." },
  STORAGE_SLOT_TAKEN: { status: 409, message: "There isn't enough room in that slot now. Nothing was saved. Choose another slot." },
  STORAGE_BOTTLE_MOVED: { status: 409, message: "A bottle isn't where this page showed it. Nothing was saved. Look at it again." },
  STORAGE_BOTTLE_NOT_SEALED: { status: 409, message: "Only a sealed bottle can have a slot, and this one isn't sealed any more. Nothing was saved." },
  STORAGE_BOTTLE_ELSEWHERE: { status: 409, message: "This bottle is recorded in another place. Record the move first, or choose a unit in that place. Nothing was saved." },
  /** The outcome is unknown. The same request can be sent again. */
  STORAGE_UNCONFIRMED: { status: 503, message: "We couldn't confirm this. Try again. Nothing will be saved twice." },
} as const satisfies Record<string, { status: number; message: string }>;
export type StorageRefusalCode = keyof typeof STORAGE_REFUSALS;
export function isStorageRefusal(code: string): code is StorageRefusalCode {
  return Object.hasOwn(STORAGE_REFUSALS, code);
}

/* ---------------------------------------------------------------- What the fake and the real adapter both provide */

/** `refusal` is a code from above, or one that the People, Safety or Media lane names. `bottleId` is the bottle that stopped `arrange`. */
export type StorageAnswer<T> = { ok: true; value: T } | { ok: false; refusal: string; bottleId?: string };

/** One signed-in person's way in. The session says who is asking; no method takes an actor. A fault that is not a refusal is thrown. */
export interface StoragePort {
  run(request: StorageRequest): Promise<StorageAnswer<StorageResult>>;
  read<Q extends StorageQuery>(query: Q): Promise<StorageAnswer<StorageRead<Q["view"]>>>;
}

/* ---------------------------------------------------------------- The functions of the migration */

/**
 * To `authenticated`. The person is read from the verified token. The route answers a signed-out caller with
 * SETUP_AUTH_REQUIRED, and the database lets one call neither function. An account that is turned off gets SETUP_ACTOR_DISABLED, and one without an actor STORAGE_CELLAR_CLOSED.
 *   run_storage_command(p_tenant_id, p_operation_key, p_command) answers `storageResultSchema`.
 *   read_storage(p_tenant_id, p_query) answers the view's schema. `p_query` is the query without `tenantId`.
 *
 * Internal.
 *   bottle_spot(p_bottle_id) answers `spotSchema` or null, for the history that lane L6 reads. The caller has checked whose it is.
 *   The trigger on `physical_bottles`, and `can_see` with the new kind.
 *
 * ORDER OF THE CHECKS. The shape of the request, who is asking, whose cellar, a known key, then:
 *   create_unit  `assert_can_act`, the place, STORAGE_TOO_MANY_UNITS, the photo.
 *   change_unit  the unit, `assert_can_act`, the unit's version, a `from` row that doesn't exist (STORAGE_REQUEST_INVALID), the place if it
 *                is another one, STORAGE_PILE_TOO_SMALL, STORAGE_COUNT_CHANGED, STORAGE_PLACE_IN_USE, the photo.
 *   delete_unit  the unit, its version, STORAGE_COUNT_CHANGED.
 *   arrange      the unit, its version, a `to` that the unit doesn't have (STORAGE_REQUEST_INVALID). Then for every bottle, in the order of the
 *                list: STORAGE_NOT_FOUND, STORAGE_BOTTLE_MOVED and, if it goes to a slot, STORAGE_BOTTLE_NOT_SEALED and
 *                STORAGE_BOTTLE_ELSEWHERE. These raise the bottle's id as the error's DETAIL, and the message stays the code
 *                alone. A retired bottle is not found. Last, STORAGE_SLOT_TAKEN, which names no bottle.
 *
 * LOCKS. First the account, then `scope_internal.grant_membership_gate(false)`, then the actor's row for share: `lock_linker()` of 0209 takes
 *   these three. While a grant is being changed the gate raises 40001 SCOPE_GRANTS_RETRY_TRANSACTION, which kept nothing, so the same
 *   request can be sent again. Then the grant and the tenant as `lock_physical_scope(p_tenant_id, null, 'collection')` takes them, so a
 *   storage command and a stock command on one cellar wait for each other. Then the bottles in order of id, and only those of this cellar,
 *   so nobody waits for, or learns of, somebody else's. Then the unit and its slots, then its photo. `arrange` changes slots of other units
 *   too, without their rows: the tenant's lock already keeps every other storage command on this cellar out. The trigger runs with the bottle locked and takes only the slot.
 */
