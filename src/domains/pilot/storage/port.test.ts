import { describe, expect, it } from "vitest";

import {
  addressSchema, cornersSchema, isStorageRefusal, matchesStorageResult, newRowSchema, rowSchema, rowsSchema, slotEventSchema, SLOT_LEFT_REASONS,
  STORAGE_ARRANGE_MAX, STORAGE_COLUMNS_MAX, STORAGE_DEPTH_MAX, STORAGE_LOOKS, STORAGE_NAME_MAX, STORAGE_PAGE_LIMIT, STORAGE_PILE_MAX,
  STORAGE_HOURLY_ALLOWANCE, STORAGE_REFUSALS, STORAGE_ROWS_MAX, STORAGE_SLOTS_MAX, STORAGE_UNITS_MAX, STORAGE_VIEWS, storageCommandSchema, storageQuerySchema, storageRequestSchema,
  storageResultSchema, storageViewAnswerSchema, type StorageCommand, type StorageRequest, type StorageResult,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2027-01-02T03:04:05.000006Z";
const row = { columns: 6, holds: 1, pile: false, missing: [], height: 10 };
const kept = { ...row, from: { row: 1, shift: 0 } };
const corners = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }];
const said = { name: "Rack by the door", look: "rack", placeId: id(3), photo: { mediaId: id(4), description: null, corners } };
const known = { unitId: id(5), expectedVersion: 2 };
const slot = (line: number, column: number, place: number | null = 1) => ({ row: line, column, place });
const move = (n: number, from: object | null, to: object | null) => ({ bottleId: id(100 + n), from: from && { unitId: id(5), ...from }, to });
const COMMANDS: Record<string, Record<string, unknown>> = {
  create_unit: { kind: "create_unit", ...said, rows: [row] },
  change_unit: { kind: "change_unit", ...known, ...said, rows: [kept], takesOut: 0 },
  delete_unit: { kind: "delete_unit", ...known, takesOut: 3 },
  arrange: { kind: "arrange", ...known, moves: [move(1, null, slot(1, 1))] },
};
const KINDS = Object.keys(COMMANDS) as StorageCommand["kind"][];
const takes = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success;
const arranges = (...moves: object[]) => takes(storageCommandSchema, { ...COMMANDS.arrange, moves });

