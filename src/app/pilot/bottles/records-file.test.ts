import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { entryKindSchema, finishCommands } from "@/domains/pilot/bottles/port";

import { actorOf, ana, CELLAR, GIFT, HOME, leave, pretendBottles, RACK, rowsOf, TINTO, uuid } from "./bottles-test-helpers";
import { recordsFile, type RecordRow } from "./records-file";

let server: ReturnType<typeof pretendBottles>;
beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

async function records(): Promise<RecordRow[]> {
  const answer = await server.bottles.as(ana).read({ view: "records" });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.rows;
}
/** Reads the file the way a spreadsheet does, and leaves out the cells that say nothing. */
function table(csv: string): Record<string, string>[] {
  const [head, ...lines] = [...csv.matchAll(/((?:"(?:[^"]|"")*",?)+)\r\n/g)].map(([, line]) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map(([, cell]) => cell.replaceAll('""', '"')));
  return lines.map((cells) => Object.fromEntries(cells.map((cell, index) => [head[index], cell]).filter(([, cell]) => cell !== "")));
}
const run = (command: Parameters<typeof server.run>[1]) => server.run(ana, command);

describe("the copy of the histories", () => {
  it("has every kind of line, with all that is known of it", async () => {
    const [first, second] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, vintageKind: "unknown", vintageYear: null }, count: 2, note: "=From the \"old\" cellar" });
    server.bottles.move(first, CELLAR);
    server.bottles.put(first, RACK);
    await run({ kind: "open", bottleId: first, expectedVersion: 1, preservation: "argon" });
    const { operationKey } = await run({ kind: "pour", bottleId: first, expectedVersion: 2, remainingMl: 750, amountMl: 150 });
    await run({ kind: "undo", bottleId: first, expectedVersion: 3, remainingMl: 600, amountMl: 150, undoesKey: operationKey, sameBottleHere: true });
    const open = { bottleId: first, state: { status: "open", remainingMl: 750, version: 4 } } as const;
    for (const command of finishCommands(open, { kind: "waste", reason: "corked" })) await run(command);
    server.bottles.retire(first);
    const out = await run({ kind: "take_out", bottleId: second, expectedVersion: 0, reason: "broken", note: "+Fell" });
    await run({ kind: "put_back", bottleId: second, expectedVersion: 1, undoesKey: out.operationKey, sameBottleHere: true });
    const corrected = await run({ kind: "correct_year", bottleId: second, vintageKind: "year", vintageYear: 2016, seen: { vintageKind: "unknown", vintageYear: null } });
    const old = await run({ kind: "add_claim", bottleId: second, claim: { ...GIFT, words: "From a cousin,\nin spring" } });
    await run({ kind: "correct_claim", bottleId: second, entryId: old.entryId, claim: { ...GIFT, kind: "bought", when: null, words: null, confidence: "unsure" } });
    const [now] = await rowsOf(server, second, "claim");
    await run({ kind: "take_back_claim", bottleId: second, entryId: now.entryId });

    // The fake has no way to measure a bottle.
    const rows = (await records()).flatMap((row) => (row.bottleId === first && row.entry.kind === "waste"
      ? [{ ...row, entry: { kind: "count" as const, entryId: uuid(77), at: row.entry.at, version: 4, remainingMl: 750 } }, row] : [row]));
    const { csv, lines, bottles } = recordsFile(rows), read = table(csv);
    expect(new Set(rows.map(({ entry }) => entry.kind))).toEqual(new Set(entryKindSchema.options));
    // The correction stands on one row of the history and on two lines here.
    expect([lines, bottles, read.length]).toEqual([rows.length + 1, 2, rows.length + 1]);
    const wine = { producer: "Casa Verde", wine: "Tinto", vintage_kind: "year", vintage_year: "2016", volume_ml: "750" };
    const [one, two] = [{ bottle_id: first, ...wine, in_collection: "no" }, { bottle_id: second, ...wine, in_collection: "yes" }];
    const entries = rows.filter(({ bottleId }) => bottleId === first).map(({ entry }) => entry);
    const at = (kind: string) => { const found = entries.find((entry) => entry.kind === kind)!; return { line_id: found.entryId, recorded_utc: found.at }; };
    const [ledger, storage, receipt, owner] = ["Recorded by Terroir", "From your storage map", "Recorded when it was added", "What you said"].map((recorded_by) => ({ recorded_by }));
    const rack = { storage_id: RACK.unitId, storage: "Hall rack", slot: "Row 2, column 4" };
    const added = { ...receipt, ...at("added"), event: "Added to your collection", bottles_added: "2", location_id: HOME.locationId, location: "Home", note: "'=From the \"old\" cellar" };
    // The two bottles share it, like the line that says when they were added.
    const year = { ...owner, line_id: corrected.entryId, recorded_utc: at("year").recorded_utc, event: "Vintage corrected", vintage_kind_before: "unknown", vintage_kind_after: "year", vintage_year_after: "2016" };
    expect(read.filter(({ bottle_id }) => bottle_id === first)).toEqual([
      { ...one, ...added },
      { ...one, ...ledger, ...at("move"), event: "Moved", from_location_id: HOME.locationId, from_location: "Home", location_id: CELLAR.locationId, location: "Home / Basement" },
      { ...one, ...storage, ...at("placed"), event: "Put in storage", ...rack },
      { ...one, ...ledger, ...at("open"), event: "Opened", kept_with: "argon" },
      { ...one, ...storage, ...at("left"), event: "Left storage", ...rack, reason: "The bottle was opened." },
      { ...one, ...ledger, ...at("pour"), event: "Poured", amount_ml: "150", left_ml: "600", undone: "yes" },
      { ...one, ...ledger, ...at("undo"), event: "Put back", amount_ml: "150", left_ml: "750", undoes_line_id: at("pour").line_id },
      { ...one, ...ledger, ...at("count"), event: "Measured what was left", left_ml: "750" },
      { ...one, ...ledger, ...at("waste"), event: "Threw away", amount_ml: "750", left_ml: "0", undone: "no", reason: "Corked" },
      { ...one, ...ledger, ...at("close"), event: "Finished" },
      { ...one, ...year },
    ]);
    const claim = { ...two, ...owner, how_you_know: "I was there" };
    expect(read.filter(({ bottle_id }) => bottle_id === second)).toEqual(expect.arrayContaining([
      { ...two, ...added }, { ...two, ...year },
      { ...two, ...ledger, line_id: out.entryId, recorded_utc: expect.any(String) as string, event: "Taken out of your collection", reason: "Broken", note: "'+Fell", undone: "yes" },
      { ...two, ...ledger, line_id: expect.any(String) as string, recorded_utc: expect.any(String) as string, event: "Put back in your collection", undoes_line_id: out.entryId },
      { ...claim, line_id: old.entryId, recorded_utc: now.earlier[0].at, event: "Received as a gift", date_you_gave: "2019-05", how_sure_you_are: "Sure", your_words: "From a cousin,\nin spring", corrected_by_line_id: now.entryId },
      { ...claim, line_id: now.entryId, recorded_utc: now.at, event: "Bought", how_sure_you_are: "Not sure", taken_back_utc: expect.stringMatching(/^2025-/) as string },
    ]));
  });

  it("has a line once when it came on two pages, and one that was corrected in between too", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), TINTO);
    const old = await run({ kind: "add_claim", bottleId: bottle, claim: GIFT });
    const before = await records();
    const now = await run({ kind: "correct_claim", bottleId: bottle, entryId: old.entryId, claim: { ...GIFT, when: "2020" } });
    const { csv, lines } = recordsFile([...before, ...await records()]);
    expect(table(csv).map(({ line_id }) => line_id).sort()).toEqual([before.find(({ entry }) => entry.kind === "added")!.entry.entryId, old.entryId, now.entryId].sort());
    expect(lines).toBe(3);
  });

  it("says what the year was before, and that a bottle is still out", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), TINTO);
    await run({ kind: "correct_year", bottleId: bottle, vintageKind: "non_vintage", vintageYear: null, seen: { vintageKind: "year", vintageYear: 2016 } });
    await run({ kind: "take_out", bottleId: bottle, expectedVersion: 0, reason: "sold", note: null });
    const [, year, out] = table(recordsFile(await records()).csv);
    expect(year).toMatchObject({ vintage_kind: "non_vintage", vintage_kind_before: "year", vintage_year_before: "2016", vintage_kind_after: "non_vintage" });
    expect(out).toMatchObject({ in_collection: "no", reason: "Sold", undone: "no" });
    expect([year.vintage_year, year.vintage_year_after, out.note]).toEqual([undefined, undefined, undefined]);
  });

  it("says one thing of a bottle that changed between two pages", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), TINTO);
    await run({ kind: "add_claim", bottleId: bottle, claim: { ...GIFT, when: null } });
    const [first] = await records();
    server.bottles.retire(bottle);
    const rows = [first, ...(await records()).slice(1)];
    expect(rows.map(({ gone }) => gone)).toEqual([false, true]);
    expect(table(recordsFile(rows).csv).map(({ in_collection }) => in_collection)).toEqual(["no", "no"]);
  });

  it("keeps the line that bottles share for each of them", async () => {
    server.bottles.add(actorOf(ana), { ...TINTO, count: 3 });
    expect(new Set(table(recordsFile(await records()).csv).map(({ bottle_id }) => bottle_id)).size).toBe(3);
  });

  it("leaves a cell empty for a vintage that nobody knows, and keeps words that the ledger has", () => {
    const row = { bottleId: uuid(1), wine: { producerName: "Casa", wineName: "Blanco", vintageKind: "unknown", vintageYear: null }, capacityMl: 1500, gone: false } as const;
    const { csv } = recordsFile([{ ...row, entry: { kind: "waste", entryId: uuid(2), at: "2025-05-01T12:00:00.000Z", version: 2, amountMl: 1, remainingMl: 2, operationKey: uuid(3), undone: false, reason: "Dropped it" } }]);
    expect(table(csv)).toEqual([expect.objectContaining({ vintage_kind: "unknown", volume_ml: "1500", reason: "Dropped it" })]);
    expect(csv.split("\r\n")).toHaveLength(3);
    expect(csv.split("\r\n")[0].split(",")).toHaveLength(csv.split("\r\n")[1].split(",").length);
    expect(table(csv)[0]).not.toHaveProperty("vintage_year");
    const left = { ...row, entry: { kind: "left", entryId: uuid(2), at: "2025-05-01T12:00:00.000Z", version: 2, ...RACK, reason: "A later reason" } } as const;
    const reasons = ["owner", "A later reason", null].map((reason) => table(recordsFile([{ ...left, entry: { ...left.entry, reason } }]).csv)[0].reason);
    expect(reasons).toEqual(["You took it out.", "A later reason", undefined]);
  });
});
