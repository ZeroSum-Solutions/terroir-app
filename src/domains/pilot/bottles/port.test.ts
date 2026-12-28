import { describe, expect, it } from "vitest";

import {
  bottleReceiptSchema, bottleRequestSchema, BOTTLES_PAGE_LIMIT, BOTTLES_REFUSALS, bottlesQuerySchema, bottlesViewAnswerSchema, claimDateSchema,
  CLAIM_CONFIDENCES, CLAIM_KINDS, claimSchema, CLAIM_SOURCES, CLAIM_WORDS_MAX, claimCommandSchema, CLAIMS_MAX, ENTRY_SOURCES, entryKindSchema,
  historyEntrySchema, isBottlesRefusal, isStockCommand, matchBottleReceipt, OUT_REASONS, ownBottleSchema, preservationSchema, stockCommandSchema, WASTE_REASONS,
  type BottleReceipt, type BottleRequest,
} from "./port";
import { SLOT_LEFT_REASONS } from "../storage/port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = "2026-05-10T18:00:00.000001Z";
const claim = { kind: "bought", when: "2019-05", words: "From a small shop", source: "memory", confidence: "likely" };
const seen = { bottleId: id(1), expectedVersion: 3 };
const drawn = { ...seen, remainingMl: 750, amountMl: 150 };
const COMMANDS: Record<string, unknown>[] = [
  { kind: "open", ...seen, preservation: "none" },
  { kind: "pour", ...drawn },
  { kind: "waste", ...drawn, reason: "corked" },
  { kind: "close", ...seen },
  { kind: "undo", ...drawn, undoesKey: id(7), sameBottleHere: true },
  { kind: "take_out", ...seen, reason: "sold", note: "To a friend's friend" },
  { kind: "put_back", ...seen, undoesKey: id(7), sameBottleHere: true },
  { kind: "add_claim", bottleId: id(1), claim },
  { kind: "correct_claim", bottleId: id(1), entryId: id(6), claim },
  { kind: "take_back_claim", bottleId: id(1), entryId: id(6) },
  { kind: "correct_year", bottleId: id(1), vintageKind: "year", vintageYear: 2016, seen: { vintageKind: "unknown", vintageYear: null } },
];
const place = { locationId: id(20), path: ["Home", "Basement"] };
const slot = { unitId: id(21), unitName: "Hall rack", slotName: "Row 2, column 4" };
const row = { entryId: id(6), at };
const step = { ...row, version: 4 };
const ENTRIES: Record<string, unknown>[] = [
  { kind: "added", ...row, count: 6, place, note: "A gift box" },
  { kind: "open", ...step, preservation: "coravin" },
  { kind: "pour", ...step, amountMl: 150, remainingMl: 600, operationKey: id(7), undone: false },
  { kind: "waste", ...step, amountMl: 150, remainingMl: 600, operationKey: id(7), undone: true, reason: "Old words" },
  { kind: "undo", ...step, amountMl: 150, remainingMl: 750, undoes: id(6) },
  { kind: "close", ...step },
  { kind: "count", ...step, remainingMl: 500 },
  { kind: "move", ...step, from: place, to: { ...place, locationId: id(22) } },
  { kind: "take_out", ...step, operationKey: id(7), undone: false, reason: "sold", note: null },
  { kind: "put_back", ...step, undoes: id(6) },
  { kind: "placed", ...step, ...slot },
  { kind: "left", ...step, ...slot, reason: "moved" },
  { kind: "claim", ...row, said: claim, takenBackAt: null, earlier: [{ ...row, said: { ...claim, words: null } }] },
  { kind: "year", ...row, before: { vintageKind: "unknown", vintageYear: null }, after: { vintageKind: "year", vintageYear: 2016 } },
];
const [LEFT, TOLD] = ENTRIES.slice(-3);
const bottle = {
  bottleId: id(1), wine: { producerName: "Casa Verde", wineName: "Tinto", vintageKind: "year", vintageYear: 2016 }, capacityMl: 750,
  state: { status: "sealed", remainingMl: 750, version: 0 }, gone: false, canService: true, place, slot, page: { wineId: id(30), editionId: null },
};
const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success;
const request = (command: unknown) => ({ version: 1, accountId: id(9), operationKey: id(8), command });
/** The value itself and every object inside it. */
const inside = (value: unknown): object[] =>
  (value === null || typeof value !== "object" ? [] : [...(Array.isArray(value) ? [] : [value]), ...Object.values(value).flatMap(inside)]);