describe("storage commands", () => {
  it("has a valid example of every command, and an answer for each", () => {
    expect(storageCommandSchema.options.map(({ shape }) => shape.kind.value).sort()).toEqual([...KINDS].sort());
    expect([...storageResultSchema.shape.kind.options].sort()).toEqual([...KINDS].sort());
    for (const command of Object.values(COMMANDS)) expect(takes(storageCommandSchema, command), String(command.kind)).toBe(true);
  });

  it.each(Object.values(COMMANDS))("refuses $kind with any field missing, or with a field it does not know", (command) => {
    for (const missing of Object.keys(command)) expect(takes(storageCommandSchema, { ...command, [missing]: undefined }), missing).toBe(false);
    for (const extra of ["actorId", "tenantId", "confirmed", "suggested"]) expect(takes(storageCommandSchema, { ...command, [extra]: id(9) }), extra).toBe(false);
  });

  it("needs the account and the cellar the page showed, and a key", () => {
    const request = { version: 1, accountId: id(1), tenantId: id(2), operationKey: id(6), command: COMMANDS.create_unit };
    expect(takes(storageRequestSchema, request)).toBe(true);
    for (const missing of Object.keys(request)) expect(takes(storageRequestSchema, { ...request, [missing]: undefined }), missing).toBe(false);
    const letters = "abcdef00-0000-4000-8000-000000000001";
    expect(takes(storageRequestSchema, { ...request, operationKey: letters })).toBe(true);
    for (const operationKey of ["again", letters.toUpperCase(), `${letters}0`, ` ${letters}`]) expect(takes(storageRequestSchema, { ...request, operationKey }), operationKey).toBe(false);
  });

  it("has the numbers that the migration repeats", () => {
    expect({ STORAGE_HOURLY_ALLOWANCE, STORAGE_UNITS_MAX, STORAGE_ROWS_MAX, STORAGE_COLUMNS_MAX, STORAGE_SLOTS_MAX, STORAGE_DEPTH_MAX }).toEqual({
      STORAGE_HOURLY_ALLOWANCE: { storage_map: 60 }, STORAGE_UNITS_MAX: 100, STORAGE_ROWS_MAX: 40, STORAGE_COLUMNS_MAX: 40, STORAGE_SLOTS_MAX: 1200, STORAGE_DEPTH_MAX: 3,
    });
    expect([STORAGE_PILE_MAX, STORAGE_ARRANGE_MAX, STORAGE_NAME_MAX, STORAGE_PAGE_LIMIT]).toEqual([100, 100, 80, 50]);
  });

  it("takes only a version and a count that can exist", () => {
    const change = (more: object) => takes(storageCommandSchema, { ...COMMANDS.change_unit, ...more });
    expect([change({ expectedVersion: 1 }), change({ takesOut: 0 }), change({ takesOut: STORAGE_SLOTS_MAX })]).toEqual([true, true, true]);
    for (const more of [{ expectedVersion: 0 }, { expectedVersion: 1.5 }, { takesOut: -1 }, { takesOut: 1.5 }, { takesOut: STORAGE_SLOTS_MAX + 1 }]) {
      expect(change(more), JSON.stringify(more)).toBe(false);
    }
  });

  it("takes a plain name of up to 80 characters", () => {
    const named = (name: string) => takes(storageCommandSchema, { ...COMMANDS.create_unit, name });
    for (const name of ["R", "é".repeat(STORAGE_NAME_MAX), "Étagère 🍷"]) expect(named(name), name).toBe(true);
    for (const name of ["", "   ", "x".repeat(STORAGE_NAME_MAX + 1), "a\nb", "a\u0000b", "a\u009bb", "\ud83c"]) expect(named(name), JSON.stringify(name)).toBe(false);
    expect(storageCommandSchema.parse({ ...COMMANDS.create_unit, name: "  Rack  " })).toMatchObject({ name: "Rack" });
  });

  it("takes no photo, or one with or without a grid on it", () => {
    const shows = (photo: unknown) => takes(storageCommandSchema, { ...COMMANDS.create_unit, photo });
    expect(shows(null)).toBe(true);
    expect(shows({ ...said.photo, corners: null, description: "A rack with 24 slots." })).toBe(true);
    expect(shows({ ...said.photo, description: undefined })).toBe(false);
    expect(shows({ ...said.photo, corners: corners.slice(0, 3) })).toBe(false);
    expect(shows([said.photo])).toBe(false);
  });
});

