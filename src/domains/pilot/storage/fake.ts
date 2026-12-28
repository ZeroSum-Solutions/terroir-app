import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { MAX_COLLECTION_LOCATION_DEPTH } from "../collection/contract";
import type { ShownPhotos } from "../media/port";
import {
  folded, hasSlot, matchesSearch, searchText, slotAfter, slotName, STORAGE_PAGE_LIMIT, STORAGE_UNITS_MAX, storageQuerySchema, storageRequestSchema,
  type Address, type Corners, type NewRow, type Row, type SlotEvent, type Spot, type StorageAnswer, type StorageCommand, type StorageLook,
  type StoragePort, type StorageQuery, type StorageRead, type StorageResult, type StorageUnit, type StorageView, type StoredBottle,
} from "./port";

/**
 * Storage in memory: the rules of `port.ts` with no database, for tests and local screens until the migration is connected.
 * It holds invented bottles only, and forgets everything when the process ends. It is never a production adapter.
 *
 * Where it is simpler than the database: it has no limit of 60 changes an hour, every place is open, and `addPlace` takes the
 * place around the new one on trust. The migration's own tests check those.
 */

type Wine = Omit<StoredBottle, "bottleId" | "packageId">;
export type Cellar = { accountId: string; tenantId: string };
/**
 * What the stock ledger can do to a bottle that already exists. A pour changes only the version here. On the database a personal
 * bottle is finished by open, waste and close. So only the fake finishes a sealed one in one step. It is retired by a count of its own
 * lot or by lane L6's `take_out`. "Put back" is the undo of `take_out` alone. The shared rules leave it out, because L6's own
 * migration brings it.
 */
export type StockChange = { kind: "move"; placeId: string } | { kind: "open" | "pour" | "finish" | "retire" | "put back" };

/** What a test or a screen needs around the port. The live tests build the same one on the local database. */
export interface StorageWorld {
  /** An account with a personal cellar, or one more cellar for an account that has one. */
  addCellar(accountId?: string): Promise<Cellar>;
  /** A place in that cellar, at the top or inside another one. */
  addPlace(cellar: Cellar, name: string, inside?: string): Promise<string>;
  /** Sealed bottles of one new wine. Their ids, in no order. */
  addBottles(cellar: Cellar, placeId: string, wine: Wine, count: number): Promise<string[]>;
  stock(bottleId: string, change: StockChange): Promise<void>;
  /** A photo that this person uploaded, or that Media deletes again. */
  addPhoto(accountId: string): Promise<string>;
  deletePhoto(mediaId: string): Promise<void>;
  hasPhoto(mediaId: string): Promise<boolean>;
  /** The port for one signed-in account, or for nobody. */
  reader(accountId: string | null): StoragePort;
  /** The rows of `slot_events` for a bottle, oldest first, and what `bottle_spot` says. */
  events(bottleId: string): Promise<SlotEvent[]>;
  spot(bottleId: string): Promise<Spot | null>;
  /** What `assert_can_act` refuses this account with, or null when it may act. The live tests only suspend: SAFETY_SUSPENDED. */
  standing(accountId: string, refusal: string | null): Promise<void>;
  turnOff(accountId: string): Promise<void>;
  /** Takes `can_manage_collection` off the grant. */
  closeCellar(cellar: Cellar): Promise<void>;
}

/** The local screens bring their own ids: the cellar from the account's workspaces, and the photo from Media. */
export interface FakeStorage extends StorageWorld {
  addCellar(accountId?: string, tenantId?: string): Promise<Cellar>;
  addPhoto(accountId: string, mediaId?: string): Promise<string>;
}

type Place = { id: string; tenantId: string; name: string; inside: string | null };
type Bottle = { words: StoredBottle; tenantId: string; placeId: string; status: "sealed" | "open" | "closed"; retired: boolean; version: number };
type Unit = {
  id: string; tenantId: string; version: number; name: string; look: StorageLook; placeId: string; rows: Row[];
  photo: { mediaId: string; description: string | null; corners: Corners | null } | null;
};
type Photo = Omit<ShownPhotos[number], "description"> & { accountId: string };
type Command<K extends StorageCommand["kind"]> = Extract<StorageCommand, { kind: K }>;
type Left = NonNullable<SlotEvent["reason"]>;

