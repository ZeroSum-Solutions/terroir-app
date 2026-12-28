import { describe, expect, it } from "vitest";

import { stockCommandSchema, type BottleState, type HistoryEntry, type StockCommand } from "./port";
import { claimIsAhead, finishCommands, orderHistory, stateAfter, undoCommand } from "./rules";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const time = (date: string, micro = 0) => `${date}T12:00:00.${String(micro).padStart(6, "0")}Z`;
const place = { locationId: id(20), path: ["Home"] };
const slot = { unitId: id(21), unitName: "Hall rack", slotName: "Row 1, column 1" };
const added = (at: string): HistoryEntry => ({ kind: "added", entryId: id(100), at, count: 1, place, note: "Added by hand" });
const open = (n: number, version: number, at: string): HistoryEntry => ({ kind: "open", entryId: id(n), at, version, preservation: "none" });
const pour = (n: number, version: number, at: string, undone = false) =>
  ({ kind: "pour", entryId: id(n), at, version, amountMl: 150, remainingMl: 600, operationKey: id(n + 500), undone }) as const;
const close = (n: number, version: number, at: string): HistoryEntry => ({ kind: "close", entryId: id(n), at, version });
const placed = (n: number, version: number, at: string): HistoryEntry => ({ kind: "placed", entryId: id(n), at, version, ...slot });
const left = (n: number, version: number, at: string): HistoryEntry => ({ kind: "left", entryId: id(n), at, version, ...slot, reason: "opened" });
const year = (n: number, at: string): HistoryEntry => ({ kind: "year", entryId: id(n), at, before: { vintageKind: "unknown", vintageYear: null }, after: { vintageKind: "year", vintageYear: 2016 } });
const out = (n: number, version: number, undone = false) =>
  ({ kind: "take_out", entryId: id(n), at: time("2026-05-10"), version, operationKey: id(n + 500), undone, reason: "sold", note: null }) as const;
const claim = (n: number, when: string | null, at = time("2026-06-01")): HistoryEntry =>
  ({ kind: "claim", entryId: id(n), at, said: { kind: "stored", when, words: null, source: "memory", confidence: "sure" }, takenBackAt: null, earlier: [] });

/** Expects this order from the entries in every rotation, forwards and backwards. */
function expectOrder(...entries: HistoryEntry[]) {
  for (const list of [entries, [...entries].reverse()]) for (let turn = 0; turn < entries.length; turn += 1) {
    const given = Object.freeze([...list.slice(turn), ...list.slice(0, turn)]);
    expect(orderHistory(given).map(({ entryId }) => entryId)).toEqual(entries.map(({ entryId }) => entryId));
  }
}

