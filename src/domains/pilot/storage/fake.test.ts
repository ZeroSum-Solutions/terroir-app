import { beforeEach, describe, expect, it } from "vitest";

import { createFakeStorage, type StorageWorld } from "./fake";
import {
  matchesStorageResult, slotCount, slotEventSchema, spotSchema, STORAGE_PAGE_LIMIT, STORAGE_UNITS_MAX, STORAGE_VIEWS,
  storageRequestSchema, storageResultSchema,
  type Address, type Corners, type NewRow, type Row, type StorageCommand, type StorageQuery, type StorageRead, type StorageRefusalCode, type StorageView, type StoredBottle,
} from "./port";

type Command<K extends StorageCommand["kind"]> = Omit<Extract<StorageCommand, { kind: K }>, "kind">;
type Said = Partial<Pick<Command<"create_unit">, "name" | "look" | "placeId" | "photo">>;
type Wine = Omit<StoredBottle, "bottleId" | "packageId">;

const nobody = "00000000-0000-4000-8000-000000000000";
const wine: Wine = { producerName: "Domaine Exemple", wineName: "Blanc", vintageKind: "year", vintageYear: 2020, volumeMl: 750 };
const row = (columns: number, more: Partial<Row> = {}): Row => ({ columns, holds: 1, pile: false, missing: [], height: 10, ...more });
const from = (source: number | null, base: Row, shift = 0): NewRow => ({ ...base, from: source === null ? null : { row: source, shift } });
const at = (line: number, column: number, place: number | null = 1): Address => ({ row: line, column, place });
const pile = row(2, { holds: 4, pile: true });
const bin = at(1, 1, null);
const box = (by: { placeId: string }): StorageCommand => ({ kind: "create_unit", name: "Box", look: "case", placeId: by.placeId, photo: null, rows: [row(1)] });

/** One account's hands on one cellar. Every answer must fit its schema and its request. A refusal is thrown as its code. */
function hands(world: StorageWorld, accountId: string | null, tenantId: string) {
  const port = world.reader(accountId);
  return {
    accountId: accountId ?? nobody, tenantId,
    async run(command: StorageCommand, operationKey: string = crypto.randomUUID()) {
      const request = { version: 1 as const, accountId: accountId ?? nobody, tenantId, operationKey, command };
      const result = await port.run(request);
      if (!result.ok) throw new Error(result.refusal);
      expect(matchesStorageResult(storageRequestSchema.parse(request), storageResultSchema.parse(result.value))).toBe(true);
      return result.value;
    },
    async read<V extends StorageView>(view: V, query: Omit<Extract<StorageQuery, { view: V }>, "view" | "tenantId">): Promise<StorageRead<V>> {
      const result = await port.read({ view, tenantId, ...query } as unknown as Extract<StorageQuery, { view: V }>);
      if (!result.ok) throw new Error(result.refusal);
      expect(STORAGE_VIEWS[view].parse(result.value)).toEqual(result.value);
      return result.value as StorageRead<V>;
    },
  };
}
type Hands = ReturnType<typeof hands>;
type Person = Hands & { placeId: string };

type Code = StorageRefusalCode | "MEDIA_NOT_FOUND" | "SAFETY_SUSPENDED";
const refused = (work: Promise<unknown>, code: Code) => expect(work).rejects.toThrow(new Error(code));

/** A world for each test and short ways to act in it. Ids are new every time, because a database keeps its rows. */
function stage(createWorld: () => StorageWorld | Promise<StorageWorld>) {
  let world: StorageWorld;
  beforeEach(async () => { world = await createWorld(); });

  /** Someone with a cellar and one place in it. */
  async function person(accountId?: string): Promise<Person> {
    const cellar = await world.addCellar(accountId);
    return { ...hands(world, cellar.accountId, cellar.tenantId), placeId: await world.addPlace(cellar, "Cellar") };
  }
  const bottles = (by: Person, count: number, more: Partial<Wine> = {}, placeId = by.placeId) => world.addBottles(by, placeId, { ...wine, ...more }, count);
  async function unit(by: Person, rows: Row[], more: Said = {}): Promise<string> {
    return (await by.run({ kind: "create_unit", name: "Rack", look: "rack", placeId: by.placeId, photo: null, ...more, rows })).unitId;
  }
  const seen = async (by: Hands, unitId: string) => (await by.read("unit", { id: unitId })).unit;
  /** Changes the unit on the version that is there, and keeps what the change leaves out. */
  async function change(by: Hands, unitId: string, more: Said & { rows?: NewRow[]; takesOut?: number; expectedVersion?: number } = {}) {
    const { unitVersion, name, look, place, rows, photo } = await seen(by, unitId);
    const same = photo && { mediaId: photo.mediaId, description: photo.description, corners: photo.corners };
    return by.run({
      kind: "change_unit", unitId, expectedVersion: unitVersion, name, look, placeId: place.placeId, photo: same,
      rows: rows.map((one, index) => from(index + 1, one)), takesOut: 0, ...more,
    });
  }
  const arrange = (by: Hands, unitId: string, moves: Command<"arrange">["moves"], expectedVersion = 1) => by.run({ kind: "arrange", unitId, expectedVersion, moves });
  /** Puts loose bottles in slots, or takes them out again. */
  const put = (by: Hands, unitId: string, ...pairs: [string, Address][]) => arrange(by, unitId, pairs.map(([bottleId, to]) => ({ bottleId, from: null, to })));
  const take = (by: Hands, unitId: string, bottleId: string, slot: Address) => arrange(by, unitId, [{ bottleId, from: { unitId, ...slot }, to: null }]);
  const remove = (by: Hands, unitId: string, takesOut = 0, expectedVersion = 1) => by.run({ kind: "delete_unit", unitId, expectedVersion, takesOut });

  /** Where a bottle is, as the unit's page and the bottle's own page both say. */
  async function where(bottleId: string): Promise<Address | null> {
    const spot = await world.spot(bottleId);
    if (!spot) return null;
    const { row: line, column, place } = spotSchema.parse(spot);
    return at(line, column, place);
  }
  const inside = async (by: Hands, unitId: string) =>
    (await by.read("unit", { id: unitId })).bottles.map(({ bottle, row: line, column, place }) => [bottle.bottleId, at(line, column, place)]);
  async function past(bottleId: string) {
    const events = (await world.events(bottleId)).map((event) => slotEventSchema.parse(event));
    // Every row is later than the one before. Only the two of one move have the same time.
    events.slice(1).forEach((event, index) => {
      const before = events[index];
      expect(event.at > before.at || (event.at === before.at && before.kind === "left" && event.kind === "placed")).toBe(true);
    });
    return events;
  }
  return {
    person, bottles, unit, seen, change, arrange, put, take, remove, where, inside, past,
    world: () => world,
    reasons: async (bottleId: string) => (await past(bottleId)).map(({ kind, reason }) => reason ?? kind),
  };
}
/** Runs the same check on two commands at once: one is done and the other gets this refusal. */
async function oneWins(works: Promise<unknown>[], code: StorageRefusalCode): Promise<number> {
  const done = await Promise.allSettled(works);
  const lost = done.flatMap((one) => one.status === "rejected" ? [(one.reason as Error).message] : []);
  expect(lost).toEqual([code]);
  return done.findIndex(({ status }) => status === "fulfilled");
}