/** The objects in this value that would take a field that nobody knows. */
const loose = (schema: Parameters<typeof ok>[0], value: unknown) => inside(value).filter((_, index) => {
  const copy = structuredClone(value);
  Object.assign(inside(copy)[index], { tenantId: id(1) });
  return ok(schema, copy);
});
/** The fields in this value, at any depth, that could be left out. */
const lacking = (schema: Parameters<typeof ok>[0], value: unknown) => inside(value).flatMap((part, index) => Object.keys(part).filter((key) => {
  const copy = structuredClone(value);
  Object.assign(inside(copy)[index], { [key]: undefined });
  return ok(schema, copy);
}));
const kinds = (schema: { options: readonly { shape: { kind: { value: string } } }[] }) => schema.options.map(({ shape }) => shape.kind.value);

describe("commands", () => {
  it("has a valid example of every command", () => {
    expect(COMMANDS.map(({ kind }) => kind)).toEqual([...kinds(stockCommandSchema), ...kinds(claimCommandSchema), "correct_year"]);
    for (const command of COMMANDS) expect(ok(bottleRequestSchema, request(command)), String(command.kind)).toBe(true);
  });

  it.each(COMMANDS)("refuses $kind with any field missing, or with one it doesn't know", (command) => {
    for (const extra of ["actorId", "tenantId", "venueId", "occurredAt"]) {
      expect(ok(bottleRequestSchema, request({ ...command, [extra]: id(1) })), extra).toBe(false);
      expect(ok(bottleRequestSchema, { ...request(command), [extra]: id(1) }), extra).toBe(false);
    }
    expect(loose(bottleRequestSchema, request(command))).toEqual([]);
    expect(lacking(bottleRequestSchema, request(command))).toEqual([]);
  });

  it("refuses to take more than is left, no wine, half millilitres and an undo without the person's word", () => {
    const [, pour, waste, , undo] = COMMANDS;
    for (const command of [pour, waste]) {
      expect(ok(stockCommandSchema, { ...command, amountMl: 750 })).toBe(true);
      expect(ok(stockCommandSchema, { ...command, amountMl: 751 })).toBe(false);
    }
    for (const amountMl of [0, -1, 1.5, 30_001]) for (const command of [pour, undo]) {
      expect(ok(stockCommandSchema, { ...command, amountMl, remainingMl: 30_000 }), String(amountMl)).toBe(false);
    }
    expect(ok(stockCommandSchema, { ...undo, remainingMl: 0 })).toBe(true);
    for (const wrong of [{ expectedVersion: -1 }, { expectedVersion: 1.5 }, { expectedVersion: Number.MAX_SAFE_INTEGER }, { remainingMl: -1 }, { remainingMl: 1.5 }, { remainingMl: 30_001 }]) {
      expect(ok(stockCommandSchema, { ...undo, ...wrong }), JSON.stringify(wrong)).toBe(false);
    }
    expect(ok(stockCommandSchema, { ...undo, sameBottleHere: false })).toBe(false);
    expect(ok(stockCommandSchema, { ...waste, reason: "sold" })).toBe(false);
  });

  it("takes a sealed bottle out for a reason, with a note for another one, and needs the person's word to put it back", () => {
    const [out, back] = COMMANDS.slice(5, 7);
    for (const reason of Object.keys(OUT_REASONS)) expect(ok(bottleRequestSchema, request({ ...out, reason, note: null })), reason).toBe(reason !== "other");
    expect(ok(bottleRequestSchema, request({ ...out, reason: "other" }))).toBe(true);
    for (const bad of [{ reason: "drunk" }, { note: "" }, { note: " " }, { note: "a\tb" }, { note: "a".repeat(CLAIM_WORDS_MAX + 1) }]) expect(ok(bottleRequestSchema, request({ ...out, ...bad })), JSON.stringify(bad)).toBe(false);
    expect(ok(bottleRequestSchema, request({ ...back, sameBottleHere: false }))).toBe(false);
  });

  it("corrects a vintage to another one that can be: a year goes with a year and with nothing else", () => {
    const year = COMMANDS[COMMANDS.length - 1];
    const to = (vintageKind: string, vintageYear: number | null, from = year.seen) => ok(bottleRequestSchema, request({ ...year, vintageKind, vintageYear, seen: from }));
    const [none, old] = [{ vintageKind: "non_vintage", vintageYear: null }, { vintageKind: "year", vintageYear: 2015 }];
    expect([to("year", 1800), to("year", 2200), to("non_vintage", null), to("unknown", null, old), to("year", 2016, old), to("year", 2016, none)]).toEqual(Array(6).fill(true));
    expect([to("year", 1799), to("year", 2201), to("year", 2016.5), to("year", null), to("non_vintage", 2016), to("unknown", 2016), to("soon", null)]).toEqual(Array(7).fill(false));
    // The same again corrects nothing.
    expect([to("unknown", null), to("year", 2015, old), to("non_vintage", null, none)]).toEqual([false, false, false]);
    // Nobody can have seen these.
    expect([{ vintageKind: "year", vintageYear: null }, { vintageKind: "unknown", vintageYear: 2015 }].map((seen) => to("year", 2016, seen))).toEqual([false, false]);
  });

  it("takes an id in one form only", () => {
    for (const command of COMMANDS) for (const key of Object.keys(command).filter((name) => /Id$|Key$/.test(name))) {
      expect(ok(bottleRequestSchema, request({ ...command, [key]: `x${id(1)}` })), `${command.kind} ${key}`).toBe(false);
    }
    for (const key of ["accountId", "operationKey"]) expect(ok(bottleRequestSchema, { ...request(COMMANDS[0]), [key]: "x" }), key).toBe(false);
    for (const bad of [id(1).toUpperCase().replace("8000", "800A"), "1", `${id(1)} `]) {
      expect(ok(bottleRequestSchema, request({ ...COMMANDS[0], bottleId: bad })), bad).toBe(false);
    }
  });
});