describe("the order of a history", () => {
  it("follows the bottle's version, also when the clock stood still or went back", () => {
    const [day, before] = [time("2026-05-10"), time("2026-05-09")];
    expectOrder(added(day), open(9, 1, day), pour(8, 2, day), close(7, 3, day));
    expectOrder(added(day), open(9, 1, before), pour(8, 2, day), close(7, 10, before));
  });

  it("shows the receipt first, and a stock event before the slot that it emptied", () => {
    const day = time("2026-05-10");
    expectOrder(added(day), placed(9, 0, day), left(8, 0, time("2026-05-11")), placed(7, 0, time("2026-05-11")), open(6, 1, time("2026-05-12")), left(1, 1, time("2026-05-12")));
    expectOrder(added(day), placed(9, 0, day), open(8, 1, time("2026-05-12", 5)), left(7, 1, time("2026-05-12", 4)), close(6, 2, time("2026-05-13")));
    expectOrder(added(time("2026-05-11")), placed(1, 0, day));
    expectOrder(added(day), placed(1, 0, day), placed(2, 0, day));
  });

  it("puts a corrected year where its time is, after what has the same time", () => {
    const [day, next] = [time("2026-05-10"), time("2026-05-11")];
    expectOrder(added(day), open(1, 1, day), year(8, day), year(9, day), pour(2, 2, next), year(3, next));
    expectOrder(claim(4, "2026-05-10", next), added(day), year(3, next));
  });

  it("puts a claim where its date begins, the wider date first, and an unknown date before everything", () => {
    expectOrder(claim(9, null), claim(8, "1998"), claim(7, "2019"), claim(6, "2019-01"), claim(5, "2019-01-01"), added(time("2019-01-01")), claim(4, "2019-01-02"), claim(3, "2019-02"), open(2, 1, time("2019-03-01")));
  });

  it("puts a claim before what was recorded at the very moment that its date begins", () => {
    expectOrder(claim(9, "2019"), { ...added("2019-01-01T00:00:00.000000Z") });
  });

  it("puts a claim for today where its owner first gave that date, when the day hasn't begun in UTC", () => {
    const [now, soon, later] = ["2026-12-26T19:05:00.000000Z", "2026-12-26T20:00:00.000000Z", "2026-12-28T08:00:00.000000Z"];
    const today = claim(5, "2026-12-27", now);
    expectOrder(added(time("2026-12-26")), today, open(2, 1, soon));
    const said = { entryId: id(5), at: now, said: (today as Extract<HistoryEntry, { kind: "claim" }>).said };
    expectOrder(added(time("2026-12-26")), { ...claim(6, "2026-12-27", later), earlier: [said] } as HistoryEntry, open(2, 1, soon));
    expectOrder(added(time("2026-12-26")), open(2, 1, soon), { ...claim(6, "2026-12-27", later), earlier: [{ ...said, said: { ...said.said, when: "2026" } }] } as HistoryEntry);
  });

  it("puts claims of one date in the order they were written down, then by id", () => {
    expectOrder(claim(9, "2019", time("2026-06-01")), claim(1, "2019", time("2026-06-02")), claim(2, "2019", time("2026-06-02")));
    expectOrder(claim(9, null, time("2026-06-01")), claim(1, null, time("2026-06-02")));
    // A corrected claim goes by its newest words.
    expectOrder(claim(9, "2019", time("2026-06-02")), { ...claim(1, "2019", time("2026-06-03")), earlier: [claim(2, "2019", time("2026-06-01"))] } as HistoryEntry);
  });

  it("keeps a claim after what was recorded before it when the clock went back later", () => {
    const [may, june, july] = [time("2026-05-10"), time("2026-06-10"), time("2026-07-10")];
    expectOrder(added(may), claim(5, "2026-06"), open(1, 1, june), pour(2, 2, may), claim(6, "2026-06-11", july), close(3, 3, july));
  });
});

describe("a claim's date", () => {
  const now = new Date("2026-12-31T09:59:59.999Z");
  it("is ahead only when it has begun nowhere on earth", () => {
    for (const when of [null, "2019", "2026", "2026-12", "2026-12-31"]) expect(claimIsAhead(when, now), String(when)).toBe(false);
    for (const when of ["2027", "2027-01", "2027-01-01"]) {
      expect(claimIsAhead(when, now), when).toBe(true);
      expect(claimIsAhead(when, new Date(now.getTime() + 1)), when).toBe(false);
    }
  });
});

