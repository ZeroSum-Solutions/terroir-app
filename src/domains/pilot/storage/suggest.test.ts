import { describe, expect, it } from "vitest";

import { hasSlot, STORAGE_ARRANGE_MAX, storageCommandSchema, type Address, type Row, type StoredBottle } from "./port";
import { slotCount } from "./rules";
import { compareScores, scorePlaces, suggestPlaces, suggestPlacesInTurns, type Place } from "./suggest";

let made = 0;
const newId = () => { made += 1; return `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`; };
const row = (columns: number, more: Partial<Row> = {}): Row => ({ columns, holds: 1, pile: false, missing: [], height: 10, ...more });
const times = <T>(amount: number, make: (index: number) => T): T[] => Array.from({ length: amount }, (_, index) => make(index));
const bottle = (wineName: string, producerName = "Test producer"): StoredBottle => ({
  bottleId: newId(), packageId: `${producerName}/${wineName}`, producerName, wineName, vintageKind: "year", vintageYear: 2019, volumeMl: 750,
});
const at = (one: number, column: number, place: number | null = 1): Address => ({ row: one, column, place });
const inSlot = (one: StoredBottle, address: Address) => ({ bottle: one, ...address });
const keyOf = ({ row: one, column, place }: Address) => `${one}/${column}/${place}`;
/** Which wine goes where, as "Red 1/2/1". */
const said = (places: readonly Place[], loose: readonly StoredBottle[]) =>
  places.map(({ bottleId, to }) => `${loose.find((one) => one.bottleId === bottleId)!.wineName} ${keyOf(to)}`);
/** How many openings lie between the first and the last one of these, across and down. */
const reachOf = (places: readonly Place[], loose: readonly StoredBottle[], wineName: string) => {
  const spots = places.filter(({ bottleId }) => loose.find((one) => one.bottleId === bottleId)!.wineName === wineName).map(({ to }) => to);
  const [rows, columns] = [spots.map((spot) => spot.row), spots.map((spot) => spot.column)];
  return Math.max(...rows) - Math.min(...rows) + Math.max(...columns) - Math.min(...columns);
};
/** The free slots in order, as the sheet of one opening fills them. */
function inOrder(rows: readonly Row[], bottles: readonly Address[], loose: readonly StoredBottle[]): Place[] {
  const free = rows.flatMap(({ columns, missing, holds, pile }, index) => times(columns, (column) => column + 1).filter((column) => !missing.includes(column)).flatMap((column) => {
    const here = bottles.filter((one) => one.row === index + 1 && one.column === column);
    return pile ? times(holds - here.length, () => at(index + 1, column, null))
      : times(holds, (place) => at(index + 1, column, place + 1)).filter(({ place }) => !here.some((one) => one.place === place));
  }));
  return loose.slice(0, Math.min(free.length, STORAGE_ARRANGE_MAX)).map(({ bottleId }, index) => ({ bottleId, to: free[index] }));
}

/** Made-up units of every kind, some nearly full. The wines come in a fixed pattern, so each run is the same. */
const deep = (columns: number, holds: number, missing: number[] = []) => row(columns, { holds, missing });
const pile = (columns: number, holds: number, missing: number[] = []) => row(columns, { holds, pile: true, missing });
const UNITS: [string, Row[], { filled: number; loose: number }][] = [
  ["an empty rack", times(4, () => row(6)), { filled: 0, loose: 15 }],
  ["a rack with gaps", [row(6, { missing: [2, 5] }), row(4, { missing: [1] }), row(6)], { filled: 5, loose: 8 }],
  ["a fridge two and three deep", [deep(5, 2), deep(5, 2, [3]), deep(4, 3)], { filled: 11, loose: 14 }],
  ["piles", [pile(3, 12, [2]), pile(2, 6), row(5)], { filled: 14, loose: 20 }],
  ["a rack with more bottles than room", times(4, () => row(5)), { filled: 15, loose: 12 }],
  ["a fridge with more bottles than room", times(3, () => deep(4, 3)), { filled: 28, loose: 20 }],
  ["one slot", [row(1)], { filled: 0, loose: 3 }],
  ["a full unit", [row(3)], { filled: 3, loose: 2 }],
  ["more than one command takes", times(10, () => row(14)), { filled: 9, loose: 120 }],
];
function fill(rows: Row[], { filled, loose }: { filled: number; loose: number }) {
  const wine = (index: number) => { const kind = (index * index + 3 * index) % 7; return bottle(`Wine ${kind}`, `Producer ${kind % 3}`); };
  const slots = rows.flatMap(({ columns, missing, holds, pile: loosely }, index) => times(columns, (column) => column + 1).filter((column) => !missing.includes(column))
    .flatMap((column) => times(holds, (place) => at(index + 1, column, loosely ? null : place + 1))));
  // Every third one first, so there are holes everywhere.
  const order = [0, 1, 2].flatMap((part) => slots.filter((_, index) => index % 3 === part));
  return { bottles: order.slice(0, filled).map((address, index) => inSlot(wine(index), address)), loose: times(loose, wine) };
}