/** The rules of `port.ts`. The real adapter's live test runs the same ones on the local database. They ask for nothing that the port leaves open. */
function storageRules(createWorld: () => StorageWorld | Promise<StorageWorld>) {
  const { world, person, bottles, unit, seen, change, arrange, put, take, remove, where, inside, past, reasons } = stage(createWorld);

  describe("units", () => {
    it("shows a new unit with its place, and all units in the order they were made", async () => {
      const vera = await person();
      expect(await vera.read("units", {})).toEqual({ units: [] });
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const rows = [row(6), row(3, { holds: 2, missing: [2], height: 18 }), pile];
      const first = await unit(vera, rows, { name: "Rack by the door", look: "diamond", placeId: shelf });
      const second = await unit(vera, [row(1)], { name: "A box", look: "case" });
      expect(await seen(vera, first)).toEqual({
        unitId: first, unitVersion: 1, name: "Rack by the door", look: "diamond", place: { placeId: shelf, path: ["Cellar", "Shelf"] }, rows, photo: null, filled: 0,
      });
      await change(vera, first, { name: "Another name" });
      expect((await vera.read("units", {})).units.map(({ unitId, name }) => [unitId, name])).toEqual([[first, "Another name"], [second, "A box"]]);
      expect((await vera.read("unit", { id: first }))).toMatchObject({ bottles: [], loose: 0 });
      const more = [first, second];
      for (let made = 2; made < 7; made += 1) more[made] = await unit(vera, [row(1)]);
      expect((await vera.read("units", {})).units.map(({ unitId }) => unitId)).toEqual(more);
    });

    it("says the same of a unit in the list as on its own page", async () => {
      const vera = await person();
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const rack = await unit(vera, [row(2), row(3, { holds: 2 })], { look: "diamond", placeId: shelf, photo: { mediaId: await world().addPhoto(vera.accountId), description: "Open door", corners: null } });
      await change(vera, rack, { name: "New name" });
      const [bottle] = await bottles(vera, 1, {}, shelf);
      await arrange(vera, rack, [{ bottleId: bottle, from: null, to: at(2, 2, 2) }], 2);
      const shown = await seen(vera, rack);
      expect(shown).toMatchObject({ unitVersion: 2, name: "New name", place: { path: ["Cellar", "Shelf"] }, filled: 1, photo: { description: "Open door" } });
      const other = await unit(vera, [row(1)]);
      expect(await vera.read("units", {})).toEqual({ units: [shown, { ...await seen(vera, other), filled: 0 }] });
    });

    it("lets one of two phones change a unit that both opened", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2)]);
      const names = ["Left rack", "Right rack"];
      const winner = await oneWins(names.map((name) => change(vera, rack, { name, expectedVersion: 1 })), "STORAGE_UNIT_STALE");
      expect(await seen(vera, rack)).toMatchObject({ name: names[winner], unitVersion: 2 });
      const [bottle] = await bottles(vera, 1);
      await refused(arrange(vera, rack, [{ bottleId: bottle, from: null, to: at(1, 1) }], 1), "STORAGE_UNIT_STALE");
      for (const other of [1, 3]) {
        await refused(remove(vera, rack, 0, other), "STORAGE_UNIT_STALE");
        await refused(change(vera, rack, { expectedVersion: other }), "STORAGE_UNIT_STALE");
      }
      await arrange(vera, rack, [{ bottleId: bottle, from: null, to: at(1, 1) }], 2);
      expect((await seen(vera, rack)).unitVersion).toBe(2);
    });

    it("keeps every bottle in its opening when a row on top and a column on the left were missed", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2), row(3, { holds: 2 })]);
      const [one, two, three] = await bottles(vera, 3);
      await put(vera, rack, [one, at(1, 2)], [two, at(2, 1, 2)], [three, at(2, 3)]);
      const before = await past(two);
      await change(vera, rack, { rows: [from(null, row(3)), from(1, row(3), 1), from(2, row(4, { holds: 2 }), 1)] });
      expect(await Promise.all([one, two, three].map(where))).toEqual([at(2, 3), at(3, 2, 2), at(3, 4)]);
      // The bottle did not move, so its past says nothing about it.
      expect(await past(two)).toEqual(before);
      expect(await world().spot(two)).toMatchObject({ slotName: "Row 3, column 2, back" });
    });

    it("takes a column away on the left, and one out of what is left", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(4)]);
      const three = await bottles(vera, 3);
      await put(vera, rack, ...three.map((bottle, index): [string, Address] => [bottle, at(1, index + 1)]));
      await change(vera, rack, { rows: [from(1, row(3, { missing: [2] }), -1)], takesOut: 2 });
      expect(await Promise.all(three.map(where))).toEqual([null, at(1, 1), null]);
    });

    it("lets two rows that hold bottles change places", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2), row(2)]);
      const [one, two] = await bottles(vera, 2);
      await put(vera, rack, [one, at(1, 1)], [two, at(2, 1)]);
      await change(vera, rack, { rows: [from(2, row(2)), from(1, row(2))] });
      expect([await where(one), await where(two)]).toEqual([at(2, 1), at(1, 1)]);
    });

    it("takes bottles out of openings that go, only when the person was told how many", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(3), row(3)]);
      const [one, two, three] = await bottles(vera, 3);
      await put(vera, rack, [one, at(1, 1)], [two, at(1, 3)], [three, at(2, 2)]);
      const smaller = [from(1, row(3, { missing: [3] }))];
      for (const takesOut of [0, 1, 3]) await refused(change(vera, rack, { rows: smaller, takesOut }), "STORAGE_COUNT_CHANGED");
      expect(await seen(vera, rack)).toMatchObject({ unitVersion: 1, filled: 3 });
      await change(vera, rack, { rows: smaller, takesOut: 2 });
      expect(await Promise.all([one, two, three].map(where))).toEqual([at(1, 1), null, null]);
      expect(await vera.read("unit", { id: rack })).toMatchObject({ unit: { filled: 1, rows: [row(3, { missing: [3] })] }, loose: 2 });
      expect((await past(two)).at(-1)).toMatchObject({ kind: "left", reason: "unit_changed", unitName: "Rack", slotName: "Row 1, column 3" });
    });

    it("keeps the words as they were in a bottle's past, also when the unit gets a new name in the same command", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2, { holds: 2 })]);
      const [bottle] = await bottles(vera, 1);
      await put(vera, rack, [bottle, at(1, 1, 2)]);
      await change(vera, rack, { name: "Fridge", look: "fridge", rows: [from(1, row(2, { height: 14 }))], takesOut: 1 });
      expect(await seen(vera, rack)).toMatchObject({ name: "Fridge", look: "fridge", rows: [row(2, { height: 14 })] });
      await change(vera, rack, { name: "Old fridge" });
      expect((await past(bottle)).map(({ unitName, slotName }) => `${unitName}: ${slotName}`)).toEqual(Array(2).fill("Rack: Row 1, column 1, back"));
    });

    it("can turn a deep row into a pile, but no pile into a deep row that keeps its bottles", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2, { holds: 3 })]);
      const three = await bottles(vera, 3);
      await put(vera, rack, ...three.map((bottle, index): [string, Address] => [bottle, at(1, 1, index + 1)]));
      await refused(change(vera, rack, { rows: [from(1, { ...pile, holds: 2 })] }), "STORAGE_PILE_TOO_SMALL");
      await change(vera, rack, { rows: [from(1, { ...pile, holds: 3 })] });
      expect(await Promise.all(three.map(where))).toEqual([bin, bin, bin]);
      await refused(change(vera, rack, { rows: [from(1, row(2, { holds: 3 }))] }), "STORAGE_COUNT_CHANGED");
      await change(vera, rack, { rows: [from(1, row(2, { holds: 3 }))], takesOut: 3 });
      expect(await Promise.all(three.map(where))).toEqual([null, null, null]);
    });

    it("counts each pile by itself, beside another one, above it and in another unit", async () => {
      const vera = await person();
      const rack = await unit(vera, [pile, pile]);
      const [one, two, three, four, five, six, seven] = await bottles(vera, 7);
      const [left, right] = [at(2, 1, null), at(2, 2, null)];
      await put(vera, rack, [one, left], [two, left], [three, right], [four, right], [six, bin], [seven, bin]);
      await change(vera, rack, { rows: [from(1, { ...pile, holds: 2 }), from(2, { ...pile, holds: 2 })] });
      expect((await seen(vera, rack)).filled).toBe(6);
      await refused(arrange(vera, rack, [{ bottleId: five, from: null, to: right }], 2), "STORAGE_SLOT_TAKEN");
      await put(vera, await unit(vera, [{ ...pile, holds: 2 }]), [five, bin]);
    });

    it("never holds more in a pile that got smaller, whichever bottles went before", async () => {
      const vera = await person();
      const rack = await unit(vera, [pile]);
      const [left, right] = [bin, at(1, 2, null)];
      const all = await bottles(vera, 9);
      await put(vera, rack, ...all.slice(0, 8).map((bottle, index): [string, Address] => [bottle, index < 4 ? left : right]));
      // The first two of one pile and the last two of the other.
      const going: [string, Address][] = [[all[0], left], [all[1], left], [all[6], right], [all[7], right]];
      await arrange(vera, rack, going.map(([bottleId, slot]) => ({ bottleId, from: { unitId: rack, ...slot }, to: null })));
      await change(vera, rack, { rows: [from(1, { ...pile, holds: 2 })] });
      for (const slot of [left, right]) await refused(arrange(vera, rack, [{ bottleId: all[8], from: null, to: slot }], 2), "STORAGE_SLOT_TAKEN");
    });

    it("changes to another place only when no bottle stays in it", async () => {
      const vera = await person();
      const attic = await world().addPlace(vera, "Attic");
      const rack = await unit(vera, [row(2)]);
      const [bottle] = await bottles(vera, 1);
      await put(vera, rack, [bottle, at(1, 1)]);
      await refused(change(vera, rack, { placeId: attic }), "STORAGE_PLACE_IN_USE");
      await change(vera, rack, { placeId: attic, rows: [from(null, row(2))], takesOut: 1 });
      expect((await seen(vera, rack)).place.path).toEqual(["Attic"]);
      await change(vera, rack, { placeId: vera.placeId });
      expect((await seen(vera, rack)).place.path).toEqual(["Cellar"]);
    });

    it("refuses a row that takes over from one that isn't there", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2)]);
      await refused(change(vera, rack, { rows: [from(2, row(2))] }), "STORAGE_REQUEST_INVALID");
    });

    it("deletes the map and never a bottle", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2)]);
      const [one, two] = await bottles(vera, 2);
      await put(vera, rack, [one, at(1, 1)], [two, at(1, 2)]);
      for (const takesOut of [1, 3]) await refused(remove(vera, rack, takesOut), "STORAGE_COUNT_CHANGED");
      await remove(vera, rack, 2);
      expect(await vera.read("units", {})).toEqual({ units: [] });
      await refused(seen(vera, rack), "STORAGE_NOT_FOUND");
      expect((await vera.read("find", { text: "exemple" })).rows.map(({ bottle, spot }) => [bottle.bottleId, spot])).toEqual([one, two].sort().map((id) => [id, null]));
      // Its past still has the words as they were.
      expect((await past(one)).map(({ reason, unitName, slotName }) => [reason, unitName, slotName])).toEqual([
        [null, "Rack", "Row 1, column 1"], ["unit_deleted", "Rack", "Row 1, column 1"],
      ]);
    });
  });

  describe("arranging", () => {
    it("shows each bottle in the slot it was put in, from the top left on", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(3, { holds: 2 }), row(3)]);
      const [one, two, three, four, five] = await bottles(vera, 5);
      await put(vera, rack, [one, at(2, 1)], [two, at(1, 3)], [three, at(1, 2, 2)], [five, at(1, 2)]);
      expect(await inside(vera, rack)).toEqual([[five, at(1, 2)], [three, at(1, 2, 2)], [two, at(1, 3)], [one, at(2, 1)]]);
      expect(await vera.read("unit", { id: rack })).toMatchObject({ unit: { filled: 4 }, loose: 1 });
      expect(await world().spot(three)).toEqual({ unitId: rack, unitName: "Rack", slotName: "Row 1, column 2, back", ...at(1, 2, 2) });
      // There is room in the opening, but not in that place of it.
      await refused(put(vera, rack, [four, at(1, 3)]), "STORAGE_SLOT_TAKEN");
      await put(vera, rack, [four, at(1, 3, 2)]);
    });

    it("gives a slot to one of two bottles that arrive at once, and a bottle one of two slots", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(3)]);
      const [one, two] = await bottles(vera, 2);
      const winner = await oneWins([one, two].map((bottle) => put(vera, rack, [bottle, at(1, 1)])), "STORAGE_SLOT_TAKEN");
      expect(await inside(vera, rack)).toEqual([[[one, two][winner], at(1, 1)]]);
      const other = [one, two][1 - winner];
      await oneWins([2, 3].map((column) => put(vera, rack, [other, at(1, column)])), "STORAGE_BOTTLE_MOVED");
      expect(await inside(vera, rack)).toHaveLength(2);
    });

    it("lets two bottles change places, and a row of them move along", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(3)]);
      const [one, two] = await bottles(vera, 2);
      await put(vera, rack, [one, at(1, 1)], [two, at(1, 2)]);
      const swap = (bottleId: string, start: number, end: number) => ({ bottleId, from: { unitId: rack, ...at(1, start) }, to: at(1, end) });
      await arrange(vera, rack, [swap(one, 1, 2), swap(two, 2, 1)]);
      expect(await inside(vera, rack)).toEqual([[two, at(1, 1)], [one, at(1, 2)]]);
      await arrange(vera, rack, [swap(two, 1, 2), swap(one, 2, 3)]);
      expect(await inside(vera, rack)).toEqual([[two, at(1, 2)], [one, at(1, 3)]]);
      const events = await past(one);
      expect(events.map(({ kind, slotName }) => [kind, slotName])).toEqual([
        ["placed", "Row 1, column 1"], ["left", "Row 1, column 1"], ["placed", "Row 1, column 2"], ["left", "Row 1, column 2"], ["placed", "Row 1, column 3"],
      ]);
      expect([events[1].at === events[2].at, events[2].at === events[3].at]).toEqual([true, false]);
    });

    it("brings a bottle from another unit in the same place, and takes one out", async () => {
      const vera = await person();
      const [rack, fridge] = [await unit(vera, [row(2)]), await unit(vera, [row(2)], { name: "Fridge", look: "fridge" })];
      const [bottle] = await bottles(vera, 1);
      await put(vera, rack, [bottle, at(1, 1)]);
      await refused(put(vera, fridge, [bottle, at(1, 2)]), "STORAGE_BOTTLE_MOVED");
      await arrange(vera, fridge, [{ bottleId: bottle, from: { unitId: rack, ...at(1, 1) }, to: at(1, 2) }]);
      expect([await inside(vera, rack), await inside(vera, fridge)]).toEqual([[], [[bottle, at(1, 2)]]]);
      await take(vera, fridge, bottle, at(1, 2));
      expect(await vera.read("unit", { id: fridge })).toMatchObject({ bottles: [], loose: 1 });
      expect(await reasons(bottle)).toEqual(["placed", "owner", "placed", "owner"]);
    });

    it("takes a bottle only from the slot and the unit that the page showed", async () => {
      const vera = await person();
      const [left, right] = [await unit(vera, [row(3)], { name: "Left" }), await unit(vera, [row(3)], { name: "Right" })];
      const [one, two] = await bottles(vera, 2);
      await put(vera, left, [one, at(1, 1)]);
      await put(vera, right, [two, at(1, 2)]);
      const start = (unitId: string, column: number) => ({ unitId, ...at(1, column) });
      for (const shown of [start(right, 1), start(right, 2), start(left, 2), null]) {
        await refused(arrange(vera, right, [{ bottleId: one, from: shown, to: at(1, 3) }]), "STORAGE_BOTTLE_MOVED");
      }
      await refused(arrange(vera, right, [{ bottleId: one, from: start(right, 1), to: null }]), "STORAGE_BOTTLE_MOVED");
      // The same address in the other unit is another slot.
      await refused(arrange(vera, right, [{ bottleId: one, from: start(left, 1), to: at(1, 2) }]), "STORAGE_SLOT_TAKEN");
      await arrange(vera, right, [{ bottleId: one, from: start(left, 1), to: at(1, 1) }]);
      await arrange(vera, left, [{ bottleId: two, from: start(right, 2), to: at(1, 1) }]);
      await remove(vera, left, 1);
      await refused(arrange(vera, right, [{ bottleId: two, from: start(left, 1), to: at(1, 3) }]), "STORAGE_BOTTLE_MOVED");
      expect((await past(one)).map(({ unitId, unitName, kind }) => [unitId, unitName, kind])).toEqual([
        [left, "Left", "placed"], [left, "Left", "left"], [right, "Right", "placed"],
      ]);
    });

    it("names the bottle that stopped the others", async () => {
      const vera = await person();
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const rack = await unit(vera, [row(6)]);
      const [good, opened, placed] = await bottles(vera, 3);
      const [elsewhere] = await bottles(vera, 1, {}, shelf);
      await world().stock(opened, { kind: "open" });
      await put(vera, rack, [placed, at(1, 1)]);
      const send = (first: number, ...ids: string[]) => world().reader(vera.accountId).run({
        version: 1, accountId: vera.accountId, tenantId: vera.tenantId, operationKey: crypto.randomUUID(),
        command: { kind: "arrange", unitId: rack, expectedVersion: 1, moves: ids.map((bottleId, index) => ({ bottleId, from: null, to: at(1, first + index) })) },
      });
      const wrong = [[opened, "STORAGE_BOTTLE_NOT_SEALED"], [placed, "STORAGE_BOTTLE_MOVED"], [elsewhere, "STORAGE_BOTTLE_ELSEWHERE"], [nobody, "STORAGE_NOT_FOUND"]];
      for (const [bottleId, refusal] of wrong) expect(await send(2, good, bottleId)).toEqual({ ok: false, refusal, bottleId });
      // The first of the list, whatever is wrong with the others.
      for (const list of [wrong, [...wrong].reverse()]) {
        expect(await send(2, good, ...list.map(([bottleId]) => bottleId))).toEqual({ ok: false, refusal: list[0][1], bottleId: list[0][0] });
      }
      // A slot that is taken comes after everything that is wrong with a bottle.
      expect(await send(1, good, opened)).toEqual({ ok: false, refusal: "STORAGE_BOTTLE_NOT_SEALED", bottleId: opened });
      expect(await send(1, good)).toEqual({ ok: false, refusal: "STORAGE_SLOT_TAKEN" });
    });

    it("does all of it or nothing", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(3)]);
      const [one, two, three] = await bottles(vera, 3);
      await put(vera, rack, [one, at(1, 1)]);
      await refused(put(vera, rack, [two, at(1, 2)], [three, at(1, 1)]), "STORAGE_SLOT_TAKEN");
      await refused(arrange(vera, rack, [{ bottleId: two, from: null, to: at(1, 2) }, { bottleId: one, from: { unitId: rack, ...at(1, 3) }, to: null }]), "STORAGE_BOTTLE_MOVED");
      expect(await inside(vera, rack)).toEqual([[one, at(1, 1)]]);
      expect([await past(two), await past(three)]).toEqual([[], []]);
    });

    it("refuses a slot that the unit doesn't have", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(3, { missing: [2] }), pile]);
      const [bottle, other] = await bottles(vera, 2);
      for (const slot of [at(1, 2), at(1, 4), at(3, 1), at(1, 1, 2), at(1, 1, null), at(2, 1, 1)]) {
        await refused(put(vera, rack, [bottle, slot]), "STORAGE_REQUEST_INVALID");
        for (const first of [other, nobody]) await refused(put(vera, rack, [first, at(1, 3)], [bottle, slot]), "STORAGE_REQUEST_INVALID");
      }
    });

    it("fills a pile in no order until it is full, also from two phones at once", async () => {
      const vera = await person();
      const rack = await unit(vera, [pile]);
      const [one, two, three, four, five] = await bottles(vera, 5);
      await Promise.all([one, two].map((bottle) => put(vera, rack, [bottle, bin])));
      await refused(put(vera, rack, [three, bin], [four, bin], [five, bin]), "STORAGE_SLOT_TAKEN");
      await put(vera, rack, [three, bin]);
      const winner = await oneWins([four, five].map((bottle) => put(vera, rack, [bottle, bin])), "STORAGE_SLOT_TAKEN");
      const [fourth, left] = winner === 0 ? [four, five] : [five, four];
      expect(await inside(vera, rack)).toEqual([one, two, three, fourth].sort().map((bottle) => [bottle, bin]));
      // One out and another in, in one go, although it is full.
      await arrange(vera, rack, [{ bottleId: left, from: null, to: bin }, { bottleId: one, from: { unitId: rack, ...bin }, to: null }]);
      expect([await where(left), await where(one)]).toEqual([bin, null]);
    });

    it("takes only a sealed bottle that is recorded in the unit's own place", async () => {
      const vera = await person();
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const rack = await unit(vera, [row(2)]);
      const [elsewhere] = await bottles(vera, 1, {}, shelf);
      await refused(put(vera, rack, [elsewhere, at(1, 1)]), "STORAGE_BOTTLE_ELSEWHERE");
      const [opened, finished, retired] = await bottles(vera, 3);
      await world().stock(opened, { kind: "open" });
      await world().stock(finished, { kind: "finish" });
      await world().stock(retired, { kind: "retire" });
      for (const bottle of [opened, finished]) await refused(put(vera, rack, [bottle, at(1, 1)]), "STORAGE_BOTTLE_NOT_SEALED");
      await refused(put(vera, rack, [retired, at(1, 1)]), "STORAGE_NOT_FOUND");
      await world().stock(elsewhere, { kind: "move", placeId: vera.placeId });
      await put(vera, rack, [elsewhere, at(1, 1)]);
      expect(await inside(vera, rack)).toEqual([[elsewhere, at(1, 1)]]);
    });

    it("takes no bottle from the place around the unit's own, loose or in a slot there", async () => {
      const vera = await person();
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const [rack, low] = [await unit(vera, [row(2)]), await unit(vera, [row(2)], { placeId: shelf })];
      const [bottle] = await bottles(vera, 1);
      await refused(put(vera, low, [bottle, at(1, 1)]), "STORAGE_BOTTLE_ELSEWHERE");
      expect((await vera.read("loose", { id: low })).rows).toEqual([]);
      await put(vera, rack, [bottle, at(1, 2)]);
      await refused(arrange(vera, low, [{ bottleId: bottle, from: { unitId: rack, ...at(1, 2) }, to: at(1, 1) }]), "STORAGE_BOTTLE_ELSEWHERE");
      expect(await where(bottle)).toEqual(at(1, 2));
    });
  });

  describe("the stock ledger", () => {
    it.each([["open", "opened"], ["retire", "retired"]] as const)("empties the slot after %s, and no list has the bottle", async (kind, reason) => {
      const vera = await person();
      const rack = await unit(vera, [row(2)]);
      const [one, two] = await bottles(vera, 2);
      await put(vera, rack, [one, at(1, 1)], [two, at(1, 2)]);
      await world().stock(one, { kind });
      // A page from before still shows it there.
      await refused(take(vera, rack, one, at(1, 1)), kind === "retire" ? "STORAGE_NOT_FOUND" : "STORAGE_BOTTLE_MOVED");
      expect(await inside(vera, rack)).toEqual([[two, at(1, 2)]]);
      expect((await seen(vera, rack)).unitVersion).toBe(1);
      expect((await past(one)).at(-1)).toMatchObject({ kind: "left", reason, unitId: rack, unitName: "Rack", slotName: "Row 1, column 1" });
      expect((await vera.read("find", { text: "exemple" })).rows.map(({ bottle }) => bottle.bottleId)).toEqual([two]);
      expect((await vera.read("loose", { id: rack })).rows).toEqual([]);
      expect((await vera.read("unit", { id: rack })).loose).toBe(0);
      expect((await vera.read("places", {})).rows[0].sealed).toBe(1);
      // The slot is free for another bottle.
      await arrange(vera, rack, [{ bottleId: two, from: { unitId: rack, ...at(1, 2) }, to: at(1, 1) }]);
    });

    it("keeps the slot when the bottle is moved to the place where it is", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(1)]);
      const [bottle] = await bottles(vera, 1);
      await put(vera, rack, [bottle, at(1, 1)]);
      await world().stock(bottle, { kind: "move", placeId: vera.placeId });
      expect(await inside(vera, rack)).toEqual([[bottle, at(1, 1)]]);
    });

    it("empties the slot when the bottle goes to another place, and never fills it again by itself", async () => {
      const vera = await person();
      const attic = await world().addPlace(vera, "Attic");
      const rack = await unit(vera, [row(2)]);
      const [bottle] = await bottles(vera, 1);
      await put(vera, rack, [bottle, at(1, 1)]);
      await world().stock(bottle, { kind: "move", placeId: attic });
      await world().stock(bottle, { kind: "move", placeId: vera.placeId });
      expect(await where(bottle)).toBeNull();
      const events = await past(bottle);
      expect(events.map(({ reason, bottleVersion }) => [reason, bottleVersion])).toEqual([[null, 0], ["moved", 1]]);
      // A page from before can't put it back either.
      for (const to of [at(1, 2), null]) await refused(arrange(vera, rack, [{ bottleId: bottle, from: { unitId: rack, ...at(1, 1) }, to }]), "STORAGE_BOTTLE_MOVED");
      expect((await vera.read("find", { text: "exemple" })).rows[0]).toMatchObject({ bottleVersion: 2, spot: null });
      await put(vera, rack, [bottle, at(1, 1)]);
      expect((await past(bottle)).at(-1)).toMatchObject({ kind: "placed", bottleVersion: 2 });
    });

    it("adds nothing for a bottle without a slot, or when an opened one is poured and finished", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2)]);
      const [loose, open] = await bottles(vera, 2);
      await put(vera, rack, [open, at(1, 1)]);
      for (const bottle of [loose, open]) for (const kind of ["open", "pour", "finish"] as const) await world().stock(bottle, { kind });
      expect([await past(loose), await reasons(open)]).toEqual([[], ["placed", "opened"]]);
      expect((await past(open)).at(-1)!.bottleVersion).toBe(1);
    });
  });

  describe("photos", () => {
    const photo = (mediaId: string, description: string | null = null) => ({ mediaId, description, corners: null });
    const corners: Corners = [{ x: 0, y: 0 }, { x: 9000, y: 500 }, { x: 9000, y: 9500 }, { x: 0, y: 10_000 }];

    it("shows the photo with its size and the grid on it, and takes away one that is replaced", async () => {
      const vera = await person();
      const [first, second] = [await world().addPhoto(vera.accountId), await world().addPhoto(vera.accountId)];
      const rack = await unit(vera, [row(2)], { photo: { mediaId: first, description: "A rack.", corners } });
      const shown = (await seen(vera, rack)).photo;
      expect(shown).toMatchObject({ mediaId: first, description: "A rack.", corners });
      expect(shown!.width * shown!.height).toBeGreaterThan(0);
      await change(vera, rack, { name: "Same photo" });
      expect((await seen(vera, rack)).photo).toEqual(shown);
      const dragged: Corners = [corners[0], { x: 8500, y: 700 }, corners[2], { x: -400, y: 11_000 }];
      await change(vera, rack, { photo: { mediaId: first, description: "The same rack.", corners: dragged } });
      expect((await seen(vera, rack)).photo).toEqual({ ...shown, description: "The same rack.", corners: dragged });
      await change(vera, rack, { photo: photo(first) });
      expect((await seen(vera, rack)).photo).toEqual({ ...shown, description: null, corners: null });
      await change(vera, rack, { photo: photo(second) });
      expect((await seen(vera, rack)).photo).toMatchObject({ mediaId: second, description: null, corners: null });
      expect([await world().hasPhoto(first), await world().hasPhoto(second)]).toEqual([false, true]);
      await change(vera, rack, { photo: null });
      expect([(await seen(vera, rack)).photo, await world().hasPhoto(second)]).toEqual([null, false]);
    });

    it("goes with the last unit that shows it", async () => {
      const vera = await person();
      const second = await person(vera.accountId);
      const picture = await world().addPhoto(vera.accountId);
      const [onLeft, onRight] = [{ ...photo(picture, "The left one."), corners }, { ...photo(picture), corners: [corners[0], corners[1], corners[2], { x: 500, y: 9000 }] as Corners }];
      const [left, right] = [await unit(vera, [row(2)], { photo: onLeft }), await unit(vera, [row(2)], { photo: onRight })];
      const other = await unit(second, [row(2)], { photo: photo(picture) });
      // Each unit has its own words and its own grid on the picture that they share.
      expect([(await seen(vera, left)).photo, (await seen(vera, right)).photo]).toMatchObject([onLeft, onRight]);
      await remove(vera, left);
      expect((await seen(vera, right)).photo).toMatchObject(onRight);
      await change(vera, right, { photo: null });
      expect((await seen(second, other)).photo).toMatchObject({ mediaId: picture });
      await remove(second, other);
      expect(await world().hasPhoto(picture)).toBe(false);
    });

    it("leaves the bottles where they are when Media deletes it", async () => {
      const vera = await person();
      const picture = await world().addPhoto(vera.accountId);
      const rack = await unit(vera, [row(2)], { photo: photo(picture) });
      const [bottle] = await bottles(vera, 1);
      await put(vera, rack, [bottle, at(1, 1)]);
      await world().deletePhoto(picture);
      expect(await seen(vera, rack)).toMatchObject({ photo: null, filled: 1, unitVersion: 1 });
      await refused(change(vera, rack, { photo: photo(picture) }), "MEDIA_NOT_FOUND");
      await change(vera, rack, { photo: null });
      expect(await where(bottle)).toEqual(at(1, 1));
    });

    it("saves nothing with somebody else's photo", async () => {
      const [vera, otto] = [await person(), await person()];
      const foreign = await world().addPhoto(otto.accountId);
      await refused(unit(vera, [row(2)], { photo: photo(foreign) }), "MEDIA_NOT_FOUND");
      expect(await vera.read("units", {})).toEqual({ units: [] });
      const own = await world().addPhoto(vera.accountId);
      const rack = await unit(vera, [row(2)], { photo: photo(own) });
      const [bottle] = await bottles(vera, 1);
      await put(vera, rack, [bottle, at(1, 2)]);
      const before = await vera.read("unit", { id: rack });
      await refused(change(vera, rack, { name: "New", rows: [from(1, row(1))], takesOut: 1, photo: photo(foreign) }), "MEDIA_NOT_FOUND");
      expect(await vera.read("unit", { id: rack })).toEqual(before);
      expect([await world().hasPhoto(own), await world().hasPhoto(foreign), await reasons(bottle)]).toEqual([true, true, ["placed"]]);
    });
  });

  describe("finding", () => {
    it("finds sealed bottles by producer, wine and vintage, with their slot or without one", async () => {
      const vera = await person();
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const rack = await unit(vera, [row(2)]);
      const [placed, opened] = await bottles(vera, 2, { producerName: "Château Exemple", wineName: "Rouge", vintageYear: 2016 });
      const [loose] = await bottles(vera, 1, { producerName: "Château Exemple", wineName: "Blanc", vintageKind: "non_vintage", vintageYear: null }, shelf);
      await bottles(vera, 1, { producerName: "Weingut Beispiel" });
      await put(vera, rack, [placed, at(1, 2)]);
      await world().stock(opened, { kind: "open" });
      const found = async (text: string) => (await vera.read("find", { text })).rows.map(({ bottle }) => bottle.bottleId);
      const { rows, next } = await vera.read("find", { text: "CHATEAU" });
      expect(rows.map(({ bottle, place, spot }) => [bottle.bottleId, place.path, spot?.slotName])).toEqual([
        [loose, ["Cellar", "Shelf"], undefined], [placed, ["Cellar"], "Row 1, column 2"],
      ]);
      expect(next).toBeNull();
      expect([await found("2016 château"), await found("nv exemple"), await found("chateau beispiel")]).toEqual([[placed], [loose], []]);
    });

    it("finds a bottle of an unknown vintage, and takes every sign as it is typed", async () => {
      const vera = await person();
      await bottles(vera, 1, { wineName: "Rouge 1000" });
      const [bottle] = await bottles(vera, 1, { producerName: "Maison 100%", vintageKind: "unknown", vintageYear: null });
      const rack = await unit(vera, [row(1)]);
      for (const [text, found] of [["maison blanc", [bottle]], ["100%", [bottle]], ["do%ne", []], ["domain_", []]] as const) {
        for (const { rows } of [await vera.read("find", { text }), await vera.read("loose", { id: rack, text })]) expect(rows.map((one) => one.bottle.bottleId)).toEqual(found);
      }
    });

    it("says everything about a bottle the same way, wherever it is listed", async () => {
      const vera = await person();
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const magnum: Wine = { ...wine, volumeMl: 1500 };
      const both = await bottles(vera, 2, magnum);
      const [other] = await bottles(vera, 1, { wineName: "Rouge" }, shelf);
      for (const bottle of both) await world().stock(bottle, { kind: "move", placeId: shelf });
      const rack = await unit(vera, [row(2), row(2)], { placeId: shelf });
      await put(vera, rack, [both[0], at(2, 2)]);
      await change(vera, rack, { name: "New name" });
      const { rows } = await vera.read("find", { text: "domaine" });
      const [{ bottle: { packageId } }, , last] = rows;
      const place = { placeId: shelf, path: ["Cellar", "Shelf"] };
      expect(rows.slice(0, 2).sort((a) => (a.spot ? -1 : 1))).toEqual(both.map((bottleId, index) => ({ bottle: { ...magnum, bottleId, packageId }, bottleVersion: 1, place, spot: index === 0 ? { unitId: rack, unitName: "New name", slotName: "Row 2, column 2", ...at(2, 2) } : null })));
      expect([last.bottle.bottleId, last.bottle.packageId === packageId]).toEqual([other, false]);
      expect((await vera.read("loose", { id: rack })).rows).toEqual(rows.filter(({ spot }) => !spot));
      expect((await vera.read("unit", { id: rack })).bottles.map(({ bottle }) => bottle)).toEqual([{ ...magnum, bottleId: both[0], packageId }]);
    });

    it("finds words in any script, however the phone writes them", async () => {
      const vera = await person();
      const [bottle] = await bottles(vera, 1, { producerName: "Curé de François № 5", wineName: "L'Esprit d'Exemple ΟΙΝΟΣ Νάουσα" });
      // Two curly apostrophes, a cedilla, a sign for two letters, a sigma that ends the word, and one that ends the search but not the word.
      // An accent alone leaves no word to look for.
      for (const text of ["L’ESPRIT D’EXEMPLE", "francois", "no 5", "οίνος", "ΝΑΟΥΣ", "\u0301"]) {
        expect((await vera.read("find", { text })).rows.map((one) => one.bottle.bottleId)).toEqual([bottle]);
      }
    });

    it("lists bottles by producer, wine and vintage, without accents, in small letters and by code point", async () => {
      const vera = await person();
      const wines: [string, string, number][] = [["zeta", "❤🍷", 2020], ["zeta", "❤\ufe0f", 2020], ["zeta", "Alt", 2019], ["Émile", "Zinn", 2020], ["Émile", "Zinn", 2016], ["Domaine", "exemple", 2020]];
      for (const [producerName, wineName, vintageYear] of wines) await bottles(vera, 1, { producerName, wineName, vintageYear });
      const { rows } = await vera.read("loose", { id: await unit(vera, [row(1)]) });
      expect(rows.map(({ bottle }) => `${bottle.wineName} ${bottle.vintageYear}`)).toEqual(["exemple 2020", "Zinn 2016", "Zinn 2020", "Alt 2019", "❤\ufe0f 2020", "❤🍷 2020"]);
    });

    it("lists the loose bottles in exactly the unit's place", async () => {
      const vera = await person();
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const rack = await unit(vera, [row(2)]);
      const [one, two] = await bottles(vera, 2);
      const [red] = await bottles(vera, 1, { wineName: "Rouge" });
      await bottles(vera, 3, {}, shelf);
      await put(vera, rack, [one, at(1, 1)]);
      const loose = async (text?: string) => (await vera.read("loose", { id: rack, text })).rows.map(({ bottle, spot }) => [bottle.bottleId, spot]);
      expect(await loose()).toEqual([[two, null], [red, null]]);
      expect(await loose("rouge")).toEqual([[red, null]]);
      expect((await vera.read("unit", { id: rack })).loose).toBe(2);
      // A bottle in another unit of the same place isn't loose.
      const fridge = await unit(vera, [row(2)], { look: "fridge" });
      await put(vera, fridge, [red, at(1, 1)]);
      for (const id of [rack, fridge]) {
        expect((await vera.read("loose", { id })).rows.map(({ bottle }) => bottle.bottleId)).toEqual([two]);
        expect((await vera.read("unit", { id })).loose).toBe(1);
      }
    });

    it.each(["find", "loose"] as const)("turns the pages of %s without losing or repeating a bottle", async (view) => {
      const vera = await person();
      const rack = await unit(vera, [row(2)]);
      // A dictionary has the first two names the other way round, and a plain < in the code the last two.
      const [zinn, heart, late] = [await bottles(vera, 2, { wineName: "Zinn" }), await bottles(vera, 3, { wineName: "❤\ufe0f" }), await bottles(vera, STORAGE_PAGE_LIMIT, { wineName: "❤🍷" })];
      const early = [...zinn.sort(), ...heart.sort()];
      const page = (after?: string) => view === "find" ? vera.read(view, { text: "exemple", after }) : vera.read(view, { id: rack, after });
      const first = await page();
      const second = await page(first.next!);
      expect([...first.rows, ...second.rows].map(({ bottle }) => bottle.bottleId)).toEqual([...early, ...late.sort()]);
      expect([first.rows.length, first.next, second.next]).toEqual([STORAGE_PAGE_LIMIT, first.rows.at(-1)!.bottle.bottleId, null]);
      // The next page starts in the same spot when the bottle it is named after has been opened or taken out since.
      await world().stock(first.next!, { kind: view === "find" ? "open" : "retire" });
      expect(await page(first.next!)).toEqual(second);
      for (const bottle of early.slice(1)) await world().stock(bottle, { kind: "open" });
      const full = await page();
      expect([full.rows.length, full.next]).toEqual([STORAGE_PAGE_LIMIT, null]);
      await refused(page(nobody), "STORAGE_REQUEST_INVALID");
    });

    it("lists places by their path, with the sealed bottles in each", async () => {
      const vera = await person();
      const [shelf, attic] = [await world().addPlace(vera, "Shelf", vera.placeId), await world().addPlace(vera, "attic")];
      const twin = await world().addPlace(vera, "Shelf", vera.placeId);
      const [opened] = await bottles(vera, 3, {}, attic);
      await bottles(vera, 1, {}, shelf);
      await world().stock(opened, { kind: "open" });
      const { rows, next } = await vera.read("places", {});
      expect(rows.map(({ placeId, path, sealed }) => [placeId, path.join("/"), sealed])).toEqual([
        [attic, "attic", 2], [vera.placeId, "Cellar", 0], ...[shelf, twin].sort().map((placeId) => [placeId, "Cellar/Shelf", Number(placeId === shelf)]),
      ]);
      expect(next).toBeNull();
      expect((await vera.read("places", { after: attic })).rows).toEqual(rows.slice(1));
      const box = await world().addPlace(vera, "Box", shelf);
      expect((await vera.read("places", {})).rows.find(({ placeId }) => placeId === box)?.path).toEqual(["Cellar", "Shelf", "Box"]);
    });

    it("sorts places by the whole path, without accents and in small letters", async () => {
      const vera = await person();
      for (const name of ["Shelf", "Box"]) await world().addPlace(vera, name, vera.placeId);
      for (const name of ["Fridge", "Cellar 2", "Étage"]) await world().addPlace(vera, name);
      const { rows } = await vera.read("places", {});
      expect(rows.map(({ path }) => path.join("/"))).toEqual(["Cellar", "Cellar/Box", "Cellar/Shelf", "Cellar 2", "Étage", "Fridge"]);
    });

    it("leaves out the outermost names of a place that is more than 100 deep", async () => {
      const vera = await person();
      let deepest = vera.placeId;
      for (let depth = 2; depth <= 102; depth += 1) deepest = await world().addPlace(vera, `Room ${depth}`, deepest);
      const { path } = (await seen(vera, await unit(vera, [row(1)], { placeId: deepest }))).place;
      expect([path.length, path[0], path.at(-1)]).toEqual([100, "Room 3", "Room 102"]);
    });

    it("turns the page between places that have the same path, and by code point", async () => {
      const vera = await person();
      const early = [await world().addPlace(vera, "Zinn", vera.placeId), await world().addPlace(vera, "❤\ufe0f", vera.placeId)];
      const shelves = await Promise.all(Array.from({ length: STORAGE_PAGE_LIMIT }, () => world().addPlace(vera, "❤🍷", vera.placeId)));
      const first = await vera.read("places", {});
      const second = await vera.read("places", { after: first.next! });
      expect([...first.rows, ...second.rows].map(({ placeId }) => placeId)).toEqual([vera.placeId, ...early, ...shelves.sort()]);
      expect([first.rows.length, second.rows.length, second.next]).toEqual([STORAGE_PAGE_LIMIT, 3, null]);
    });
  });

  describe("whose cellar", () => {
    it("is closed to everyone but its owner, for reading and for changing", async () => {
      const [vera, otto] = [await person(), await person()];
      const rack = await unit(vera, [row(2)]);
      const [bottle] = await bottles(vera, 1);
      const [intruder, visitor] = [hands(world(), otto.accountId, vera.tenantId), hands(world(), null, vera.tenantId)];
      for (const [by, code] of [[intruder, "STORAGE_CELLAR_CLOSED"], [visitor, "SETUP_AUTH_REQUIRED"]] as const) {
        await refused(put(by, rack, [bottle, at(1, 1)]), code);
        await refused(remove(by, rack), code);
        await refused(by.run({ kind: "create_unit", name: "Mine", look: "rack", placeId: vera.placeId, photo: null, rows: [row(1)] }), code);
        await refused(by.run({ kind: "change_unit", unitId: rack, expectedVersion: 1, name: "Mine", look: "rack", placeId: vera.placeId, photo: null, rows: [from(1, row(2))], takesOut: 0 }), code);
        await refused(by.read("units", {}), code);
        await refused(by.read("unit", { id: rack }), code);
        await refused(by.read("loose", { id: rack }), code);
        await refused(by.read("find", { text: "exemple" }), code);
        await refused(by.read("places", {}), code);
      }
      await refused(hands(world(), vera.accountId, nobody).read("units", {}), "STORAGE_CELLAR_CLOSED");
    });

    it("stops a page that shows another account than the one signed in", async () => {
      const [vera, otto] = [await person(), await person()];
      // The page of the one who was here before, with that person's cellar or with one of this person's.
      for (const by of [otto, vera]) {
        const request = { version: 1 as const, accountId: otto.accountId, tenantId: by.tenantId, operationKey: crypto.randomUUID(), command: box(by) };
        expect(await world().reader(vera.accountId).run(request)).toEqual({ ok: false, refusal: "ACCOUNT_CHANGED" });
        expect(await by.read("units", {})).toEqual({ units: [] });
      }
    });

    it("finds nothing of another cellar in this one, whoever owns it", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2)]);
      const [own] = await bottles(vera, 1);
      for (const other of [await person(), await person(vera.accountId)]) {
        const theirs = await unit(other, [row(2)]);
        const [bottle] = await bottles(other, 1);
        await refused(put(vera, theirs, [own, at(1, 1)]), "STORAGE_NOT_FOUND");
        await refused(put(vera, rack, [bottle, at(1, 1)]), "STORAGE_NOT_FOUND");
        await refused(unit(vera, [row(2)], { placeId: other.placeId }), "STORAGE_NOT_FOUND");
        await refused(change(vera, rack, { placeId: other.placeId }), "STORAGE_NOT_FOUND");
        await refused(remove(vera, theirs), "STORAGE_NOT_FOUND");
        await refused(vera.read("unit", { id: theirs }), "STORAGE_NOT_FOUND");
        await refused(vera.read("loose", { id: theirs }), "STORAGE_NOT_FOUND");
        await refused(vera.read("places", { after: other.placeId }), "STORAGE_REQUEST_INVALID");
        await refused(vera.read("find", { text: "exemple", after: bottle }), "STORAGE_REQUEST_INVALID");
        expect((await vera.read("find", { text: "exemple" })).rows.map(({ bottle: found }) => found.bottleId)).toEqual([own]);
        expect((await vera.read("units", {})).units.map(({ unitId }) => unitId)).toEqual([rack]);
        expect((await vera.read("places", {})).rows.map(({ placeId }) => placeId)).toEqual([vera.placeId]);
      }
    });
  });

  describe("sending again", () => {
    it("answers every command once and gives the same answer again, also after others", async () => {
      const vera = await person();
      const [bottle] = await bottles(vera, 1);
      const base = { name: "Rack", look: "rack", placeId: vera.placeId, photo: null } as const;
      const rack = await unit(vera, [row(2)]);
      const slot = { unitId: rack, ...at(1, 1) };
      const steps: StorageCommand[] = [
        { kind: "create_unit", ...base, rows: [row(1)] },
        { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId: bottle, from: null, to: at(1, 1) }] },
        { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId: bottle, from: slot, to: null }] },
        { kind: "change_unit", unitId: rack, expectedVersion: 1, ...base, rows: [from(1, row(3))], takesOut: 0 },
        { kind: "delete_unit", unitId: rack, expectedVersion: 2, takesOut: 0 },
      ];
      let sent: (() => Promise<void>)[] = [];
      for (const [index, command] of steps.entries()) {
        const key = crypto.randomUUID();
        const first = await vera.run(command, key);
        expect(first.replayed).toBe(false);
        sent = [async () => expect(await vera.run(command, key)).toEqual({ ...first, replayed: true }), ...sent];
        for (const again of sent) await again();
        await refused(vera.run(steps[(index + 1) % steps.length], key), "STORAGE_KEY_CONFLICT");
      }
      expect((await vera.read("units", {})).units).toHaveLength(1);
      expect(await reasons(bottle)).toEqual(["placed", "owner"]);
    });

    it("answers a double tap once", async () => {
      const vera = await person();
      const key = crypto.randomUUID();
      const command: StorageCommand = { kind: "create_unit", name: "Rack", look: "rack", placeId: vera.placeId, photo: null, rows: [row(1)] };
      const both = await Promise.all([vera.run(command, key), vera.run(command, key)]);
      expect(both.map(({ replayed }) => replayed).sort()).toEqual([false, true]);
      expect((await vera.read("units", {})).units.map(({ unitId }) => unitId)).toEqual([both[0].unitId]);
    });

    it("keeps nothing of a refused command, and a key belongs to one account and one cellar", async () => {
      const vera = await person();
      const second = await person(vera.accountId);
      const otto = await person();
      const [key, rack] = [crypto.randomUUID(), await unit(vera, [row(1)])];
      const [one, two] = await bottles(vera, 2);
      await put(vera, rack, [one, at(1, 1)]);
      const command: StorageCommand = { kind: "arrange", unitId: rack, expectedVersion: 1, moves: [{ bottleId: two, from: null, to: at(1, 1) }] };
      await refused(vera.run(command, key), "STORAGE_SLOT_TAKEN");
      await take(vera, rack, one, at(1, 1));
      expect((await vera.run(command, key)).replayed).toBe(false);
      await refused(second.run(command, key), "STORAGE_KEY_CONFLICT");
      expect((await otto.run({ kind: "create_unit", name: "Rack", look: "rack", placeId: otto.placeId, photo: null, rows: [row(1)] }, key)).replayed).toBe(false);
    });
  });

  describe("who may act", () => {
    it("asks whether the person may act only for making and changing a unit", async () => {
      const vera = await person();
      const rack = await unit(vera, [row(2)]);
      const [bottle] = await bottles(vera, 1);
      const [key, command] = [crypto.randomUUID(), box(vera)];
      const made = await vera.run(command, key);
      await world().standing(vera.accountId, "SAFETY_SUSPENDED");
      await refused(unit(vera, [row(1)]), "SAFETY_SUSPENDED");
      await refused(change(vera, rack, { name: "New" }), "SAFETY_SUSPENDED");
      // A command that was carried out before still says so.
      expect(await vera.run(command, key)).toEqual({ ...made, replayed: true });
      await put(vera, rack, [bottle, at(1, 1)]);
      await take(vera, rack, bottle, at(1, 1));
      expect((await vera.read("find", { text: "exemple" })).rows).toHaveLength(1);
      await Promise.all([seen(vera, rack), vera.read("units", {}), vera.read("loose", { id: rack }), vera.read("places", {})]);
      await remove(vera, rack);
      await world().standing(vera.accountId, null);
      await unit(vera, [row(1)]);
    });

    it("is closed to an account that is turned off, or whose grant is gone, also for a command it sent before", async () => {
      const [vera, otto] = [await person(), await person()];
      const key = crypto.randomUUID();
      for (const by of [vera, otto]) await by.run(box(by), key);
      await world().turnOff(vera.accountId);
      for (const by of [vera, otto]) await world().closeCellar(by);
      for (const [by, code] of [[vera, "SETUP_ACTOR_DISABLED"], [otto, "STORAGE_CELLAR_CLOSED"]] as const) {
        await refused(by.read("units", {}), code);
        await refused(by.run(box(by), key), code);
        await refused(unit(by, [row(1)]), code);
      }
    });
  });

  /** Each request starts with everything wrong and is put right one thing at a time, in the order at the end of `port.ts`. */
  describe("the order of the checks", () => {
    const missing = { mediaId: nobody, description: null, corners: null };

    it("for a new unit", async () => {
      const vera = await person();
      await world().standing(vera.accountId, "SAFETY_SUSPENDED");
      await refused(unit(vera, [row(1)], { placeId: nobody, photo: missing }), "SAFETY_SUSPENDED");
      await world().standing(vera.accountId, null);
      await refused(unit(vera, [row(1)], { placeId: nobody, photo: missing }), "STORAGE_NOT_FOUND");
      await refused(unit(vera, [row(1)], { photo: missing }), "MEDIA_NOT_FOUND");
    });

    it("for a changed one", async () => {
      const vera = await person();
      const attic = await world().addPlace(vera, "Attic");
      const rack = await unit(vera, [row(2, { holds: 3 }), row(2)]);
      const [one, two, three, four] = await bottles(vera, 4);
      await put(vera, rack, [one, at(1, 1)], [two, at(1, 1, 2)], [three, at(1, 1, 3)], [four, at(2, 1)]);
      const [small, large] = [{ ...pile, holds: 2 }, { ...pile, holds: 3 }];
      const command: Command<"change_unit"> = {
        unitId: nobody, expectedVersion: 2, name: "New", look: "diamond", placeId: nobody, takesOut: 0, photo: missing, rows: [from(1, small), from(3, row(2))],
      };
      const repairs: [Partial<Command<"change_unit">>, Code][] = [
        [{ unitId: rack }, "SAFETY_SUSPENDED"], [{}, "STORAGE_UNIT_STALE"], [{ expectedVersion: 1 }, "STORAGE_REQUEST_INVALID"],
        [{ rows: [from(1, small)] }, "STORAGE_NOT_FOUND"], [{ placeId: attic }, "STORAGE_PILE_TOO_SMALL"], [{ rows: [from(1, large)] }, "STORAGE_COUNT_CHANGED"],
        [{ takesOut: 1 }, "STORAGE_PLACE_IN_USE"], [{ placeId: vera.placeId }, "MEDIA_NOT_FOUND"],
      ];
      const before = await vera.read("unit", { id: rack });
      await world().standing(vera.accountId, "SAFETY_SUSPENDED");
      await refused(vera.run({ kind: "change_unit", ...command }), "STORAGE_NOT_FOUND");
      for (const [repair, code] of repairs) {
        if (code === "STORAGE_UNIT_STALE") await world().standing(vera.accountId, null);
        Object.assign(command, repair);
        await refused(vera.run({ kind: "change_unit", ...command }), code);
      }
      expect(await vera.read("unit", { id: rack })).toEqual(before);
      await vera.run({ kind: "change_unit", ...command, photo: null });
      expect(await seen(vera, rack)).toMatchObject({ name: "New", filled: 3 });
    });

    it("for a deleted one, and for bottles", async () => {
      const vera = await person();
      const shelf = await world().addPlace(vera, "Shelf", vera.placeId);
      const rack = await unit(vera, [row(2)]);
      const [placed, late] = await bottles(vera, 2);
      const [opened, elsewhere] = await bottles(vera, 2, {}, shelf);
      await put(vera, rack, [placed, at(1, 1)]);
      await world().stock(opened, { kind: "open" });
      await refused(remove(vera, nobody, 9, 9), "STORAGE_NOT_FOUND");
      await refused(remove(vera, rack, 9, 9), "STORAGE_UNIT_STALE");
      await refused(remove(vera, rack, 9), "STORAGE_COUNT_CHANGED");
      // The second bottle's slot is taken, which is only seen when nothing is wrong with the first.
      const send = (bottleId: string, start: Address | null, to: Address, unitId = rack, version = 1) => arrange(vera, unitId, [
        { bottleId, from: start && { unitId: rack, ...start }, to }, { bottleId: late, from: null, to: at(1, 1) },
      ], version);
      await refused(send(nobody, at(1, 1), at(2, 1), nobody, 2), "STORAGE_NOT_FOUND");
      await refused(send(nobody, at(1, 1), at(2, 1), rack, 2), "STORAGE_UNIT_STALE");
      await refused(send(nobody, at(1, 1), at(2, 1)), "STORAGE_REQUEST_INVALID");
      await refused(send(nobody, at(1, 1), at(1, 2)), "STORAGE_NOT_FOUND");
      await refused(send(opened, at(1, 1), at(1, 2)), "STORAGE_BOTTLE_MOVED");
      await refused(send(opened, null, at(1, 2)), "STORAGE_BOTTLE_NOT_SEALED");
      await refused(send(elsewhere, null, at(1, 2)), "STORAGE_BOTTLE_ELSEWHERE");
      await world().stock(elsewhere, { kind: "move", placeId: vera.placeId });
      await refused(send(elsewhere, null, at(1, 2)), "STORAGE_SLOT_TAKEN");
      expect(await inside(vera, rack)).toEqual([[placed, at(1, 1)]]);
    });
  });
}