describe("what the owner says about the past", () => {
  it.each(["1800", "2019", "2019-05", "2019-05-17", "2024-02-29"])("takes the date %s", (when) => expect(ok(claimDateSchema, when)).toBe(true));
  it.each(["", "19", "1799", "2200", "2019-13", "2019-00", "2019-5", "2019-02-29", "2019-04-31", "2019-05-00", "2019-05-17T10:00:00Z", "May 2019", " 2019"])(
    "refuses the date %s", (when) => expect(ok(claimDateSchema, when)).toBe(false));

  it("needs no date and no words, except for something else", () => {
    expect(ok(claimSchema, { ...claim, when: null, words: null })).toBe(true);
    expect(ok(claimSchema, { ...claim, kind: "other" })).toBe(true);
    expect(ok(claimSchema, { ...claim, kind: "other", words: null })).toBe(false);
  });

  it("trims the words and refuses blank, broken and too long ones", () => {
    expect(claimSchema.parse({ ...claim, words: "  Two\nlines " }).words).toBe("Two\nlines");
    expect(ok(claimSchema, { ...claim, words: ` ${"é".repeat(CLAIM_WORDS_MAX)}\n` })).toBe(true);
    for (const words of ["  ", "é".repeat(CLAIM_WORDS_MAX + 1), "half \ud83c", "bell \u0007", "tab\tstop", "nul \u0000 x", "cr \r x", "esc \u001b x", "del \u007f x", "c1 \u0085 x", "end \u009f x"]) {
      expect(ok(claimSchema, { ...claim, words }), JSON.stringify(words)).toBe(false);
    }
  });

  it("offers every choice in plain words", () => {
    const lists = [CLAIM_KINDS, CLAIM_SOURCES, CLAIM_CONFIDENCES, WASTE_REASONS, OUT_REASONS].map((choices) => Object.values(choices));
    for (const list of lists) expect(new Set(list).size).toBe(list.length);
    const words = lists.flat();
    for (const word of words) expect(word).toMatch(/^[A-Z][A-Za-z' ]+$/);
  });

  it("keeps the words and limits that the database has too", () => {
    expect([...[CLAIM_KINDS, CLAIM_SOURCES, CLAIM_CONFIDENCES].map((choices) => Object.keys(choices)), preservationSchema.options].map((words) => [...words].sort().join())).toEqual([
      "bought,gift,inherited,inspected,other,stored", "bottle,memory,paper,seller,someone,unknown", "likely,sure,unsure", "argon,coravin,none,vacuum",
    ]);
    expect(Object.keys(OUT_REASONS)).toEqual(["sold", "given_away", "broken", "lost", "mistake", "other"]);
    expect([CLAIM_WORDS_MAX, CLAIMS_MAX, BOTTLES_PAGE_LIMIT]).toEqual([500, 100, 100]);
  });
});

describe("receipts", () => {
  const sent = bottleRequestSchema.parse(request(COMMANDS[1]));
  const receipt: BottleReceipt = {
    version: 1, operationKey: sent.operationKey, replayed: false, command: sent.command, entryId: id(6), state: { status: "open", remainingMl: 600, version: 4 },
  };

  /** The bottle after each stock command of `COMMANDS`. */
  const AFTER: Record<string, unknown> = {
    open: { status: "open", remainingMl: 750, version: 4 }, pour: receipt.state, waste: receipt.state, close: { status: "closed", remainingMl: 0, version: 4 },
    undo: { status: "open", remainingMl: 900, version: 4 }, take_out: { status: "sealed", remainingMl: 750, version: 4 }, put_back: { status: "sealed", remainingMl: 750, version: 4 },
  };

  it("matches the answer to exactly this request, in any order of fields", () => {
    for (const replayed of [false, true]) expect(matchBottleReceipt(sent, { ...receipt, replayed })).toEqual({ ...receipt, replayed });
    expect([...loose(bottleReceiptSchema, receipt), ...lacking(bottleReceiptSchema, receipt)]).toEqual([]);
    const turned = { ...receipt, command: Object.fromEntries(Object.entries(receipt.command).reverse()) };
    expect(matchBottleReceipt(sent, turned)).toEqual(receipt);
    const untidy = request({ kind: "add_claim", bottleId: id(1), claim: { ...claim, words: " Trimmed " } }) as BottleRequest;
    const said = { ...receipt, state: null, command: { kind: "add_claim", bottleId: id(1), claim: { ...claim, words: "Trimmed" } } };
    expect(matchBottleReceipt(untidy, said)).toEqual(said);
  });

  it("doesn't match a state that the command can't have made", () => {
    const state = (status: string, remainingMl: number, version = 4) => ({ status, remainingMl, version });
    const cases: [number, unknown, unknown[]][] = [
      [0, state("open", 750), [state("open", 49), state("sealed", 750), state("open", 0), state("closed", 0)]],
      [1, state("open", 600), [state("closed", 0), state("open", 599), state("open", 750)]],
      [2, state("open", 600), [state("sealed", 600), state("open", 601)]],
      [3, state("closed", 0), [state("open", 0), state("sealed", 750)]],
      [4, state("open", 900), [state("open", 750), state("open", 600), state("sealed", 900)]],
      [5, state("sealed", 750), [state("sealed", 49), state("open", 750), state("closed", 0)]],
      [6, state("sealed", 750), [state("sealed", 49), state("open", 750), state("closed", 0)]],
    ];
    for (const [index, right, wrong] of cases) {
      const asked = bottleRequestSchema.parse(request(COMMANDS[index]));
      const answer = { ...receipt, command: asked.command };
      expect(matchBottleReceipt(asked, { ...answer, state: right }), asked.command.kind).not.toBeNull();
      for (const other of [...wrong, { ...(right as object), version: 3 }, { ...(right as object), version: 19 }]) expect(matchBottleReceipt(asked, { ...answer, state: other }), `${asked.command.kind} ${JSON.stringify(other)}`).toBeNull();
    }
  });

  it("doesn't match another key, another command, or something that is no receipt", () => {
    const { command } = receipt;
    for (const other of [{ operationKey: id(99) }, { command: { ...command, bottleId: id(2) } }, { command: { ...command, amountMl: 151 } }, { version: 2 }, { extra: 1 }]) {
      expect(matchBottleReceipt(sent, { ...receipt, ...other }), JSON.stringify(other)).toBeNull();
    }
    for (const nothing of [null, undefined, "", { ok: true }]) expect(matchBottleReceipt(sent, nothing)).toBeNull();
  });

  it("shows the bottle after a stock command and never after another, and how many bottles only for a corrected year", () => {
    for (const command of COMMANDS) {
      const stock = kinds(stockCommandSchema).includes(String(command.kind));
      const state = AFTER[String(command.kind)] ?? null;
      const counted = { ...receipt, command, state, bottles: 6 };
      expect(ok(bottleReceiptSchema, counted), String(command.kind)).toBe(command.kind === "correct_year");
      if (command.kind === "correct_year") {
        expect([ok(bottleReceiptSchema, { ...counted, bottles: 0 }), ok(bottleReceiptSchema, { ...counted, bottles: undefined }), ok(bottleReceiptSchema, { ...counted, state: receipt.state })]).toEqual([false, false, false]);
        continue;
      }
      expect(isStockCommand(bottleRequestSchema.parse(request(command)).command)).toBe(stock);
      expect(ok(bottleReceiptSchema, { ...receipt, command, state: state ?? receipt.state }), String(command.kind)).toBe(stock);
      expect(ok(bottleReceiptSchema, { ...receipt, command, state: null }), String(command.kind)).toBe(!stock);
    }
  });
});

describe("reads", () => {
  it("has a valid example of every entry and says where each one comes from", () => {
    expect(ENTRIES.map(({ kind }) => kind)).toEqual(kinds(historyEntrySchema));
    expect([...entryKindSchema.options].sort()).toEqual(kinds(historyEntrySchema).sort());
    expect(ENTRY_SOURCES).toEqual({
      added: "receipt", open: "ledger", pour: "ledger", waste: "ledger", undo: "ledger", close: "ledger", count: "ledger", move: "ledger", take_out: "ledger", put_back: "ledger",
      placed: "storage", left: "storage", claim: "owner", year: "owner",
    });
    for (const entry of ENTRIES) {
      expect(ok(historyEntrySchema, entry), String(entry.kind)).toBe(true);
      for (const missing of Object.keys(entry)) expect(ok(historyEntrySchema, { ...entry, [missing]: undefined }), `${entry.kind} ${missing}`).toBe(false);
      for (const extra of ["actorId", "tenantId", "priceMinor"]) expect(ok(historyEntrySchema, { ...entry, [extra]: 1 }), extra).toBe(false);
    }
  });

  it("refuses an unknown event, a place without a name and a time that isn't UTC microseconds", () => {
    expect(ok(historyEntrySchema, { ...ENTRIES[5], kind: "sell_bottle" })).toBe(false);
    expect(ok(historyEntrySchema, { ...ENTRIES[0], place: { ...place, path: [] } })).toBe(false);
    for (const bad of ["2026-05-10T18:00:00Z", "2026-05-10T18:00:00.000001+00:00", "2026-05-10"]) expect(ok(historyEntrySchema, { ...ENTRIES[5], at: bad }), bad).toBe(false);
  });

  it("reads odd stored words, so one row can't close a page", () => {
    const odd = "tab\tand blank ";
    const [added, , , waste] = ENTRIES;
    for (const entry of [
      { ...added, note: odd }, { ...waste, reason: "" }, { ...TOLD, said: { ...claim, words: odd } }, { ...TOLD, said: { ...claim, kind: "other", words: null } },
      { ...ENTRIES[8], reason: "old", note: odd }, { ...ENTRIES[6], remainingMl: 0 }, { ...TOLD, earlier: Array(CLAIMS_MAX - 1).fill({ ...row, said: claim }) },
    ]) {
      expect(ok(historyEntrySchema, entry)).toBe(true);
    }
  });

  it("refuses more earlier words than a bottle can hold, and an undo that left less than it put back", () => {
    expect(ok(historyEntrySchema, { ...TOLD, earlier: Array(CLAIMS_MAX).fill({ ...row, said: claim }) })).toBe(false);
    expect([150, 149].map((remainingMl) => ok(historyEntrySchema, { ...ENTRIES[4], remainingMl }))).toEqual([true, false]);
    expect([29_850, 29_851].map((remainingMl) => ok(stockCommandSchema, { ...COMMANDS[4], remainingMl }))).toEqual([true, false]);
  });

  it("refuses a stock event at version 0, and a draw from more than a bottle can hold", () => {
    const at0 = (kind: string) => ok(historyEntrySchema, { ...ENTRIES.find((entry) => entry.kind === kind), version: 0 });
    for (const kind of ["open", "pour", "waste", "undo", "close", "count", "move", "take_out", "put_back"]) expect(at0(kind), kind).toBe(false);
    for (const kind of ["placed", "left"]) expect(at0(kind), kind).toBe(true);
    for (const kind of ["pour", "waste"]) {
      const draw = ENTRIES.find((entry) => entry.kind === kind);
      expect(ok(historyEntrySchema, { ...draw, amountMl: 1, remainingMl: 29_999 }), kind).toBe(true);
      expect(ok(historyEntrySchema, { ...draw, amountMl: 2, remainingMl: 29_999 }), kind).toBe(false);
    }
  });

  it("takes only the reasons that Storage has for leaving a slot", () => {
    for (const reason of SLOT_LEFT_REASONS) expect(ok(historyEntrySchema, { ...LEFT, reason })).toBe(true);
    for (const reason of [null, "", "sold"]) expect(ok(historyEntrySchema, { ...LEFT, reason })).toBe(false);
  });

  it("refuses a bottle that can't exist", () => {
    expect(ok(ownBottleSchema, bottle)).toBe(true);
    for (const [status, remainingMl, fits] of [["sealed", 700, false], ["open", 0, true], ["open", 750, true], ["open", 751, false], ["closed", 0, true], ["closed", 1, false], ["sealed", 0, false]] as const) {
      expect(ok(ownBottleSchema, { ...bottle, slot: null, state: { status, remainingMl, version: 2 } }), `${status} ${remainingMl}`).toBe(fits);
    }
    for (const [ml, fits] of [[30_000, true], [30_001, false], [50, true], [49, false], [50.5, false], [0, false]] as const) {
      expect(ok(ownBottleSchema, { ...bottle, capacityMl: ml, state: { ...bottle.state, remainingMl: ml } }), String(ml)).toBe(fits);
    }
    // Opening, finishing and taking out empty the slot.
    for (const change of [{ state: { status: "open", remainingMl: 750, version: 2 } }, { state: { status: "closed", remainingMl: 0, version: 2 } }, { gone: true }]) {
      expect([ok(ownBottleSchema, { ...bottle, ...change }), ok(ownBottleSchema, { ...bottle, ...change, slot: null })]).toEqual([false, true]);
    }
    for (const vintageKind of ["non_vintage", "unknown"]) expect(ok(ownBottleSchema, { ...bottle, wine: { ...bottle.wine, vintageKind, vintageYear: null } })).toBe(true);
    for (const key of Object.keys(bottle)) expect(ok(ownBottleSchema, { ...bottle, [key]: undefined }), key).toBe(false);
  });

  it("answers each view for one account, with at most a page of rows", () => {
    const counts = { sealed: 1, open: 0, closed: 0 };
    const bodies = {
      bottle: { bottle, sameWine: 6, rows: ENTRIES, next: null }, wine: { counts, rows: [bottle], next: "a" }, gone: { rows: [bottle], next: null },
      records: { rows: ENTRIES.map((entry) => ({ bottleId: id(1), wine: bottle.wine, capacityMl: 750, gone: false, entry })), next: null },
    };
    for (const view of ["bottle", "wine", "gone", "records"] as const) {
      const [answer, body] = [{ version: 1, accountId: id(9), view }, bodies[view]];
      expect(ok(bottlesViewAnswerSchema(view), { ...answer, body }), view).toBe(true);
      expect([...loose(bottlesViewAnswerSchema(view), { ...answer, body }), ...lacking(bottlesViewAnswerSchema(view), { ...answer, body })]).toEqual([]);
      expect(ok(bottlesViewAnswerSchema(view), { ...answer, view: "other", body })).toBe(false);
      const full = (length: number) => ({ ...answer, body: { ...body, rows: Array.from({ length }, () => body.rows[0]) } });
      expect([ok(bottlesViewAnswerSchema(view), full(BOTTLES_PAGE_LIMIT)), ok(bottlesViewAnswerSchema(view), full(BOTTLES_PAGE_LIMIT + 1))]).toEqual([true, false]);
    }
  });

  it("asks for a bottle, a wine or everything, and never for a person", () => {
    const queries = [{ view: "bottle", id: id(1) }, { view: "wine", wineId: id(30) }, { view: "wine", wineId: id(30), editionId: id(31) }, { view: "gone" }, { view: "records" }];
    for (const query of queries) {
      expect(ok(bottlesQuerySchema, { ...query, after: "a".repeat(200) })).toBe(true);
      for (const extra of [{ accountId: id(9) }, { tenantId: id(9) }, { after: "" }, { after: "a".repeat(201) }]) expect(ok(bottlesQuerySchema, { ...query, ...extra })).toBe(false);
    }
    for (const query of [{ view: "bottle" }, { view: "bottle", id: "x" }, { view: "wine" }, { view: "wine", wineId: "x" }, { view: "wine", wineId: id(30), editionId: "x" }, { view: "all" }, {}]) expect(ok(bottlesQuerySchema, query)).toBe(false);
  });
});

describe("refusals", () => {
  it("has a status and a plain sentence for each, without words from the inside", () => {
    expect(Object.fromEntries(Object.entries(BOTTLES_REFUSALS).map(([code, { status }]) => [code, status]))).toEqual({
      SETUP_AUTH_REQUIRED: 401, SETUP_ACTOR_DISABLED: 403, ACCOUNT_CHANGED: 409, BOTTLES_REQUEST_INVALID: 400, BOTTLES_KEY_CONFLICT: 409, BOTTLES_NOT_FOUND: 404,
      BOTTLES_SERVICE_OFF: 403, BOTTLES_CHANGED: 409, BOTTLES_UNDO_UNAVAILABLE: 409, BOTTLES_CLAIM_CHANGED: 409, BOTTLES_CLAIMS_FULL: 409, BOTTLES_DATE_AHEAD: 422,
      BOTTLES_ENTRY_CHANGED: 409, BOTTLES_UNCONFIRMED: 503,
    });
    for (const [code, { message }] of Object.entries(BOTTLES_REFUSALS)) {
      expect(isBottlesRefusal(code)).toBe(true);
      expect(message, code).toMatch(/^[A-Z][^_]+\.$/);
      expect(message, code).not.toMatch(/tenant|actor|grant|scope|ledger|version|key/i);
    }
    for (const code of ["toString", "PHYSICAL_STALE_STATE", ""]) expect(isBottlesRefusal(code)).toBe(false);
  });
});