describe.each(UNITS)("in %s", (_name, rows, amounts) => {
  const { bottles, loose } = fill(rows, amounts);
  const places = suggestPlaces(rows, bottles, loose);

  it("each bottle goes in a free slot of its own, and as many go in as fit", () => {
    expect(places).toHaveLength(Math.min(loose.length, slotCount(rows) - bottles.length, STORAGE_ARRANGE_MAX));
    expect(new Set(places.map(({ bottleId }) => bottleId)).size).toBe(places.length);
    expect(places.every(({ bottleId }) => loose.some((one) => one.bottleId === bottleId))).toBe(true);
    expect(places.every(({ to }) => hasSlot(rows, to))).toBe(true);
    const all = [...bottles, ...places.map(({ to }) => to)];
    const numbered = all.filter(({ place }) => place !== null).map(keyOf);
    expect(new Set(numbered).size).toBe(numbered.length);
    for (const spot of all.filter(({ place }) => place === null)) {
      expect(all.filter((one) => keyOf(one) === keyOf(spot)).length).toBeLessThanOrEqual(rows[spot.row - 1].holds);
    }
  });
  it("the port takes it as one command", () => {
    if (places.length === 0) return;
    const command = { kind: "arrange", unitId: newId(), expectedVersion: 1, moves: places.map(({ bottleId, to }) => ({ bottleId, from: null, to })) };
    expect(storageCommandSchema.safeParse(command).success).toBe(true);
  });
  it("it is the same each time, and not worse than the free slots in order", () => {
    expect(suggestPlaces(rows, bottles, loose)).toEqual(places);
    const [suggested, plain] = [places, inOrder(rows, bottles, loose)].map((some) => scorePlaces(rows, bottles, loose, some));
    expect(suggested.placed).toBe(plain.placed);
    expect(compareScores(suggested, plain)).toBeLessThanOrEqual(0);
  });
});

describe("in turns", () => {
  const { signal } = new AbortController();
  it.each(UNITS)("gives the same answer in %s", async (_name, rows, amounts) => {
    const { bottles, loose } = fill(rows, amounts);
    expect(await suggestPlacesInTurns(signal, rows, bottles, loose)).toEqual(suggestPlaces(rows, bottles, loose));
  });
  it("lets the page go on in between, in the largest rack with a hundred wines", async () => {
    const [rows, loose] = [times(30, () => row(40)), times(100, (index) => bottle(`Wine ${index}`, `Producer ${index % 40}`))];
    let turns = 0;
    const clock = setInterval(() => { turns += 1; }, 0);
    const places = await suggestPlacesInTurns(signal, rows, [], loose);
    clearInterval(clock);
    expect(places).toHaveLength(100);
    expect(turns).toBeGreaterThan(5);
  });
  it("stops when nobody waits for it any more", async () => {
    const stop = new AbortController();
    const wait = suggestPlacesInTurns(stop.signal, times(30, () => row(40)), [], times(100, (index) => bottle(`Wine ${index}`)));
    stop.abort();
    expect(await wait).toBeNull();
  });
});