describe("a stock command", () => {
  const seen = { bottleId: id(1), expectedVersion: 4 };
  const drawn = { ...seen, remainingMl: 600, amountMl: 150 };
  const OPEN: StockCommand = { kind: "open", ...seen, preservation: "none" };
  const [CLOSE, POUR]: StockCommand[] = [{ kind: "close", ...seen }, { kind: "pour", ...drawn }];
  const WASTE: StockCommand = { kind: "waste", ...drawn, reason: "spilled" };
  const UNDO: StockCommand = { kind: "undo", ...drawn, undoesKey: id(7), sameBottleHere: true };
  const OUT: StockCommand = { kind: "take_out", ...seen, reason: "sold", note: null };
  const BACK: StockCommand = { kind: "put_back", ...seen, undoesKey: id(7), sameBottleHere: true };
  const after = (status: BottleState["status"], remainingMl: number, command: StockCommand, version = 4, gone = false) => stateAfter({ state: { status, remainingMl, version }, capacityMl: 750, gone }, command);

  it("changes the bottle by exactly one step", () => {
    expect(after("sealed", 750, OPEN)).toEqual({ status: "open", remainingMl: 750, version: 5 });
    for (const command of [POUR, WASTE]) expect(after("open", 600, command)).toEqual({ status: "open", remainingMl: 450, version: 5 });
    expect(after("open", 600, UNDO)).toEqual({ status: "open", remainingMl: 750, version: 5 });
    expect(after("open", 0, CLOSE)).toEqual({ status: "closed", remainingMl: 0, version: 5 });
    expect(after("open", 150, { ...drawn, kind: "pour", remainingMl: 150 })).toEqual({ status: "open", remainingMl: 0, version: 5 });
  });

  it("takes out only a sealed bottle that is here, and puts back only one that is gone", () => {
    const same = { status: "sealed", remainingMl: 750, version: 5 };
    expect([after("sealed", 750, OUT), after("sealed", 750, OUT, 4, true)]).toEqual([same, null]);
    expect([after("sealed", 750, BACK), after("sealed", 750, BACK, 4, true)]).toEqual([null, same]);
    for (const [command, gone] of [[OUT, false], [BACK, true]] as const) {
      for (const status of ["open", "closed"] as const) expect(after(status, 0, command, 4, gone)).toBeNull();
      for (const version of [3, 5]) expect(after("sealed", 750, command, version, gone)).toBeNull();
    }
    for (const command of [OPEN, CLOSE, POUR, WASTE, UNDO]) expect(after(command === OPEN ? "sealed" : "open", command === CLOSE ? 0 : 600, command, 4, true)).toBeNull();
  });

  it("doesn't fit a bottle in any other state", () => {
    for (const command of [CLOSE, POUR, WASTE, UNDO]) for (const status of ["sealed", "closed"] as const) {
      expect(after(status, command.kind === "close" ? 0 : 600, command), `${command.kind} ${status}`).toBeNull();
    }
    for (const status of ["open", "closed"] as const) expect(after(status, 750, OPEN)).toBeNull();
    expect(after("open", 1, CLOSE)).toBeNull();
    for (const command of [POUR, WASTE, UNDO]) expect(after("open", 599, command)).toBeNull();
    expect(after("open", 600, { ...UNDO, amountMl: 151 } as StockCommand)).toBeNull();
    expect(after("open", 600, { ...POUR, amountMl: 601 } as StockCommand)).toBeNull();
    for (const version of [3, 5]) for (const command of [OPEN, CLOSE, POUR, WASTE, UNDO]) expect(after(command === OPEN ? "sealed" : "open", command === CLOSE ? 0 : 600, command, version)).toBeNull();
  });
});

describe("finishing a bottle", () => {
  it.each<[BottleState["status"], number, string[]]>([
    ["sealed", 750, ["open", "pour", "close"]], ["open", 600, ["pour", "close"]], ["open", 1, ["pour", "close"]], ["open", 0, ["close"]], ["closed", 0, []],
  ])("takes a bottle that is %s with %i ml all the way, one valid step at a time", (status, remainingMl, kinds) => {
    let state: BottleState | null = { status, remainingMl, version: 4 };
    const commands = finishCommands({ bottleId: id(1), gone: false, state }, { kind: "pour" });
    expect(commands.map(({ kind }) => kind)).toEqual(kinds);
    for (const command of commands) {
      expect(stockCommandSchema.parse(command)).toEqual(command);
      state = state && stateAfter({ state, capacityMl: 750, gone: false }, command);
    }
    expect(state).toEqual({ status: "closed", remainingMl: 0, version: 4 + kinds.length });
  });

  it("throws the rest away with the reason that was given, and says nothing about how the bottle was kept", () => {
    const commands = finishCommands({ bottleId: id(1), gone: false, state: { status: "sealed", remainingMl: 750, version: 0 } }, { kind: "waste", reason: "corked" });
    expect(commands).toEqual([
      { kind: "open", bottleId: id(1), expectedVersion: 0, preservation: "none" },
      { kind: "waste", bottleId: id(1), expectedVersion: 1, remainingMl: 750, amountMl: 750, reason: "corked" },
      { kind: "close", bottleId: id(1), expectedVersion: 2 },
    ]);
  });
});