describe("rows", () => {
  it.each<[string, boolean, object]>([
    ["one opening", true, { columns: 1 }],
    ["the widest", true, { columns: STORAGE_COLUMNS_MAX }],
    ["wider than that", false, { columns: STORAGE_COLUMNS_MAX + 1 }],
    ["none", false, { columns: 0 }],
    ["half a column", false, { columns: 1.5 }],
    ["the deepest", true, { holds: STORAGE_DEPTH_MAX }],
    ["deeper than that", false, { holds: STORAGE_DEPTH_MAX + 1 }],
    ["the largest pile", true, { holds: STORAGE_PILE_MAX, pile: true }],
    ["a larger pile", false, { holds: STORAGE_PILE_MAX + 1, pile: true }],
    ["a pile of one", false, { pile: true }],
    ["gaps from left to right", true, { missing: [1, 3, 6] }],
    ["gaps in another order", false, { missing: [3, 1] }],
    ["the same gap twice", false, { missing: [2, 2] }],
    ["a gap outside the row", false, { missing: [7] }],
    ["only gaps", false, { missing: [1, 2, 3, 4, 5, 6] }],
    ["the lowest", true, { height: 2 }],
    ["a flat row", false, { height: 1 }],
    ["the highest", true, { height: 100 }],
    ["higher than that", false, { height: 101 }],
  ])("%s: %s", (_name, expected, change) => {
    expect(takes(rowSchema, { ...row, ...change })).toBe(expected);
    expect(takes(newRowSchema, { ...kept, ...change })).toBe(expected);
  });

  it.each<[string, (rows: object[]) => boolean]>([
    ["a unit", (rows) => takes(rowsSchema, rows)],
    ["a changed unit", (rows) => takes(storageCommandSchema, { ...COMMANDS.change_unit, rows: rows.map((one) => ({ ...one, from: null })) })],
  ])("limits the rows and the slots of %s", (_name, accepts) => {
    const rows = (count: number, one: object = {}) => accepts(Array.from({ length: count }, () => ({ ...row, ...one })));
    expect([rows(0), rows(1), rows(STORAGE_ROWS_MAX), rows(STORAGE_ROWS_MAX + 1)]).toEqual([false, true, true, false]);
    const wide = { columns: 40, holds: 3 };
    expect([rows(STORAGE_SLOTS_MAX / 120, wide), rows(STORAGE_SLOTS_MAX / 120 + 1, wide)]).toEqual([true, false]);
  });

  it("lets each old row come back once at most", () => {
    const change = (...froms: (number | null)[]) => takes(storageCommandSchema, {
      ...COMMANDS.change_unit, rows: froms.map((line) => ({ ...row, from: line === null ? null : { row: line, shift: 0 } })),
    });
    expect([change(null, null, 1), change(2, 1), change(1, 1), change(0)]).toEqual([true, true, false, false]);
    expect(takes(storageCommandSchema, { ...COMMANDS.change_unit, rows: [row] })).toBe(false);
    expect(takes(storageCommandSchema, { ...COMMANDS.create_unit, rows: [kept] })).toBe(false);
  });

  it("can shift a row by up to a whole row to either side", () => {
    const shifts = (shift: number) => takes(newRowSchema, { ...kept, from: { row: 1, shift } });
    expect([-39, -1, 0, 39].map(shifts)).toEqual([true, true, true, true]);
    expect([-40, 40, 0.5].map(shifts)).toEqual([false, false, false]);
    expect(takes(newRowSchema, { ...kept, from: { row: STORAGE_ROWS_MAX + 1, shift: 0 } })).toBe(false);
  });

  it("takes corners up to one photo away on each side", () => {
    const widest = [[-10_000, -10_000], [20_000, -10_000], [20_000, 20_000], [-10_000, 20_000]];
    const taken = (points: number[][]) => takes(cornersSchema, points.map(([x, y]) => ({ x, y })));
    expect(taken(widest)).toBe(true);
    for (const [corner, axis] of widest.flatMap((_, index) => [[index, 0], [index, 1]])) {
      const further = widest.map((point, index) => point.map((value, other) => (index === corner && other === axis ? value + Math.sign(value) : value)));
      expect(taken(further), JSON.stringify(further)).toBe(false);
    }
  });

  it("takes corners only as whole numbers, and in a shape that holds a grid", () => {
    expect(takes(cornersSchema, corners)).toBe(true);
    expect(takes(cornersSchema, [corners[0], corners[1], { x: 10_000, y: 11_100 }, { x: 0, y: 11_100 }])).toBe(true);
    expect(takes(cornersSchema, [{ x: 0.5, y: 0 }, ...corners.slice(1)])).toBe(false);
    expect(takes(cornersSchema, [corners[1], corners[0], corners[3], corners[2]])).toBe(false);
    expect(takes(addressSchema, slot(1, 1, STORAGE_DEPTH_MAX + 1))).toBe(false);
  });
});