describe("what goes together", () => {
  it("puts a wine beside the bottles of it that are there", () => {
    const loose = [bottle("Red"), bottle("Red")];
    const bottles = [inSlot(bottle("White", "Another producer"), at(1, 1)), inSlot(bottle("Red"), at(3, 5))];
    const spots = suggestPlaces(times(4, () => row(6)), bottles, loose).map(({ to }) => Math.abs(to.row - 3) + Math.abs(to.column - 5));
    expect(Math.min(...spots)).toBe(1);
    expect(Math.max(...spots)).toBeLessThanOrEqual(2);
  });
  it("keeps the bottles of each wine side by side, whatever order they come in", () => {
    const loose = times(12, (index) => bottle(["Red", "White", "Rosé"][index % 3], `Producer ${index % 3}`));
    const places = suggestPlaces(times(3, () => row(4)), [], loose);
    // Four in a square reach one down and one across, and four in a row reach three.
    expect(["Red", "White", "Rosé"].map((name) => reachOf(places, loose, name)).every((reach) => reach <= 3)).toBe(true);
  });
  it("takes a wine that was saved twice for one wine", () => {
    const loose = [{ ...bottle("Red"), packageId: "one" }, { ...bottle("Red"), packageId: "two" }];
    expect(scorePlaces([row(6)], [], loose, [{ bottleId: loose[0].bottleId, to: at(1, 1) }, { bottleId: loose[1].bottleId, to: at(1, 6) }]).wine).toBe(5);
  });
  it("puts no wine behind another one while there is room", () => {
    const loose = [bottle("Red"), bottle("White"), bottle("Red"), bottle("White")];
    const places = suggestPlaces([deep(4, 2)], [inSlot(bottle("Old", "Another producer"), at(1, 1, 1))], loose);
    expect(places.every(({ to }) => to.column !== 1)).toBe(true);
    const wines = new Map<number, Set<string>>();
    for (const one of said(places, loose)) {
      const [name, spot] = one.split(" ");
      const column = Number(spot.split("/")[1]);
      wines.set(column, new Set([...wines.get(column) ?? [], name]));
    }
    expect([...wines.values()].every((names) => names.size === 1)).toBe(true);
  });
  it("puts a bottle behind its own wine and not behind another", () => {
    const loose = [bottle("White")];
    const bottles = [inSlot(bottle("Red"), at(1, 1, 1)), inSlot(bottle("White"), at(1, 3, 1))];
    expect(said(suggestPlaces([deep(3, 2, [2])], bottles, loose), loose)).toEqual(["White 1/3/2"]);
  });
  it("keeps a producer near, once every wine is together", () => {
    const loose = [bottle("One", "North"), bottle("Two", "South")];
    const bottles = [inSlot(bottle("Three", "South"), at(1, 1)), inSlot(bottle("Four", "North"), at(1, 8))];
    expect(said(suggestPlaces([row(8)], bottles, loose), loose).sort()).toEqual(["One 1/7/1", "Two 1/2/1"]);
  });
  it("uses the fewest openings when nothing else is at stake", () => {
    const loose = times(4, () => bottle("Red"));
    const places = suggestPlaces([pile(3, 4)], [inSlot(bottle("Old", "Another producer"), at(1, 1, null))], loose);
    expect(new Set(places.map(({ to }) => to.column)).size).toBe(1);
  });
  it("has nothing to say without a free slot or a loose bottle", () => {
    expect(suggestPlaces([row(1)], [inSlot(bottle("Red"), at(1, 1))], [bottle("White")])).toEqual([]);
    expect(suggestPlaces([row(1)], [], [])).toEqual([]);
  });
});

describe("the score", () => {
  const rows = [row(6), deep(3, 3)];
  const score = (bottles: Parameters<typeof scorePlaces>[1], some: [StoredBottle, Address][]) =>
    scorePlaces(rows, bottles, some.map(([one]) => one), some.map(([{ bottleId }, to]) => ({ bottleId, to })));

  it("counts how far a wine and a producer reach, and the openings", () => {
    expect(score([], [[bottle("Red"), at(1, 1)], [bottle("Red"), at(2, 3)], [bottle("White"), at(1, 6)]])).toEqual({ placed: 3, wine: 3, producer: 6, openings: 3 });
  });
  it("goes on to the nearest bottle that was there, and no further", () => {
    const there = [inSlot(bottle("Red"), at(1, 1)), inSlot(bottle("Red"), at(1, 5))];
    expect(score(there, [[bottle("Red"), at(1, 6)]])).toEqual({ placed: 1, wine: 1, producer: 1, openings: 1 });
  });
  it("counts two for each bottle that is newly hidden, one that was there too", () => {
    const [white, old] = [bottle("White", "Another producer"), inSlot(bottle("Old", "Old producer"), at(2, 1, 2))];
    expect(score([old], [[white, at(2, 1, 1)]]).wine).toBe(2);
    expect(score([old], [[white, at(2, 1, 3)]]).wine).toBe(2);
    expect(score([old, inSlot(bottle("Older", "Old producer"), at(2, 1, 1))], [[white, at(2, 1, 3)]]).wine).toBe(2);
    expect(score([], [[bottle("Red"), at(2, 1, 1)], [bottle("Red"), at(2, 1, 2)]]).wine).toBe(0);
  });
  it("puts the goals in order", () => {
    const [base, worse] = [{ placed: 5, wine: 5, producer: 5, openings: 5 }, 9_999];
    expect(compareScores({ ...base, placed: 6, wine: worse, producer: worse, openings: worse }, base)).toBeLessThan(0);
    expect(compareScores({ ...base, wine: 4, producer: worse, openings: worse }, base)).toBeLessThan(0);
    expect(compareScores({ ...base, producer: 4, openings: worse }, base)).toBeLessThan(0);
    expect(compareScores({ ...base, openings: 4 }, base)).toBeLessThan(0);
    expect(compareScores(base, { ...base })).toBe(0);
  });
});