describe("a choice on a screen that carries more than the command", () => {
  it("leaves the rest of it out, so the ledger takes every step", () => {
    const choice = { kind: "pour" as const, label: "Pour the rest" };
    for (const command of finishCommands({ bottleId: id(1), gone: false, state: { status: "sealed", remainingMl: 750, version: 0 } }, choice)) expect(stockCommandSchema.parse(command)).toEqual(command);
  });
});

describe("a bottle that is gone", () => {
  it("has nothing to finish", () => {
    expect(finishCommands({ bottleId: id(1), gone: true, state: { status: "sealed", remainingMl: 750, version: 4 } }, { kind: "pour" })).toEqual([]);
  });
});

describe("undoing an entry", () => {
  const bottle = { bottleId: id(1), gone: false, capacityMl: 750, state: { status: "open", remainingMl: 450, version: 6 } } as const;
  const day = time("2026-05-10");

  it("puts back exactly what that entry took, on the bottle as it is now", () => {
    const { undone, operationKey, amountMl, ...row } = pour(3, 4, day);
    const wasted = { ...row, kind: "waste", amountMl: 40, operationKey: id(77), undone, reason: "corked" } as const;
    const undo = { kind: "undo", bottleId: id(1), expectedVersion: 6, remainingMl: 450, sameBottleHere: true };
    expect(undoCommand(bottle, pour(3, 4, day))).toEqual({ ...undo, amountMl, undoesKey: operationKey });
    expect(undoCommand(bottle, wasted)).toEqual({ ...undo, amountMl: 40, undoesKey: id(77) });
    expect(stockCommandSchema.safeParse(undoCommand(bottle, wasted)).success).toBe(true);
  });

  it("isn't offered when the wine wouldn't fit in the bottle, because somebody measured it since", () => {
    const at = (remainingMl: number) => undoCommand({ ...bottle, state: { ...bottle.state, remainingMl } }, pour(3, 4, day));
    expect([at(750 - 150)?.kind, at(750 - 149)]).toEqual(["undo", null]);
  });

  it("puts a bottle back that is still gone, and only once", () => {
    const gone = { bottleId: id(1), gone: true, capacityMl: 750, state: { status: "sealed", remainingMl: 750, version: 6 } } as const;
    const back = { kind: "put_back", bottleId: id(1), expectedVersion: 6, undoesKey: id(503), sameBottleHere: true };
    expect(undoCommand(gone, out(3, 6))).toEqual(back);
    expect(stockCommandSchema.parse(back)).toEqual(back);
    expect([undoCommand(gone, out(3, 4, true)), undoCommand({ ...gone, gone: false }, out(3, 6)), undoCommand(gone, out(3, 5)), undoCommand(gone, { kind: "put_back", entryId: id(4), at: time("2026-05-10"), version: 5, undoes: id(3) })]).toEqual([null, null, null, null]);
  });

  it("isn't offered for other entries, twice, or for a bottle that is finished or gone", () => {
    const back: HistoryEntry = { kind: "undo", entryId: id(4), at: day, version: 6, amountMl: 150, remainingMl: 750, undoes: id(3) };
    for (const entry of [added(day), open(2, 1, day), close(5, 5, day), placed(6, 0, day), claim(7, null), year(9, day), back, pour(3, 4, day, true)]) expect(undoCommand(bottle, entry), entry.kind).toBeNull();
    expect(undoCommand(bottle, { kind: "count", entryId: id(8), at: day, version: 6, remainingMl: 450 })).toBeNull();
    expect(undoCommand({ ...bottle, gone: true }, pour(3, 4, day))).toBeNull();
    expect(undoCommand({ ...bottle, state: { status: "closed", remainingMl: 0, version: 7 } }, pour(3, 4, day))).toBeNull();
  });
});