describe("the storage port in memory", () => {
  storageRules(createFakeStorage);
});

/** What the live tests can't do through the port, or only with more commands than one hour allows. */
describe("the fake alone", () => {
  const { world, person, bottles, unit, seen, put, remove, past } = stage(createFakeStorage);

  it("empties the slot when a sealed bottle is finished in one step, or taken out and put back", async () => {
    const vera = await person();
    const rack = await unit(vera, [row(2)]);
    const [done, out] = await bottles(vera, 2);
    await put(vera, rack, [done, at(1, 1)], [out, at(1, 2)]);
    await world().stock(done, { kind: "finish" });
    for (const kind of ["retire", "put back"] as const) await world().stock(out, { kind });
    expect((await past(done)).at(-1)).toMatchObject({ kind: "left", reason: "finished", bottleVersion: 1 });
    expect((await past(out)).map(({ reason }) => reason)).toEqual([null, "retired"]);
    expect((await vera.read("find", { text: "exemple" })).rows).toMatchObject([{ bottle: { bottleId: out }, bottleVersion: 2, spot: null }]);
  });

  it("is closed to someone who is signed in and has no cellar", async () => {
    const vera = await person();
    await refused(hands(world(), crypto.randomUUID(), vera.tenantId).read("units", {}), "STORAGE_CELLAR_CLOSED");
  });

  it("holds 100 units in a cellar", async () => {
    const [vera, otto] = [await person(), await person()];
    for (let made = 0; made < STORAGE_UNITS_MAX; made += 1) await unit(vera, [row(1)]);
    await refused(unit(vera, [row(1)], { placeId: nobody }), "STORAGE_NOT_FOUND");
    await refused(unit(vera, [row(1)], { photo: { mediaId: nobody, description: null, corners: null } }), "STORAGE_TOO_MANY_UNITS");
    await unit(otto, [row(1)]);
    const [first] = (await vera.read("units", {})).units;
    await remove(vera, first.unitId);
    await unit(vera, [row(1)]);
  });

  it("keeps its own copy of what it was given and of what it answers", async () => {
    const vera = await person();
    const rows = [row(2)];
    const rack = await unit(vera, rows);
    rows[0].columns = 9;
    (await seen(vera, rack)).rows[0].columns = 9;
    expect(slotCount((await seen(vera, rack)).rows)).toBe(2);
  });

  it("refuses a request that the schema doesn't take", async () => {
    const vera = await person();
    const port = world().reader(vera.accountId);
    const refusal = { ok: false, refusal: "STORAGE_REQUEST_INVALID" };
    expect(await port.run({} as never)).toEqual(refusal);
    expect(await port.read({ view: "find", tenantId: vera.tenantId, text: " " })).toEqual(refusal);
  });
});