describe("arranging", () => {
  it("places, moves, swaps, takes out and brings bottles from another unit", () => {
    const [one, two] = [slot(1, 1), slot(1, 2)];
    expect(arranges(move(1, null, one), move(2, one, two), move(3, two, null))).toBe(true);
    expect(arranges(move(1, one, two), move(2, two, one))).toBe(true);
    // Straight down, and from the front to the back.
    expect([slot(2, 1), slot(1, 1, 2)].map((to) => arranges(move(1, one, to)))).toEqual([true, true]);
    expect(arranges(move(1, { ...one, unitId: id(6) }, one))).toBe(true);
    expect(arranges(move(1, null, slot(1, 1, null)), move(2, null, slot(1, 1, null)))).toBe(true);
    expect(arranges(move(1, null, slot(1, 11)), move(2, null, slot(11, 1)))).toBe(true);
    const pile = { ...one, place: null };
    expect(arranges(move(1, pile, null), move(2, pile, null))).toBe(true);
    expect(arranges(move(1, one, null), move(2, { ...one, unitId: id(6) }, two))).toBe(true);
  });

  it("refuses a bottle twice, a slot twice, and a move that does nothing or belongs to another unit", () => {
    const [one, two] = [slot(1, 1), slot(1, 2)];
    expect(arranges(move(1, null, one), move(1, one, two))).toBe(false);
    expect(arranges(move(1, null, one), move(2, null, one))).toBe(false);
    expect(arranges(move(1, one, one))).toBe(false);
    expect(arranges(move(1, one, null), move(2, one, null))).toBe(false);
    expect(arranges(move(1, null, null))).toBe(false);
    expect(arranges(move(1, { ...one, unitId: id(6) }, null))).toBe(false);
  });

  it("takes 1 to 100 bottles at a time", () => {
    const many = (count: number) => arranges(...Array.from({ length: count }, (_, n) => move(n, null, slot(1, 1, null))));
    expect([many(0), many(STORAGE_ARRANGE_MAX), many(STORAGE_ARRANGE_MAX + 1)]).toEqual([false, true, false]);
  });
});