class Refused extends Error {
  constructor(readonly code: string, readonly bottleId?: string) { super(code); }
}
function refuse(code: string, bottleId?: string): never { throw new Refused(code, bottleId); }
/** Runs without a pause, so two calls never mix. Copies the answer, so a caller can't change what is stored. */
async function settle<T>(work: () => T): Promise<StorageAnswer<T>> {
  try {
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code, ...(error.bottleId && { bottleId: error.bottleId }) };
    throw error;
  }
}
/** By code point, as `collate "C"` does. A plain < puts an emoji before a few other signs. */
const compare = (one: string, other: string) => Buffer.compare(Buffer.from(one), Buffer.from(other));
const slot = ({ row, column, place }: Address): Address => ({ row, column, place });
const same = (one: Address, other: Address) => one.row === other.row && one.column === other.column && one.place === other.place;
const REASONS = { move: "moved", open: "opened", finish: "finished", retire: "retired" } as const;

export function createFakeStorage(): FakeStorage {
  const cellars = new Map<string, { accountId: string; open: boolean }>();
  const accounts = new Map<string, { refusal: string | null; off: boolean }>();
  const places = new Map<string, Place>();
  const bottles = new Map<string, Bottle>();
  const photos = new Map<string, Photo>();
  const units = new Map<string, Unit>();
  /** The slot of each bottle that has one. In a pile `place` is null, and `holds` limits how many there are. */
  const spots = new Map<string, { unitId: string } & Address>();
  const answers = new Map<string, { asked: string; answer: StorageResult }>();
  let events: SlotEvent[] = [];
  let lastMoment = 0;

  /** UTC with six decimals, and later than every one before it. */
  function moment(): string {
    lastMoment = Math.max(Date.now() * 1000, lastMoment + 1);
    return new Date(Math.floor(lastMoment / 1000)).toISOString().replace("Z", `${String(lastMoment % 1000).padStart(3, "0")}Z`);
  }

  const inUnit = (unitId: string) => [...spots].filter(([, spot]) => spot.unitId === unitId);
  function note(at: string, bottleId: string, unit: Unit, address: Address, reason: Left | null): void {
    events = [...events, {
      eventId: crypto.randomUUID(), bottleId, kind: reason ? "left" : "placed", unitId: unit.id, unitName: unit.name,
      slotName: slotName(unit.rows, address), reason, bottleVersion: bottles.get(bottleId)!.version, at,
    }];
  }
  function takeOut(at: string, bottleId: string, reason: Left): void {
    const spot = spots.get(bottleId);
    if (!spot) return;
    note(at, bottleId, units.get(spot.unitId)!, spot, reason);
    spots.delete(bottleId);
  }

  function assertCellar(accountId: string | null, shown: string | null, tenantId: string): void {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    if (shown !== accountId) refuse(ACCOUNT_CHANGED);
    if (accounts.get(accountId)?.off) refuse("SETUP_ACTOR_DISABLED");
    const cellar = cellars.get(tenantId);
    if (!cellar?.open || cellar.accountId !== accountId) refuse("STORAGE_CELLAR_CLOSED");
  }
  /** A row of this cellar, or one refusal for a missing one and somebody else's. */
  function own<T extends { tenantId: string }>(rows: Map<string, T>, id: string, tenantId: string): T {
    const row = rows.get(id);
    return row?.tenantId === tenantId ? row : refuse("STORAGE_NOT_FOUND");
  }
  function assertCanAct(accountId: string): void {
    const refusal = accounts.get(accountId)?.refusal;
    if (refusal) refuse(refusal);
  }

  /** `attach_media` or `detach_media` with one photo or none. A photo that loses its last unit is deleted. */
  function setPhoto(accountId: string, unit: Unit, photo: Unit["photo"]): void {
    if (photo && photos.get(photo.mediaId)?.accountId !== accountId) refuse("MEDIA_NOT_FOUND");
    const left = unit.photo?.mediaId;
    unit.photo = photo;
    if (left && ![...units.values()].some((one) => one.photo?.mediaId === left)) photos.delete(left);
  }

  function create(accountId: string, tenantId: string, { name, look, placeId, photo, rows }: Command<"create_unit">): Unit {
    assertCanAct(accountId);
    own(places, placeId, tenantId);
    if ([...units.values()].filter((unit) => unit.tenantId === tenantId).length >= STORAGE_UNITS_MAX) refuse("STORAGE_TOO_MANY_UNITS");
    const unit: Unit = { id: crypto.randomUUID(), tenantId, version: 1, name, look, placeId, rows, photo: null };
    setPhoto(accountId, unit, photo);
    units.set(unit.id, unit);
    return unit;
  }

  /** Where every bottle in the unit goes, or null when it loses its slot. */
  function carry(unit: Unit, rows: readonly NewRow[]): [string, Address | null][] {
    const going = inUnit(unit.id).map(([bottleId, spot]): [string, Address | null] => [bottleId, slotAfter(unit.rows, rows, spot)]);
    for (const [, to] of going) {
      if (to?.place === null && going.filter(([, other]) => other && same(other, to)).length > rows[to.row - 1].holds) refuse("STORAGE_PILE_TOO_SMALL");
    }
    return going;
  }

  function change(accountId: string, unit: Unit, command: Command<"change_unit">): void {
    assertCanAct(accountId);
    if (unit.version !== command.expectedVersion) refuse("STORAGE_UNIT_STALE");
    if (command.rows.some(({ from }) => from && from.row > unit.rows.length)) refuse("STORAGE_REQUEST_INVALID");
    const { name, look, placeId } = command;
    if (placeId !== unit.placeId) own(places, placeId, unit.tenantId);
    const going = carry(unit, command.rows);
    if (going.filter(([, to]) => !to).length !== command.takesOut) refuse("STORAGE_COUNT_CHANGED");
    if (placeId !== unit.placeId && going.some(([, to]) => to)) refuse("STORAGE_PLACE_IN_USE");
    setPhoto(accountId, unit, command.photo);
    const at = moment();
    for (const [bottleId, to] of going) {
      if (to) spots.set(bottleId, { unitId: unit.id, ...to });
      else takeOut(at, bottleId, "unit_changed");
    }
    const rows = command.rows.map(({ columns, holds, pile, missing, height }): Row => ({ columns, holds, pile, missing, height }));
    Object.assign(unit, { name, look, placeId, rows, version: unit.version + 1 });
  }

  function remove(accountId: string, unit: Unit, { expectedVersion, takesOut }: Command<"delete_unit">): void {
    if (unit.version !== expectedVersion) refuse("STORAGE_UNIT_STALE");
    const inside = inUnit(unit.id);
    if (inside.length !== takesOut) refuse("STORAGE_COUNT_CHANGED");
    const at = moment();
    for (const [bottleId] of inside) takeOut(at, bottleId, "unit_deleted");
    setPhoto(accountId, unit, null);
    units.delete(unit.id);
  }

  function arrange(unit: Unit, { expectedVersion, moves }: Command<"arrange">): void {
    if (unit.version !== expectedVersion) refuse("STORAGE_UNIT_STALE");
    if (moves.some(({ to }) => to && !hasSlot(unit.rows, to))) refuse("STORAGE_REQUEST_INVALID");
    for (const { bottleId, from, to } of moves) {
      const bottle = bottles.get(bottleId);
      if (bottle?.tenantId !== unit.tenantId || bottle.retired) return refuse("STORAGE_NOT_FOUND", bottleId);
      const now = spots.get(bottleId);
      if (from ? now?.unitId !== from.unitId || !same(now, from) : now) refuse("STORAGE_BOTTLE_MOVED", bottleId);
      if (to && bottle.status !== "sealed") refuse("STORAGE_BOTTLE_NOT_SEALED", bottleId);
      if (to && bottle.placeId !== unit.placeId) refuse("STORAGE_BOTTLE_ELSEWHERE", bottleId);
    }
    const listed = new Set(moves.map(({ bottleId }) => bottleId));
    const staying: Address[] = inUnit(unit.id).filter(([bottleId]) => !listed.has(bottleId)).map(([, spot]) => spot);
    const coming = moves.flatMap(({ to }) => to ?? []);
    for (const to of coming) {
      const room = to.place === null ? unit.rows[to.row - 1].holds : 1;
      if ([...staying, ...coming].filter((other) => same(other, to)).length > room) refuse("STORAGE_SLOT_TAKEN");
    }
    const at = moment();
    for (const { bottleId } of moves) takeOut(at, bottleId, "owner");
    for (const { bottleId, to } of moves) {
      if (!to) continue;
      spots.set(bottleId, { unitId: unit.id, ...to });
      note(at, bottleId, unit, to, null);
    }
  }

  function run(accountId: string | null, sent: unknown): StorageResult {
    const parsed = storageRequestSchema.safeParse(sent);
    if (!parsed.success) return refuse("STORAGE_REQUEST_INVALID");
    const { accountId: shown, tenantId, operationKey, command } = parsed.data;
    assertCellar(accountId, shown, tenantId);
    const key = `${shown}/${operationKey}`;
    const asked = JSON.stringify([tenantId, command]);
    const earlier = answers.get(key);
    if (earlier) return earlier.asked === asked ? { ...earlier.answer, replayed: true } : refuse("STORAGE_KEY_CONFLICT");
    const unit = command.kind === "create_unit" ? create(shown, tenantId, command) : own(units, command.unitId, tenantId);
    if (command.kind === "change_unit") change(shown, unit, command);
    if (command.kind === "arrange") arrange(unit, command);
    if (command.kind === "delete_unit") remove(shown, unit, command);
    const unitVersion = command.kind === "delete_unit" ? null : unit.version;
    const answer: StorageResult = { version: 1, operationKey, replayed: false, kind: command.kind, unitId: unit.id, unitVersion };
    answers.set(key, { asked, answer });
    return answer;
  }

  function placeOf(placeId: string): { placeId: string; path: string[] } {
    const { name, inside } = places.get(placeId)!;
    return { placeId, path: inside ? [...placeOf(inside).path, name].slice(-MAX_COLLECTION_LOCATION_DEPTH) : [name] };
  }
  function shownUnit({ id, version, name, look, placeId, rows, photo }: Unit): StorageUnit {
    const file = photo && photos.get(photo.mediaId);
    return {
      unitId: id, unitVersion: version, name, look, place: placeOf(placeId), rows, filled: inUnit(id).length,
      photo: file ? { mediaId: file.mediaId, description: photo.description, width: file.width, height: file.height, corners: photo.corners } : null,
    };
  }
  function spotOf(bottleId: string): Spot | null {
    const spot = spots.get(bottleId);
    const unit = spot && units.get(spot.unitId);
    return unit ? { unitId: unit.id, unitName: unit.name, slotName: slotName(unit.rows, spot), ...slot(spot) } : null;
  }
  const sealed = (tenantId: string, placeId?: string) => [...bottles.values()].filter((bottle) => bottle.tenantId === tenantId
    && bottle.status === "sealed" && !bottle.retired && (placeId === undefined || bottle.placeId === placeId));
  const loose = (tenantId: string, placeId: string) => sealed(tenantId, placeId).filter(({ words }) => !spots.has(words.bottleId));

  /** One page of `rows` in the order of `key`, after the row named `after`. That row is looked up among all, because it may no longer match. */
  function page<T extends { tenantId: string }, R>(
    { all, rows, key, show }: { all: Map<string, T>; rows: T[]; key: (row: T) => string; show: (row: T) => R }, tenantId: string, after?: string,
  ): { rows: R[]; next: string | null } {
    const start = after === undefined ? undefined : all.get(after);
    if (after !== undefined && start?.tenantId !== tenantId) refuse("STORAGE_REQUEST_INVALID");
    const rest = rows.filter((row) => !start || compare(key(row), key(start)) > 0).sort((one, other) => compare(key(one), key(other)));
    const first = rest.slice(0, STORAGE_PAGE_LIMIT);
    const last = [...all].find(([, row]) => row === first.at(-1));
    return { rows: first.map(show), next: rest.length > first.length && last ? last[0] : null };
  }
  /** A key ends with the id, after the character that sorts before any other. So a place comes before those inside it. */
  const bottlePage = (rows: Bottle[], tenantId: string, after?: string) => page({
    all: bottles, rows, key: ({ words }) => `${searchText(words)}\u0000${words.bottleId}`,
    show: ({ words, version, placeId }) => ({ bottle: words, bottleVersion: version, place: placeOf(placeId), spot: spotOf(words.bottleId) }),
  }, tenantId, after);

  const views: { [V in StorageView]: (query: Extract<StorageQuery, { view: V }>) => StorageRead<V> } = {
    units: ({ tenantId }) => ({ units: [...units.values()].filter((unit) => unit.tenantId === tenantId).map(shownUnit) }),
    unit({ tenantId, id }) {
      const unit = own(units, id, tenantId);
      const inside = inUnit(id).map(([bottleId, spot]) => ({ bottle: bottles.get(bottleId)!.words, ...slot(spot) }));
      inside.sort((one, other) => one.row - other.row || one.column - other.column || (one.place ?? 0) - (other.place ?? 0)
        || compare(one.bottle.bottleId, other.bottle.bottleId));
      return { unit: shownUnit(unit), bottles: inside, loose: loose(tenantId, unit.placeId).length };
    },
    find: ({ tenantId, text, after }) => bottlePage(sealed(tenantId).filter(({ words }) => matchesSearch(words, text)), tenantId, after),
    loose({ tenantId, id, text, after }) {
      const { placeId } = own(units, id, tenantId);
      return bottlePage(loose(tenantId, placeId).filter(({ words }) => text === undefined || matchesSearch(words, text)), tenantId, after);
    },
    places: ({ tenantId, after }) => page({
      all: places, rows: [...places.values()].filter((place) => place.tenantId === tenantId), key: ({ id }) => `${placeOf(id).path.map(folded).join("\u0001")}\u0000${id}`,
      show: ({ id }) => ({ ...placeOf(id), sealed: sealed(tenantId, id).length }),
    }, tenantId, after),
  };

  return {
    async addCellar(accountId = crypto.randomUUID(), tenantId = crypto.randomUUID()) {
      if (!accounts.has(accountId)) accounts.set(accountId, { refusal: null, off: false });
      cellars.set(tenantId, { accountId, open: true });
      return { accountId, tenantId };
    },
    async addPlace({ tenantId }, name, inside) {
      const id = crypto.randomUUID();
      places.set(id, { id, tenantId, name, inside: inside ?? null });
      return id;
    },
    async addBottles({ tenantId }, placeId, wine, count) {
      const packageId = crypto.randomUUID();
      return Array.from({ length: count }, () => {
        const bottleId = crypto.randomUUID();
        bottles.set(bottleId, { words: { bottleId, packageId, ...wine }, tenantId, placeId, status: "sealed", retired: false, version: 0 });
        return bottleId;
      });
    },
    async stock(bottleId, change) {
      const bottle = bottles.get(bottleId)!;
      // The collection refuses this one before it changes the bottle.
      if (change.kind === "move" && bottle.placeId === change.placeId) return;
      bottle.version += 1;
      if (change.kind === "put back") bottle.retired = false;
      if (change.kind === "pour" || change.kind === "put back") return;
      if (change.kind === "move") bottle.placeId = change.placeId;
      if (change.kind === "open") bottle.status = "open";
      if (change.kind === "finish") bottle.status = "closed";
      if (change.kind === "retire") bottle.retired = true;
      takeOut(moment(), bottleId, REASONS[change.kind]);
    },
    async addPhoto(accountId, mediaId = crypto.randomUUID()) {
      photos.set(mediaId, { mediaId, accountId, width: 1536, height: 2048 });
      return mediaId;
    },
    async deletePhoto(mediaId) { photos.delete(mediaId); },
    hasPhoto: async (mediaId) => photos.has(mediaId),
    reader: (accountId) => ({
      run: (request) => settle(() => run(accountId, request)),
      read: <Q extends StorageQuery>(sent: Q) => settle(() => {
        const parsed = storageQuerySchema.safeParse(sent);
        if (!parsed.success) return refuse("STORAGE_REQUEST_INVALID");
        assertCellar(accountId, accountId, parsed.data.tenantId);
        return (views[parsed.data.view] as (query: StorageQuery) => StorageRead<Q["view"]>)(parsed.data);
      }),
    }),
    events: async (bottleId) => structuredClone(events.filter((event) => event.bottleId === bottleId)),
    spot: async (bottleId) => spotOf(bottleId),
    async standing(accountId, refusal) { accounts.get(accountId)!.refusal = refusal; },
    async turnOff(accountId) { accounts.get(accountId)!.off = true; },
    async closeCellar({ tenantId }) { cellars.get(tenantId)!.open = false; },
  };
}
