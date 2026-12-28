import { beforeEach, describe, expect, it } from "vitest";

import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import { createFakeBottles, type FakeAccount, type FakeBottles, type NewBottles } from "./fake";
import {
  BOTTLES_PAGE_LIMIT, bottlesViewAnswerSchema, CLAIMS_MAX, finishCommands, matchBottleReceipt, orderHistory, undoCommand,
  type BottleCommand, type BottleReceipt, type BottlesQuery, type Claim, type HistoryEntry, type OwnBottle, type StockCommand,
} from "./port";

const id = (n: number) => `c0000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const DAY = 86_400_000;
const refused = (refusal: string) => ({ ok: false, refusal });
const HOME = { locationId: id(20), path: ["Home"] };
const CELLAR = { locationId: id(21), path: ["Home", "Basement"] };
const SLOT = { unitId: id(22), unitName: "Hall rack", slotName: "Row 2, column 4" };
const [WINE, OLD, YOUNG] = [id(30), id(31), id(32)];
const TINTO: NewBottles = { wine: { producerName: "Casa Verde", wineName: "Tinto", vintageKind: "year", vintageYear: 2016 }, place: HOME };
const GIFT: Claim = { kind: "gift", when: "2019", words: "For a birthday", source: "memory", confidence: "sure" };

let time: number;
let keys: number;
let fake: FakeBottles;
let ann: FakeAccount, ben: FakeAccount;
let bottle: string;

const nextKey = () => id(1000 + (keys += 1));
const actor = (who: FakeAccount) => who.actorId ?? "";
const send = (who: FakeAccount, command: BottleCommand, operationKey = nextKey()) => fake.as(who.accountId).run({ version: 1, accountId: who.accountId, operationKey, command });
/** Runs a command a day later, and checks that its receipt answers it. */
async function done(command: BottleCommand, who = ann): Promise<BottleReceipt> {
  time += DAY;
  const request = { version: 1, accountId: who.accountId, operationKey: nextKey(), command } as const;
  const answer = await fake.as(who.accountId).run(request);
  if (!answer.ok) throw new Error(answer.refusal);
  expect(matchBottleReceipt(request, answer.value)).toEqual(answer.value);
  expect(answer.value.replayed).toBe(false);
  return answer.value;
}
/** Reads a view and checks its shape. */
async function read<Q extends BottlesQuery>(query: Q, who = ann) {
  const answer = await fake.as(who.accountId).read(query);
  if (!answer.ok) throw new Error(answer.refusal);
  expect(bottlesViewAnswerSchema(query.view).parse({ version: 1, accountId: who.accountId, view: query.view, body: answer.value }).body).toEqual(answer.value);
  return answer.value;
}
const look = async (bottleId = bottle) => (await read({ view: "bottle", id: bottleId })).bottle;
const history = async (bottleId = bottle) => (await read({ view: "bottle", id: bottleId })).rows;
const kinds = async (bottleId = bottle) => (await history(bottleId)).map(({ kind }) => kind);
const open = ({ bottleId, state }: OwnBottle): StockCommand => ({ kind: "open", bottleId, expectedVersion: state.version, preservation: "argon" });
const pour = ({ bottleId, state }: OwnBottle, amountMl = 150): StockCommand => ({ kind: "pour", bottleId, expectedVersion: state.version, remainingMl: state.remainingMl, amountMl });
const tell = (claim = GIFT, bottleId = bottle): BottleCommand => ({ kind: "add_claim", bottleId, claim });

beforeEach(() => {
  time = Date.UTC(2026, 4, 1, 12);
  keys = 0;
  [ann, ben] = [1, 2].map((n): FakeAccount => ({ accountId: id(n), actorId: id(n + 100) }));
  fake = createFakeBottles({ accounts: [ann, ben, { accountId: id(3), actorId: null }], now: () => time });
  [bottle] = fake.add(actor(ann), TINTO);
});

describe("opening and finishing", () => {
  it("opens, pours, throws away and closes, and writes each one down with the bottle as it was then", async () => {
    expect(await look()).toEqual({ bottleId: bottle, ...TINTO, capacityMl: 750, state: { status: "sealed", remainingMl: 750, version: 0 }, gone: false, canService: true, slot: null, page: null });
    const opened = await done(open(await look()));
    expect(opened.state).toEqual({ status: "open", remainingMl: 750, version: 1 });
    const poured = await done(pour(await look()));
    for (const command of finishCommands(await look(), { kind: "waste", reason: "spoiled" })) await done(command);
    expect((await look()).state).toEqual({ status: "closed", remainingMl: 0, version: 4 });
    expect(await send(ann, { kind: "undo", bottleId: bottle, expectedVersion: 4, remainingMl: 0, amountMl: 150, undoesKey: poured.operationKey, sameBottleHere: true })).toEqual(refused("BOTTLES_CHANGED"));
    const at = (day: number) => `2026-05-0${day}T12:00:00.000000Z`;
    expect(await history()).toEqual([
      { kind: "added", entryId: expect.any(String), at: at(1), count: 1, place: HOME, note: "Added by hand" },
      { kind: "open", entryId: opened.entryId, at: at(2), version: 1, preservation: "argon" },
      { kind: "pour", entryId: poured.entryId, at: at(3), version: 2, amountMl: 150, remainingMl: 600, operationKey: poured.operationKey, undone: false },
      { kind: "waste", entryId: expect.any(String), at: at(4), version: 3, amountMl: 600, remainingMl: 0, operationKey: expect.any(String), undone: false, reason: "spoiled" },
      { kind: "close", entryId: expect.any(String), at: at(5), version: 4 },
    ]);
  });

  it("undoes a pour once, and keeps both lines", async () => {
    await done(open(await look()));
    await done(pour(await look(), 100));
    await done(pour(await look(), 50));
    const [, , first] = await history();
    const undo = undoCommand(await look(), first) as Extract<StockCommand, { kind: "undo" }>;
    expect(await send(ann, { ...undo, amountMl: 99 })).toEqual(refused("BOTTLES_UNDO_UNAVAILABLE"));
    expect(await send(ann, { ...undo, amountMl: 700 })).toEqual(refused("BOTTLES_UNDO_UNAVAILABLE"));
    expect(await send(ann, { ...undo, undoesKey: id(5) })).toEqual(refused("BOTTLES_UNDO_UNAVAILABLE"));
    for (const stale of [{ ...undo, expectedVersion: 2 }, { ...undo, remainingMl: 700 }]) expect(await send(ann, stale)).toEqual(refused("BOTTLES_CHANGED"));
    const receipt = await done(undo);
    expect(receipt.state).toEqual({ status: "open", remainingMl: 700, version: 4 });
    expect((await history()).slice(2)).toMatchObject([{ kind: "pour", undone: true }, { kind: "pour", undone: false }, { kind: "undo", amountMl: 100, remainingMl: 700, undoes: first.entryId }]);
    expect(undoCommand(await look(), (await history())[2])).toBeNull();
    expect(await send(ann, { ...undo, expectedVersion: 4, remainingMl: 700 })).toEqual(refused("BOTTLES_UNDO_UNAVAILABLE"));
    // The same undo from another phone's old page: the bottle changed, and that is said first.
    for (const old of [undo, { ...undo, remainingMl: 700 }, { ...undo, expectedVersion: 4 }]) expect(await send(ann, old)).toEqual(refused("BOTTLES_CHANGED"));
  });

  it("undoes wine that was thrown away", async () => {
    await done(open(await look()));
    await done({ ...pour(await look(), 40), kind: "waste", reason: "spilled" } as StockCommand);
    const { state } = await done(undoCommand(await look(), (await history())[2]) as StockCommand);
    expect(state).toEqual({ status: "open", remainingMl: 750, version: 3 });
    expect((await history())[2]).toMatchObject({ kind: "waste", undone: true });
  });

  it("doesn't undo what was poured from another bottle", async () => {
    const [other] = fake.add(actor(ann), TINTO);
    for (const one of [bottle, other]) await done(open(await look(one)));
    await done(pour(await look(other)));
    await done(pour(await look()));
    const wrong = undoCommand(await look(), (await history(other))[2]) as StockCommand;
    expect(await send(ann, wrong)).toEqual(refused("BOTTLES_UNDO_UNAVAILABLE"));
  });

  it("refuses a command for the bottle as it was, or in a state that doesn't fit, and writes nothing", async () => {
    const sealed = await look();
    expect(await send(ann, pour(sealed))).toEqual(refused("BOTTLES_CHANGED"));
    await done(open(sealed));
    const now = await look();
    const close: StockCommand = { kind: "close", bottleId: bottle, expectedVersion: 1 };
    const stale = [open(sealed), open(now), pour({ ...now, state: { ...now.state, version: 2 } }), pour({ ...now, state: { ...now.state, remainingMl: 700 } }), close];
    for (const command of stale) expect(await send(ann, command), command.kind).toEqual(refused("BOTTLES_CHANGED"));
    fake.retire(bottle);
    expect(await send(ann, pour(now))).toEqual(refused("BOTTLES_CHANGED"));
    expect(await look()).toEqual({ ...now, gone: true });
    expect(await kinds()).toEqual(["added", "open"]);
  });

  it("needs the service grant for the ledger, also for a retry, and not for a claim", async () => {
    const [command, key] = [open(await look()), nextKey()];
    expect((await send(ann, command, key)).ok).toBe(true);
    ann.canService = false;
    for (const again of [key, nextKey()]) expect(await send(ann, command, again)).toEqual(refused("BOTTLES_SERVICE_OFF"));
    expect(await send(ann, { ...command, bottleId: id(5) })).toEqual(refused("BOTTLES_NOT_FOUND"));
    expect((await look()).canService).toBe(false);
    await done(tell());
  });
});

describe("taking a sealed bottle out", () => {
  const out = ({ bottleId, state }: OwnBottle): StockCommand => ({ kind: "take_out", bottleId, expectedVersion: state.version, reason: "broken", note: "Fell" });

  it("keeps it sealed and full, says when and why, and empties its slot. Putting it back undoes that, but not the slot", async () => {
    ann.canService = false;
    fake.put(bottle, SLOT);
    const taken = await done(out(await look()));
    expect(taken.state).toEqual({ status: "sealed", remainingMl: 750, version: 1 });
    expect(await look()).toMatchObject({ gone: true, slot: null, place: HOME, state: taken.state });
    const [line, left] = (await history()).slice(-2);
    expect([line, left]).toMatchObject([{ kind: "take_out", entryId: taken.entryId, reason: "broken", note: "Fell", undone: false }, { kind: "left", version: 1, reason: "retired" }]);
    const command = undoCommand(await look(), line)!;
    const back = await done(command);
    expect(await look()).toMatchObject({ gone: false, slot: null, place: HOME, state: { status: "sealed", remainingMl: 750, version: 2 } });
    expect((await history()).filter(({ kind }) => kind.endsWith("k") || kind.endsWith("out"))).toMatchObject([{ undone: true }, { kind: "put_back", entryId: back.entryId, undoes: taken.entryId }]);
    // It is here now, whichever version the person saw.
    expect(await send(ann, { ...command, expectedVersion: 2 } as StockCommand)).toEqual(refused("BOTTLES_CHANGED"));
    expect(await send(ann, command)).toEqual(refused("BOTTLES_CHANGED"));
  });

  it("finds the key of a retry while the bottle is gone, once it knows whose bottle it is", async () => {
    const [key, command] = [nextKey(), out(await look())];
    await send(ann, command, key);
    expect(await send(ann, command, key)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(await send(ann, { ...command, expectedVersion: 7 }, key)).toEqual(refused("BOTTLES_KEY_CONFLICT"));
    expect(await send(ann, { ...command, bottleId: id(5) }, key)).toEqual(refused("BOTTLES_NOT_FOUND"));
    expect(await send(ann, command)).toEqual(refused("BOTTLES_CHANGED"));
    for (const who of [ann, ben]) expect(await send(who, { ...command, bottleId: who === ann ? id(5) : bottle })).toEqual(refused("BOTTLES_NOT_FOUND"));
  });

  it("is refused for a bottle that was opened, and undoes only the last event", async () => {
    await done(open(await look()));
    expect(await send(ann, out(await look()))).toEqual(refused("BOTTLES_CHANGED"));
    fake.retire(bottle);
    expect(await send(ann, { kind: "put_back", bottleId: bottle, expectedVersion: 1, undoesKey: nextKey(), sameBottleHere: true })).toEqual(refused("BOTTLES_CHANGED"));
    [bottle] = fake.add(actor(ann), TINTO);
    const [first, second] = [nextKey(), nextKey()];
    await send(ann, out(await look()), first);
    await done(undoCommand(await look(), (await history()).at(-1)!)!);
    await send(ann, out(await look()), second);
    const back = (undoesKey: string): StockCommand => ({ kind: "put_back", bottleId: bottle, expectedVersion: 3, undoesKey, sameBottleHere: true });
    expect(await send(ann, back(first))).toEqual(refused("BOTTLES_UNDO_UNAVAILABLE"));
    expect((await send(ann, back(second))).ok).toBe(true);
    // A bottle that was retired in another way has no taking out to undo.
    fake.retire(bottle);
    expect(await send(ann, { ...back(second), expectedVersion: 4 })).toEqual(refused("BOTTLES_UNDO_UNAVAILABLE"));
  });
});

describe("correcting the year of a wine", () => {
  const correct = (vintageYear: number, seen: number, bottleId = bottle): BottleCommand =>
    ({ kind: "correct_year", bottleId, vintageKind: "year", vintageYear, seen: { vintageKind: "year", vintageYear: seen } });

  it("goes for every bottle that was added under it, says how many, and keeps the old year in each history", async () => {
    const [second, third] = fake.add(actor(ann), { ...TINTO, count: 2 });
    const [larger] = fake.add(actor(ann), { ...TINTO, capacityMl: 1500 });
    const [others] = fake.add(actor(ben), TINTO);
    fake.retire(third);
    expect(await read({ view: "bottle", id: bottle })).toMatchObject({ sameWine: 3 });
    const receipt = await done(correct(2018, 2016, second));
    expect(receipt).toMatchObject({ state: null, bottles: 3 });
    for (const one of [bottle, second, third]) {
      expect((await look(one)).wine.vintageYear).toBe(2018);
      expect((await history(one)).at(-1)).toMatchObject({ kind: "year", entryId: receipt.entryId, before: { vintageKind: "year", vintageYear: 2016 }, after: { vintageKind: "year", vintageYear: 2018 } });
    }
    expect([(await look()).state.version, (await look(larger)).wine.vintageYear]).toEqual([0, 2016]);
    expect((await fake.as(ben.accountId).read({ view: "bottle", id: others }))).toMatchObject({ value: { bottle: { wine: { vintageYear: 2016 } } } });
    // One that is added later has the new year, and nothing to say about the old one.
    const [later] = fake.add(actor(ann), TINTO);
    expect([(await look(later)).wine.vintageYear, await kinds(later), (await read({ view: "bottle", id: later })).sameWine]).toEqual([2018, ["added"], 4]);
  });

  it("takes the bottles from the old vintage of a wine page, and leaves them on the page", async () => {
    const [linked] = fake.add(actor(ann), { ...TINTO, page: { wineId: WINE, editionId: OLD } });
    await done(correct(2018, 2016));
    const of = async (editionId?: string) => (await read({ view: "wine", wineId: WINE, ...(editionId && { editionId }) })).rows.map(({ bottleId }) => bottleId);
    expect([(await look(linked)).page, await of(OLD), await of(), (await look()).page]).toEqual([{ wineId: WINE, editionId: null }, [], [linked], null]);
  });

  it("needs no service grant, and takes a bottle that is finished or gone", async () => {
    ann.canService = false;
    await done(correct(2017, 2016));
    ann.canService = true;
    for (const command of finishCommands(await look(), { kind: "pour" })) await done(command);
    await done(correct(2018, 2017));
    fake.retire(bottle);
    await done(correct(2019, 2018));
    expect((await look()).wine.vintageYear).toBe(2019);
  });

  it("goes by the kind of vintage too: not known isn't the same as none", async () => {
    const [unknown, none] = [{ vintageKind: "unknown", vintageYear: null }, { vintageKind: "non_vintage", vintageYear: null }] as const;
    const [old] = fake.add(actor(ann), { ...TINTO, wine: { ...TINTO.wine, ...unknown } });
    await done({ kind: "correct_year", bottleId: old, ...none, seen: unknown });
    expect(await send(ann, { ...correct(2016, 2016, old), seen: unknown } as BottleCommand)).toEqual(refused("BOTTLES_CHANGED"));
    await done({ ...correct(2016, 2016, old), seen: none } as BottleCommand);
    expect((await history(old)).slice(1)).toMatchObject([{ before: unknown, after: none }, { before: none, after: { vintageKind: "year", vintageYear: 2016 } }]);
  });

  it("looks whose bottle it is first, then for the key, the vintage on the page and the date", async () => {
    const key = nextKey();
    await send(ann, correct(2018, 2016), key);
    expect(await send(ann, correct(2027, 2016, id(99)), key)).toEqual(refused("BOTTLES_NOT_FOUND"));
    expect(await send(ann, correct(2027, 2016), key)).toEqual(refused("BOTTLES_KEY_CONFLICT"));
    expect(await send(ann, correct(2027, 2016))).toEqual(refused("BOTTLES_CHANGED"));
  });

  it("refuses a year that isn't the one on the page, or is still to come, and gives a retry its first answer", async () => {
    const [key, command] = [nextKey(), correct(2018, 2016)];
    const first = await send(ann, command, key);
    expect(await send(ann, correct(2017, 2016))).toEqual(refused("BOTTLES_CHANGED"));
    expect(await send(ann, command, key)).toEqual({ ok: true, value: { ...(first as { value: BottleReceipt }).value, replayed: true } });
    expect(await send(ann, correct(2027, 2018))).toEqual(refused("BOTTLES_DATE_AHEAD"));
    expect((await send(ann, correct(2026, 2018))).ok).toBe(true);
    expect(await send(ben, correct(2018, 2026))).toEqual(refused("BOTTLES_NOT_FOUND"));
    expect((await kinds()).filter((kind) => kind === "year")).toHaveLength(2);
  });
});

describe("where the bottle was", () => {
  it("shows every place and slot with the words of that day, and the stock event before the slot that it emptied", async () => {
    const put = (slot = SLOT) => { time += DAY; fake.put(bottle, slot); };
    put();
    expect((await look()).slot).toEqual(SLOT);
    put({ ...SLOT, slotName: "Row 1, column 1" });
    fake.move(bottle, CELLAR);
    expect(await look()).toMatchObject({ place: CELLAR, slot: null, state: { version: 1 } });
    put();
    await done(open(await look()));
    expect((await look()).slot).toBeNull();
    expect(() => put()).toThrow("only a sealed bottle");
    for (const command of finishCommands(await look(), { kind: "pour" })) await done(command);
    const at = (version: number, words: object) => ({ version, ...words });
    expect((await history()).slice(1)).toMatchObject([
      at(0, { kind: "placed", ...SLOT }), at(0, { kind: "left", ...SLOT, reason: "owner" }), at(0, { kind: "placed", slotName: "Row 1, column 1" }),
      at(1, { kind: "move", from: HOME, to: CELLAR }), at(1, { kind: "left", slotName: "Row 1, column 1", reason: "moved" }), at(1, { kind: "placed" }),
      at(2, { kind: "open" }), at(2, { kind: "left", reason: "opened" }),
      at(3, { kind: "pour" }), at(4, { kind: "close" }),
    ]);
  });

  it("empties the slot of a sealed bottle that is retired", async () => {
    fake.put(bottle, SLOT);
    fake.retire(bottle);
    expect((await look()).slot).toBeNull();
    expect((await history()).slice(1)).toMatchObject([{ kind: "placed", ...SLOT }, { kind: "left", ...SLOT, reason: "retired" }]);
  });

  it("keeps the order of slot changes that come in one instant, and gives the two lines of one change one time", async () => {
    const other = { ...SLOT, slotName: "Row 1, column 1" };
    for (const slot of [SLOT, other, null, SLOT]) fake.put(bottle, slot);
    const lines = (await history()).slice(1) as Extract<HistoryEntry, { kind: "placed" | "left" }>[];
    expect(lines.map(({ kind, slotName }) => [kind, slotName])).toEqual([
      ["placed", SLOT.slotName], ["left", SLOT.slotName], ["placed", other.slotName], ["left", other.slotName], ["placed", SLOT.slotName],
    ]);
    expect(lines[1].at).toBe(lines[2].at);
    expect(new Set(lines.map(({ at }) => at)).size).toBe(4);
    fake.put(bottle, null);
    expect((await look()).slot).toBeNull();
  });

  it("moves only a sealed bottle, to another place", async () => {
    expect(() => fake.move(bottle, HOME)).toThrow();
    await done(open(await look()));
    expect(() => fake.move(bottle, CELLAR)).toThrow();
    expect(await kinds()).toEqual(["added", "open"]);
  });

  it("gives bottles that were added together one receipt and their own history", async () => {
    const [one, two] = fake.add(actor(ann), { ...TINTO, count: 2, note: "From a gift box" });
    await done(open(await look(one)));
    const [receipt] = await history(two);
    expect(receipt).toMatchObject({ kind: "added", count: 2, note: "From a gift box" });
    expect((await history(one))[0]).toEqual(receipt);
    expect([await kinds(one), await kinds(two)]).toEqual([["added", "open"], ["added"]]);
    const [magnum] = fake.add(actor(ann), { ...TINTO, capacityMl: 1500 });
    expect(await look(magnum)).toMatchObject({ capacityMl: 1500, state: { remainingMl: 1500 } });
  });
});

describe("what the owner says about the past", () => {
  it("keeps every version of a claim, at the place of its newest date, and changes no stock", async () => {
    const before = await look();
    const first = await done(tell());
    const { state } = await done({ kind: "correct_claim", bottleId: bottle, entryId: first.entryId, claim: { ...GIFT, when: "2018-12", confidence: "likely" } });
    const second = await done(tell({ ...GIFT, kind: "stored", when: "2018-12-24", words: null }));
    const last = (await history())[0];
    expect(state).toBeNull();
    expect(await kinds()).toEqual(["claim", "claim", "added"]);
    expect(last).toMatchObject({ at: "2026-05-03T12:00:00.000000Z", said: { when: "2018-12", confidence: "likely" }, takenBackAt: null, earlier: [{ entryId: first.entryId, at: "2026-05-02T12:00:00.000000Z", said: GIFT }] });
    await done({ kind: "take_back_claim", bottleId: bottle, entryId: last.entryId });
    expect(await history()).toMatchObject([{ ...last, takenBackAt: "2026-05-05T12:00:00.000000Z" }, { entryId: second.entryId, takenBackAt: null, earlier: [] }, {}]);
    expect(await look()).toEqual(before);
  });

  it("lets one of two changes win", async () => {
    const { entryId } = await done(tell());
    const [other] = fake.add(actor(ann), TINTO);
    const change = { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, words: "Changed" } } as const;
    const back = { kind: "take_back_claim", bottleId: bottle, entryId } as const;
    expect(await send(ann, { ...back, bottleId: other })).toEqual(refused("BOTTLES_CLAIM_CHANGED"));
    expect(await send(ann, { ...back, entryId: (await history())[1].entryId })).toEqual(refused("BOTTLES_CLAIM_CHANGED"));
    const newer = await done(change);
    for (const late of [change, back]) expect(await send(ann, late)).toEqual(refused("BOTTLES_CLAIM_CHANGED"));
    await done({ ...back, entryId: newer.entryId });
    for (const late of [change, back]) expect(await send(ann, { ...late, entryId: newer.entryId })).toEqual(refused("BOTTLES_CLAIM_CHANGED"));
  });

  it("stops at the limit, corrections included, but still takes back", async () => {
    await done({ kind: "take_back_claim", bottleId: bottle, entryId: (await done(tell({ ...GIFT, when: null }))).entryId });
    let { entryId } = await done(tell());
    for (let count = 2; count < CLAIMS_MAX; count += 1) ({ entryId } = await done({ kind: "correct_claim", bottleId: bottle, entryId, claim: GIFT }));
    const { at, earlier } = (await history())[1] as Extract<HistoryEntry, { kind: "claim" }>;
    const times = [...earlier.map((row) => row.at), at];
    expect([times.length, times]).toEqual([CLAIMS_MAX - 1, [...times].sort()]);
    const change = { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, when: "2099" } } as const;
    expect(await send(ann, { ...change, entryId: id(5) })).toEqual(refused("BOTTLES_CLAIM_CHANGED"));
    for (const command of [tell(), change]) expect(await send(ann, command)).toEqual(refused("BOTTLES_CLAIMS_FULL"));
    await done({ kind: "take_back_claim", bottleId: bottle, entryId });
    expect(await send(ann, tell())).toEqual(refused("BOTTLES_CLAIMS_FULL"));
    const [other] = fake.add(actor(ann), TINTO);
    await done(tell(GIFT, other));
  });

  it("refuses a date to come and takes a claim on a bottle that is finished or gone", async () => {
    const { entryId } = await done(tell());
    const ahead = { ...GIFT, when: "2026-06" };
    for (const command of [tell(ahead), { kind: "correct_claim", bottleId: bottle, entryId, claim: ahead } as const]) expect(await send(ann, command)).toEqual(refused("BOTTLES_DATE_AHEAD"));
    for (const command of finishCommands(await look(), { kind: "pour" })) await done(command);
    await done(tell({ ...GIFT, when: null }));
    fake.retire(bottle);
    await done(tell({ ...GIFT, when: null }));
    expect(await kinds()).toEqual(["claim", "claim", "claim", "added", "open", "pour", "close"]);
  });
});

describe("retries", () => {
  it("gives the first answer again, whatever happened since, and saves nothing twice", async () => {
    const commands = [open(await look()), tell()];
    const [key, first] = [nextKey(), [] as unknown[]];
    // One key may name a stock command and a claim: they are kept apart.
    for (const command of commands) first[commands.indexOf(command)] = await send(ann, command, key);
    await done(pour(await look()));
    const { entryId } = (await history())[0];
    await done({ kind: "take_back_claim", bottleId: bottle, entryId });
    fake.retire(bottle);
    const before = await history();
    for (const [index, command] of commands.entries()) {
      const { value } = first[index] as { value: BottleReceipt };
      expect(value.replayed).toBe(false);
      for (let turn = 0; turn < 2; turn += 1) {
        const again = await send(ann, command, key);
        expect(again).toEqual({ ok: true, value: { ...value, replayed: true } });
        if (again.ok) again.value.command.bottleId = id(5); // a caller's change stays with the caller
      }
    }
    expect(await history()).toEqual(before);
  });

  it("refuses a key that named another command, but only for the same person and after a success", async () => {
    const [stock, said, free] = [nextKey(), nextKey(), nextKey()];
    await send(ann, open(await look()), stock);
    await send(ann, tell(), said);
    expect(await send(ann, pour(await look()), stock)).toEqual(refused("BOTTLES_KEY_CONFLICT"));
    expect(await send(ann, tell({ ...GIFT, words: null }), said)).toEqual(refused("BOTTLES_KEY_CONFLICT"));
    // A corrected year is an operation of the ledger. A claim isn't.
    const year = (vintageYear: number, before: number): BottleCommand => ({ kind: "correct_year", bottleId: bottle, vintageKind: "year", vintageYear, seen: { vintageKind: "year", vintageYear: before } });
    expect(await send(ann, year(2017, 2016), stock)).toEqual(refused("BOTTLES_KEY_CONFLICT"));
    expect((await send(ann, year(2017, 2016), said)).ok).toBe(true);
    expect(await send(ann, pour(await look()), said)).toEqual(refused("BOTTLES_KEY_CONFLICT"));
    expect(await send(ann, pour({ ...(await look()), bottleId: id(5) }), stock)).toEqual(refused("BOTTLES_NOT_FOUND"));
    expect(await send(ann, tell(GIFT, id(5)), said)).toEqual(refused("BOTTLES_KEY_CONFLICT"));
    expect(await send(ann, tell({ ...GIFT, when: "2099" }), free)).toEqual(refused("BOTTLES_DATE_AHEAD"));
    expect((await send(ann, tell(), free)).ok).toBe(true);
    const [other] = fake.add(actor(ben), TINTO);
    for (const command of [{ kind: "open", bottleId: other, expectedVersion: 0, preservation: "none" } as const, tell(GIFT, other)]) {
      expect(await send(ben, command, command.kind === "open" ? stock : said)).toMatchObject({ ok: true, value: { replayed: false } });
    }
  });
});

describe("whose bottle it is", () => {
  it("answers the same for somebody else's bottle and one that doesn't exist", async () => {
    const { entryId } = await done(tell());
    const [other] = fake.add(actor(ben), TINTO);
    for (const [who, bottleId] of [[ben, bottle], [ann, other], [ann, id(5)], [{ accountId: id(3), actorId: null }, bottle]] as const) {
      const all: BottleCommand[] = [
        { kind: "open", bottleId, expectedVersion: 0, preservation: "none" }, { kind: "add_claim", bottleId, claim: GIFT },
        { kind: "correct_claim", bottleId, entryId, claim: GIFT }, { kind: "take_back_claim", bottleId, entryId },
      ];
      for (const command of all) expect(await send(who, command), command.kind).toEqual(refused("BOTTLES_NOT_FOUND"));
      expect(await fake.as(who.accountId).read({ view: "bottle", id: bottleId })).toEqual(refused("BOTTLES_NOT_FOUND"));
    }
    expect(await kinds()).toEqual(["claim", "added"]);
  });

  it("checks who is signed in, then the request, the account on the page and an account that is turned off", async () => {
    const request = { version: 1, accountId: ann.accountId, operationKey: nextKey(), command: open(await look()) } as const;
    const broken = { ...request, command: { ...request.command, tenantId: id(5) } };
    ben.turnedOff = true;
    for (const [reader, sent, refusal] of [
      [null, broken, "SETUP_AUTH_REQUIRED"], [id(9), request, "SETUP_AUTH_REQUIRED"], [ben.accountId, broken, "BOTTLES_REQUEST_INVALID"],
      [ben.accountId, request, ACCOUNT_CHANGED], [ben.accountId, { ...request, accountId: ben.accountId }, "SETUP_ACTOR_DISABLED"],
    ] as const) expect(await fake.as(reader).run(sent), refusal).toEqual(refused(refusal));
    for (const [reader, query, refusal] of [
      [null, { view: "records" }, "SETUP_AUTH_REQUIRED"], [ann.accountId, { view: "all" }, "BOTTLES_REQUEST_INVALID"], [ben.accountId, { view: "records" }, "SETUP_ACTOR_DISABLED"],
    ] as const) expect(await fake.as(reader).read(query as BottlesQuery), refusal).toEqual(refused(refusal));
    expect(await kinds()).toEqual(["added"]);
  });

  it("has nothing for an account that never had an actor", async () => {
    const nobody = { accountId: id(3), actorId: null };
    for (const view of ["records", "gone"] as const) expect(await read({ view }, nobody)).toEqual({ rows: [], next: null });
    expect(await read({ view: "wine", wineId: WINE }, nobody)).toEqual({ counts: { sealed: 0, open: 0, closed: 0 }, rows: [], next: null });
  });
});

describe("pages", () => {
  /** Reads page after page, and runs `between` before each next one. */
  async function pages<Q extends BottlesQuery>(query: Q, between: () => unknown = () => {}) {
    const all: Awaited<ReturnType<typeof read<Q>>>["rows"][] = [];
    for (let after: string | undefined; ;) {
      const { rows, next } = await read({ ...query, ...(after && { after }) });
      all.splice(all.length, 0, rows);
      if (next === null) return all;
      after = next;
      await between();
    }
  }
  const ids = (rows: readonly unknown[]) => (rows as HistoryEntry[]).map(({ entryId }) => entryId);

  it("gives a long history in order, and loses or repeats none of it when something is written in between", async () => {
    const { entryId } = await done(tell());
    await done(open(await look()));
    for (let count = 0; count < 2 * BOTTLES_PAGE_LIMIT; count += 1) await done(pour(await look(), 1));
    const before = await history();
    expect(before).toHaveLength(BOTTLES_PAGE_LIMIT);
    let turn = 0;
    const all = await pages({ view: "bottle", id: bottle }, async () => {
      if ((turn += 1) === 1) await done({ kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, when: "1990" } });
      await done(pour(await look(), 1));
    });
    expect(all.map(({ length }) => length)).toEqual([BOTTLES_PAGE_LIMIT, BOTTLES_PAGE_LIMIT, 5]);
    expect(new Set(ids(all.flat())).size).toBe(all.flat().length);
    const versions = (all.flat() as HistoryEntry[]).flatMap((entry) => ("version" in entry ? [entry.version] : []));
    expect(versions).toEqual(Array.from({ length: 203 }, (_, index) => index + 1));
    // The copy of one's own data ends its pages inside this bottle too.
    const records = (await pages({ view: "records" })).flat() as { entry: HistoryEntry }[];
    expect(records.map(({ entry }) => entry)).toEqual((await pages({ view: "bottle", id: bottle })).flat());
  });

  it("loses nothing after a page that ends on a claim for today, when the day hasn't begun in UTC", async () => {
    time = Date.UTC(2026, 11, 26, 19);
    [bottle] = fake.add(actor(ann), TINTO);
    const say = async (when: string | null) => { time += 60_000; expect((await send(ann, tell({ ...GIFT, when }))).ok).toBe(true); };
    for (let count = 0; count < BOTTLES_PAGE_LIMIT - 2; count += 1) await say(null);
    for (let count = 0; count < 2; count += 1) await say("2026-12-27");
    const all = await pages({ view: "bottle", id: bottle }, async () => { time += 60_000; await send(ann, open(await look())); });
    expect(all[1]).toMatchObject([{ kind: "claim" }, { kind: "open" }]);
  });

  it("goes on from the same place when the last line of a page was corrected", async () => {
    for (let count = 0; count < BOTTLES_PAGE_LIMIT - 2; count += 1) await done(tell({ ...GIFT, when: null }));
    const { entryId } = await done(tell({ ...GIFT, when: "2026-05-02" }));
    await done(open(await look()));
    const all = await pages({ view: "bottle", id: bottle }, async () => {
      // It goes behind the line that comes next, so counting lines would leave that one out.
      await done({ kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, when: new Date(time + DAY).toISOString().slice(0, 10) } });
    });
    expect(all[0]).toHaveLength(BOTTLES_PAGE_LIMIT);
    expect(all[0][BOTTLES_PAGE_LIMIT - 1]).toMatchObject({ entryId });
    expect(all[1]).toMatchObject([{ kind: "open" }, { kind: "claim", earlier: [{ entryId }] }]);
  });

  it("refuses a place in another read", async () => {
    const own = fake.add(actor(ann), { ...TINTO, count: BOTTLES_PAGE_LIMIT, page: { wineId: WINE, editionId: OLD } });
    expect((await read({ view: "wine", wineId: WINE })).next).toBeNull();
    own.push(...fake.add(actor(ann), { ...TINTO, page: { wineId: WINE, editionId: OLD } }));
    const { rows, counts, next } = await read({ view: "wine", wineId: WINE });
    const place = next ?? "";
    expect(counts.sealed).toBe(BOTTLES_PAGE_LIMIT + 1);
    // It goes on from where the last bottle stood, also when that one has another state now.
    await done(open(rows[BOTTLES_PAGE_LIMIT - 1]));
    const left = own.filter((one) => !rows.some(({ bottleId }) => bottleId === one));
    expect((await read({ view: "wine", wineId: WINE, after: place })).rows.map(({ bottleId }) => bottleId)).toEqual(left);
    for (const query of [{ view: "records" }, { view: "gone" }, { view: "wine", wineId: WINE, editionId: OLD }, { view: "bottle", id: bottle }] as BottlesQuery[]) {
      for (const wrong of [place, "made up"]) expect(await fake.as(ann.accountId).read({ ...query, after: wrong })).toEqual(refused("BOTTLES_REQUEST_INVALID"));
    }
    expect(await fake.as(ben.accountId).read({ view: "wine", wineId: WINE, after: place })).toEqual(refused("BOTTLES_REQUEST_INVALID"));
  });

  it("lists the reader's own bottles of a wine: open, sealed, finished, and none that are gone", async () => {
    const own = fake.add(actor(ann), { ...TINTO, count: 6, page: { wineId: WINE, editionId: OLD } }).sort();
    const [young] = fake.add(actor(ann), { ...TINTO, page: { wineId: WINE, editionId: YOUNG } });
    const [loose] = fake.add(actor(ann), { ...TINTO, page: { wineId: WINE, editionId: null } });
    fake.add(actor(ann), { ...TINTO, page: { wineId: id(33), editionId: OLD } });
    fake.add(actor(ben), { ...TINTO, page: { wineId: WINE, editionId: OLD } });
    for (const one of [own[3], own[1]]) await done(open(await look(one)));
    for (const command of finishCommands(await look(own[0]), { kind: "pour" })) await done(command);
    fake.retire(own[2]);
    const of = async (editionId?: string) => {
      const { counts, rows } = await read({ view: "wine", wineId: WINE, ...(editionId && { editionId }) });
      return { counts, rows: rows.map(({ bottleId }) => bottleId) };
    };
    expect(await of(OLD)).toEqual({ counts: { sealed: 2, open: 2, closed: 1 }, rows: [own[1], own[3], own[4], own[5], own[0]] });
    expect(await of(YOUNG)).toEqual({ counts: { sealed: 1, open: 0, closed: 0 }, rows: [young] });
    const all = await of();
    expect([all.counts, all.rows.slice(2, 6)]).toEqual([{ sealed: 4, open: 2, closed: 1 }, [own[4], own[5], young, loose].sort()]);
    expect(await look(own[1])).toEqual((await read({ view: "wine", wineId: WINE })).rows[0]);
  });

  it("lists the bottles that are gone, so one can be put back", async () => {
    const own = fake.add(actor(ann), { ...TINTO, count: BOTTLES_PAGE_LIMIT + 2 }).sort();
    const [theirs] = fake.add(actor(ben), TINTO);
    for (const one of [...own.slice(1), theirs]) fake.retire(one);
    const { operationKey } = await done({ kind: "take_out", bottleId: own[0], expectedVersion: 0, reason: "lost", note: null });
    const all = await pages({ view: "gone" });
    expect(all.map((rows) => rows.map(({ bottleId }) => bottleId))).toEqual([own.slice(0, BOTTLES_PAGE_LIMIT), own.slice(BOTTLES_PAGE_LIMIT)]);
    expect(all[0][0]).toEqual(await look(own[0]));
    await done({ kind: "put_back", bottleId: own[0], expectedVersion: 1, undoesKey: operationKey, sameBottleHere: true });
    expect((await read({ view: "gone" })).rows[0].bottleId).toBe(own[1]);
  });

  it("gives every line of every bottle for one's own records, those that are gone too", async () => {
    const own = [bottle, ...fake.add(actor(ann), { ...TINTO, count: BOTTLES_PAGE_LIMIT })].sort();
    fake.add(actor(ben), TINTO);
    const { entryId } = await done(tell(GIFT, own[1]));
    await done({ kind: "take_back_claim", bottleId: own[1], entryId });
    await done(open(await look(own[1])));
    fake.retire(own[1]);
    const all = await pages({ view: "records" });
    expect(all.map((rows) => rows.length)).toEqual([BOTTLES_PAGE_LIMIT, 3]);
    const rows = all.flat() as { bottleId: string; wine: unknown; capacityMl: number; gone: boolean; entry: HistoryEntry }[];
    expect(rows.slice(0, 3).map(({ capacityMl, gone }) => [capacityMl, gone])).toEqual([[750, false], [750, true], [750, true]]);
    expect([...new Set(rows.map(({ bottleId }) => bottleId))]).toEqual(own);
    expect(rows.slice(0, 5).map(({ bottleId, entry }) => [bottleId, entry.kind])).toEqual([[own[0], "added"], [own[1], "claim"], [own[1], "added"], [own[1], "open"], [own[2], "added"]]);
    expect(rows[0].wine).toEqual(TINTO.wine);
  });
});

describe("what other lanes get", () => {
  it("copies chosen lines for Market in the order of the history, all of them or none", async () => {
    const claim = await done(tell());
    const opened = await done(open(await look()));
    const lines = await history();
    const items = (actorId: string, entryIds: string[], bottleId = bottle) => fake.historyItems(actorId, bottleId, entryIds);
    expect(orderHistory(lines)).toEqual(lines);
    expect(items(actor(ann), [opened.entryId, claim.entryId, claim.entryId])).toEqual({ ok: true, value: [lines[0], lines[2]] });
    expect(items(actor(ann), [])).toEqual({ ok: true, value: [] });
    expect(items(actor(ann), [opened.entryId, id(5)])).toEqual(refused("BOTTLES_ENTRY_CHANGED"));
    expect(items(actor(ben), [opened.entryId])).toEqual(refused("BOTTLES_NOT_FOUND"));
    const older = await done(tell({ ...GIFT, when: "1998" }));
    expect(items(actor(ann), [claim.entryId, older.entryId])).toMatchObject({ value: [{ entryId: older.entryId }, { entryId: claim.entryId }] });
    const [other] = fake.add(actor(ann), TINTO);
    expect(items(actor(ann), [opened.entryId], other)).toEqual(refused("BOTTLES_ENTRY_CHANGED"));
    const corrected = await done({ kind: "correct_claim", bottleId: bottle, entryId: claim.entryId, claim: GIFT });
    expect(items(actor(ann), [claim.entryId])).toEqual(refused("BOTTLES_ENTRY_CHANGED"));
    expect(items(actor(ann), [corrected.entryId]).ok).toBe(true);
    await done({ kind: "take_back_claim", bottleId: bottle, entryId: corrected.entryId });
    expect(items(actor(ann), [corrected.entryId])).toEqual(refused("BOTTLES_ENTRY_CHANGED"));
  });

  it("reads a place by its name of now, and writes the name a rack has when a bottle leaves it", async () => {
    const [other] = fake.add(actor(ann), TINTO);
    fake.put(bottle, SLOT);
    fake.move(other, CELLAR);
    fake.move(other, { ...HOME, path: ["House"] });
    fake.put(other, { ...SLOT, unitName: "New name", slotName: "Row 2, column 2" });
    expect(await look()).toMatchObject({ place: { path: ["House"] }, slot: { unitName: "New name" } });
    await done(open(await look()));
    const lines = await history();
    expect(lines[0]).toMatchObject({ kind: "added", place: { path: ["House"] } });
    expect(lines.filter(({ kind }) => kind === "placed" || kind === "left")).toMatchObject([{ kind: "placed", unitName: SLOT.unitName }, { kind: "left", unitName: "New name" }]);
  });

  it("gives the two lines of one change in a rack the same name, and leaves another person's names alone", async () => {
    const [others] = fake.add(actor(ben), TINTO);
    fake.put(others, SLOT);
    fake.put(bottle, SLOT);
    fake.put(bottle, { ...SLOT, unitName: "New name", slotName: "Row 2, column 2" });
    fake.move(bottle, CELLAR);
    fake.move(bottle, { ...HOME, path: ["House"] });
    const names = (await history()).flatMap((line) => (line.kind === "placed" || line.kind === "left" ? [line.unitName] : []));
    expect(names).toEqual([SLOT.unitName, "New name", "New name", "New name"]);
    expect((await read({ view: "bottle", id: others }, ben)).bottle).toMatchObject({ slot: SLOT, place: HOME });
  });

  it("answers whole microseconds, whatever the clock says", async () => {
    time += 0.0625;
    const [other] = fake.add(actor(ann), TINTO);
    const answer = await read({ view: "bottle", id: other });
    expect(answer.rows[0].at).toMatch(/^2026-05-01T12:00:00\.\d{6}Z$/);
  });

  it("keeps and hands out copies", async () => {
    const [slot, place, wine] = [{ ...SLOT }, structuredClone(CELLAR), structuredClone(TINTO)];
    [bottle] = fake.add(actor(ann), wine);
    fake.move(bottle, place);
    fake.put(bottle, slot);
    slot.slotName = place.path[0] = wine.wine.wineName = "Changed";
    expect(await look()).toMatchObject({ slot: SLOT, place: CELLAR, wine: TINTO.wine });
    expect((await history())[1]).toMatchObject({ from: HOME, to: CELLAR });
    const [key, command] = [nextKey(), tell()];
    const first = await send(ann, tell({ ...GIFT, words: `${GIFT.words} ` }), key);
    if (first.ok) first.value.command.bottleId = id(5);
    expect(await send(ann, command, key)).toMatchObject({ ok: true, value: { replayed: true, command } });
    const before = structuredClone(await read({ view: "bottle", id: bottle }));
    const taken = await read({ view: "bottle", id: bottle });
    taken.bottle.place.path[0] = taken.bottle.wine.wineName = "Changed";
    for (const row of taken.rows) Object.assign(row, { at: "Changed" });
    const items = fake.historyItems(actor(ann), bottle, before.rows.map(({ entryId }) => entryId));
    if (!items.ok) throw new Error(items.refusal);
    for (const item of items.value) Object.assign(item, { at: "Changed" });
    expect(await read({ view: "bottle", id: bottle })).toEqual(before);
    expect([HOME.path, TINTO.wine.wineName]).toEqual([["Home"], "Tinto"]);
  });
});