describe("answers", () => {
  const request = (kind: StorageCommand["kind"]): StorageRequest =>
    storageRequestSchema.parse({ version: 1, accountId: id(1), tenantId: id(2), operationKey: id(6), command: COMMANDS[kind] });
  const result = (kind: StorageCommand["kind"], unitVersion: number | null, more: Partial<StorageResult> = {}): StorageResult =>
    storageResultSchema.parse({ version: 1, operationKey: id(6), replayed: false, kind, unitId: id(5), unitVersion, ...more });

  it.each<[StorageCommand["kind"], number | null, number | null]>([
    ["create_unit", 1, 2], ["change_unit", 3, 2], ["arrange", 2, 3], ["delete_unit", null, 3],
  ])("proves %s only with the version that comes after it", (kind, right, wrong) => {
    expect(matchesStorageResult(request(kind), result(kind, right))).toBe(true);
    expect(matchesStorageResult(request(kind), result(kind, right, { replayed: true }))).toBe(true);
    expect(matchesStorageResult(request(kind), result(kind, wrong))).toBe(false);
    expect(matchesStorageResult(request(kind), result(kind, right, { operationKey: id(7) }))).toBe(false);
    expect(matchesStorageResult(request(kind), result(KINDS.find((other) => other !== kind)!, right))).toBe(false);
    // A new unit's id isn't known before the answer.
    expect(matchesStorageResult(request(kind), result(kind, right, { unitId: id(8) }))).toBe(kind === "create_unit");
  });

  const bottle = { bottleId: id(101), packageId: id(7), producerName: "Domaine Exemple", wineName: "Blanc", vintageKind: "year", vintageYear: 2020, volumeMl: 750 };
  const place = { placeId: id(3), path: ["Cellar", "Back room"] };
  const spot = { unitId: id(5), unitName: "Rack", slotName: "Row 1, column 1", ...slot(1, 1) };
  const unit = {
    unitId: id(5), unitVersion: 1, name: "Rack", look: "rack", place, rows: [row], filled: 1,
    photo: { mediaId: id(4), description: null, width: 1536, height: 2048, corners: null },
  };
  const READS = {
    units: { units: [unit, { ...unit, photo: null }] },
    unit: { unit, bottles: [{ bottle, ...slot(1, 1) }], loose: 2 },
    find: { rows: [{ bottle, bottleVersion: 0, place, spot }, { bottle, bottleVersion: 3, place, spot: null }], next: id(101) },
    loose: { rows: [], next: null },
    places: { rows: [{ ...place, sealed: 4 }], next: null },
  };

  it("has a query and an answer for every view, with the account and the cellar it was made for", () => {
    const views = storageQuerySchema.options.map(({ shape }) => shape.view.value);
    expect(views.sort()).toEqual(Object.keys(STORAGE_VIEWS).sort());
    for (const [view, body] of Object.entries(READS)) {
      const answer = { version: 1, accountId: id(1), tenantId: id(2), view, body };
      const schema = storageViewAnswerSchema(view as keyof typeof READS);
      expect(schema.safeParse(answer).error, view).toBeUndefined();
      for (const missing of Object.keys(answer)) expect(takes(schema, { ...answer, [missing]: undefined }), missing).toBe(false);
      expect(takes(schema, { ...answer, body: { ...body, note: "" } })).toBe(false);
      for (const other of views) if (other !== view) expect(takes(schema, { ...answer, view: other }), other).toBe(false);
    }
  });

  it("never answers more than a page", () => {
    const rows = (length: number) => takes(STORAGE_VIEWS.find, { rows: Array.from({ length }, () => READS.find.rows[0]), next: null });
    expect([rows(STORAGE_PAGE_LIMIT), rows(STORAGE_PAGE_LIMIT + 1)]).toEqual([true, false]);
  });

  it("never answers a path that is deeper than the collection's own", () => {
    const deep = (length: number) => takes(STORAGE_VIEWS.places, { rows: [{ placeId: id(3), path: Array.from({ length }, () => "Room"), sealed: 0 }], next: null });
    expect([deep(0), deep(1), deep(100), deep(101)]).toEqual([false, true, true, false]);
  });

  it("never refuses words that are already stored", () => {
    for (const words of ["", " ", "x".repeat(500), "a\nb"]) {
      const found = { bottle: { ...bottle, producerName: words, wineName: words }, bottleVersion: 0, place: { ...place, path: [words] }, spot: { ...spot, unitName: words, slotName: words } };
      expect(takes(STORAGE_VIEWS.find, { rows: [found], next: null }), JSON.stringify(words)).toBe(true);
    }
  });

  it("asks for a cellar in every query, and for words in a search", () => {
    const tenantId = id(2);
    const good = [{ view: "units" }, { view: "unit", id: id(5) }, { view: "find", text: "blanc", after: id(101) }, { view: "loose", id: id(5) }, { view: "places" }];
    for (const query of good) {
      expect(takes(storageQuerySchema, { ...query, tenantId }), query.view).toBe(true);
      expect(takes(storageQuerySchema, query), query.view).toBe(false);
      expect(takes(storageQuerySchema, { ...query, tenantId, accountId: id(1) }), query.view).toBe(false);
    }
    for (const text of ["", "  ", "x".repeat(101), undefined]) expect(takes(storageQuerySchema, { view: "find", tenantId, text })).toBe(false);
  });

  it("gives a reason for every bottle that left, and none for one that was placed", () => {
    const event = { eventId: id(20), bottleId: id(101), kind: "left", unitId: id(5), unitName: "Rack", slotName: "Row 1, column 1", reason: "moved", bottleVersion: 0, at: AT };
    for (const reason of SLOT_LEFT_REASONS) expect(takes(slotEventSchema, { ...event, reason }), reason).toBe(true);
    expect(takes(slotEventSchema, { ...event, reason: null })).toBe(false);
    expect(takes(slotEventSchema, { ...event, kind: "placed", reason: null })).toBe(true);
    expect(takes(slotEventSchema, { ...event, kind: "placed" })).toBe(false);
    for (const at of ["2027-01-02T03:04:05Z", "2027-01-02T03:04:05.000006+01:00"]) expect(takes(slotEventSchema, { ...event, at }), at).toBe(false);
  });
});

describe("words", () => {
  it("has plain words for every look and refusal", () => {
    for (const text of Object.values(STORAGE_LOOKS)) expect(text).toMatch(/^[A-Z][a-z ]+$/);
    for (const { status, message } of Object.values(STORAGE_REFUSALS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(message).toMatch(/^[A-Z].*\.$/);
      expect(message).not.toMatch(/tenant|version|custody|STORAGE_/);
    }
  });

  it("knows its own refusals and nothing else", () => {
    expect(isStorageRefusal("STORAGE_SLOT_TAKEN")).toBe(true);
    for (const code of ["toString", "MEDIA_NOT_FOUND", ""]) expect(isStorageRefusal(code), code).toBe(false);
  });
});
