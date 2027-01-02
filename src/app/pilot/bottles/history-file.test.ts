import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { finishCommands, type BottlesRead, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";

import { actorOf, ana, CELLAR, GIFT, HOME, leave, pretendBottles, RACK, rowsOf, TINTO, uuid } from "./bottles-test-helpers";
import { historyFile, type FileRow } from "./history-file";

let server: ReturnType<typeof pretendBottles>;
beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

async function look(id: string): Promise<BottlesRead<"bottle">> {
  const answer = await server.bottles.as(ana).read({ view: "bottle", id });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value;
}
/** Reads the file the way a spreadsheet does, and leaves out the cells that say nothing. */
function table(csv: string): Record<string, string>[] {
  const [head, ...lines] = csv.split(/(?<=")\r\n/).filter(Boolean).map((line) => [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(([, cell]) => cell.replaceAll('""', '"')));
  return lines.map((cells) => Object.fromEntries(cells.map((cell, index) => [head[index], cell]).filter(([, cell]) => cell !== "")));
}
const rowsIn = ({ bottleId, wine, capacityMl, gone, state: { status } }: OwnBottle, entries: readonly HistoryEntry[]): FileRow[] => entries.map((entry) => ({ bottleId, wine, capacityMl, gone, status, entry }));
const run = (command: Parameters<typeof server.run>[1]) => server.run(ana, command);
const [LEDGER, STORAGE, RECEIPT, OWNER] = ["Recorded by Terroir", "From your storage map", "Recorded when it was added", "What you said"].map((recorded_by) => ({ recorded_by }));

describe("the file of a history", () => {
  it("has every line of a bottle that was finished, with all that is known of it", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, count: 2, note: "=From the \"old\" cellar" });
    server.bottles.move(bottle, CELLAR);
    server.bottles.put(bottle, RACK);
    await run({ kind: "open", bottleId: bottle, expectedVersion: 1, preservation: "argon" });
    const { operationKey } = await run({ kind: "pour", bottleId: bottle, expectedVersion: 2, remainingMl: 750, amountMl: 150 });
    await run({ kind: "undo", bottleId: bottle, expectedVersion: 3, remainingMl: 600, amountMl: 150, undoesKey: operationKey, sameBottleHere: true });
    const now = { bottleId: bottle, gone: false, state: { status: "open", remainingMl: 750, version: 4 } } as const;
    for (const command of finishCommands(now, { kind: "waste", reason: "corked" })) await run(command);
    server.bottles.retire(bottle);

    const { bottle: own, rows } = await look(bottle);
    // The fake has no way to measure a bottle.
    const all = rows.flatMap((entry): HistoryEntry[] => (entry.kind === "waste" ? [{ kind: "count", entryId: uuid(77), at: entry.at, version: 4, remainingMl: 750 }, entry] : [entry]));
    const { csv, lines } = historyFile(rowsIn(own, all));
    const about = { bottle_id: bottle, producer: "Casa Verde", wine: "Tinto", vintage_kind: "year", vintage_year: "2016", volume_ml: "750", status: "closed", in_collection: "no" };
    const at = (kind: string) => { const found = all.find((entry) => entry.kind === kind)!; return { line_id: found.entryId, recorded_utc: found.at }; };
    const rack = { storage_id: RACK.unitId, storage: "Hall rack", slot: "Row 2, column 4" };
    expect(lines).toBe(10);
    expect(table(csv)).toEqual([
      { ...RECEIPT, ...at("added"), event: "Added to your collection", bottles_added: "2", location_id: HOME.locationId, location: "Home", note: "'=From the \"old\" cellar" },
      { ...LEDGER, ...at("move"), event: "Moved", from_location_id: HOME.locationId, from_location: "Home", location_id: CELLAR.locationId, location: "Home / Basement" },
      { ...STORAGE, ...at("placed"), event: "Put in storage", ...rack },
      { ...LEDGER, ...at("open"), event: "Opened", kept_with: "argon" },
      { ...STORAGE, ...at("left"), event: "Left storage", ...rack, reason: "The bottle was opened." },
      { ...LEDGER, ...at("pour"), event: "Poured", amount_ml: "150", left_ml: "600", undone: "yes" },
      { ...LEDGER, ...at("undo"), event: "Put back", amount_ml: "150", left_ml: "750", undoes_line_id: at("pour").line_id },
      { ...LEDGER, ...at("count"), event: "Measured what was left", left_ml: "750" },
      { ...LEDGER, ...at("waste"), event: "Threw away", amount_ml: "750", left_ml: "0", undone: "no", reason: "Corked" },
      { ...LEDGER, ...at("close"), event: "Finished" },
    ].map((line) => ({ ...about, ...line })));
    // No line is shorter than the first one, which names the cells.
    expect(new Set(csv.trim().split("\r\n").map((line) => line.split('","').length)).size).toBe(1);
  });

  it("has what an owner says of a bottle too, each correction on a line of its own", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, vintageKind: "unknown", vintageYear: null } });
    const out = await run({ kind: "take_out", bottleId: bottle, expectedVersion: 0, reason: "broken", note: "+Fell" });
    await run({ kind: "put_back", bottleId: bottle, expectedVersion: 1, undoesKey: out.operationKey, sameBottleHere: true });
    await run({ kind: "correct_year", bottleId: bottle, vintageKind: "year", vintageYear: 2016, seen: { vintageKind: "unknown", vintageYear: null } });
    const old = await run({ kind: "add_claim", bottleId: bottle, claim: { ...GIFT, words: "From a cousin,\nin spring" } });
    await run({ kind: "correct_claim", bottleId: bottle, entryId: old.entryId, claim: { ...GIFT, kind: "bought", when: null, words: null, confidence: "unsure" } });
    const [now] = await rowsOf(server, bottle, "claim");
    await run({ kind: "take_back_claim", bottleId: bottle, entryId: now.entryId });
    const { bottle: own, rows } = await look(bottle);
    const { csv, lines } = historyFile(rowsIn(own, rows)), read = table(csv);
    // The correction stands on one row of the history and on two lines here.
    expect([lines, read.length]).toEqual([rows.length + 1, rows.length + 1]);
    const claim = { ...OWNER, how_you_know: "I was there" };
    expect(read).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...LEDGER, line_id: out.entryId, event: "Taken out of your collection", reason: "Broken", note: "'+Fell", undone: "yes" }),
      expect.objectContaining({ ...LEDGER, event: "Put back in your collection", undoes_line_id: out.entryId }),
      expect.objectContaining({ ...OWNER, event: "Vintage corrected", vintage_kind_before: "unknown", vintage_kind_after: "year", vintage_year_after: "2016" }),
      expect.objectContaining({ ...claim, line_id: old.entryId, event: "Received as a gift", date_you_gave: "2019-05", how_sure_you_are: "Sure", your_words: "From a cousin,\nin spring", corrected_by_line_id: now.entryId }),
      expect.objectContaining({ ...claim, line_id: now.entryId, recorded_utc: now.at, event: "Bought", how_sure_you_are: "Not sure", taken_back_utc: expect.stringMatching(/^2025-/) as string }),
    ]));
  });

  it("has a line once when it came on two pages, as the newest page has it", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), TINTO);
    await run({ kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
    const { operationKey } = await run({ kind: "pour", bottleId: bottle, expectedVersion: 1, remainingMl: 750, amountMl: 150 });
    const old = await run({ kind: "add_claim", bottleId: bottle, claim: GIFT }), other = await run({ kind: "add_claim", bottleId: bottle, claim: { ...GIFT, kind: "bought" } });
    const before = await look(bottle);
    await run({ kind: "take_back_claim", bottleId: bottle, entryId: other.entryId });
    await run({ kind: "undo", bottleId: bottle, expectedVersion: 2, remainingMl: 600, amountMl: 150, undoesKey: operationKey, sameBottleHere: true });
    const now = await run({ kind: "correct_claim", bottleId: bottle, entryId: old.entryId, claim: { ...GIFT, when: "2020" } });
    const after = await look(bottle);
    // The undo came while the pages were read, so the page with the pour didn't know of it.
    const read = table(historyFile([...rowsIn(before.bottle, before.rows), ...rowsIn(after.bottle, after.rows.filter(({ kind }) => kind !== "pour"))]).csv);
    expect(read.map(({ event }) => event).sort()).toEqual(["Added to your collection", "Bought", "Opened", "Poured", "Put back", "Received as a gift", "Received as a gift"]);
    expect(read.find(({ event }) => event === "Poured")).toMatchObject({ undone: "yes" });
    expect(read.find(({ event }) => event === "Bought")).toHaveProperty("taken_back_utc");
    expect(read.filter(({ event }) => event === "Received as a gift").map(({ line_id }) => line_id)).toEqual([old.entryId, now.entryId]);
  });

  it("leaves a cell empty for a vintage that nobody knows, and keeps words that the ledger has", async () => {
    const [id] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, vintageKind: "unknown", vintageYear: null } });
    const { bottle } = await look(id);
    const [line] = table(historyFile(rowsIn(bottle, [{ kind: "waste", entryId: uuid(2), at: "2025-05-01T12:00:00.000000Z", version: 2, amountMl: 1, remainingMl: 2, operationKey: uuid(3), undone: false, reason: "Dropped it" }])).csv);
    expect(line).toMatchObject({ vintage_kind: "unknown", status: "sealed", in_collection: "yes", reason: "Dropped it" });
    expect(line).not.toHaveProperty("vintage_year");
  });

  it("has the lines of many bottles, each with its own, and no state that nobody read", async () => {
    // Added together, so both have the same first line.
    const [one, two] = server.bottles.add(actorOf(ana), { ...TINTO, count: 2 }).toSorted();
    await run({ kind: "add_claim", bottleId: two, claim: GIFT });
    const answer = await server.bottles.as(ana).read({ view: "records" });
    if (!answer.ok) throw new Error(answer.refusal);
    const { rows } = answer.value, [first] = rows;
    expect(first.bottleId).toBe(one);
    // It was taken out and its wine corrected while the pages were read.
    const wine = { ...first.wine, vintageYear: 2017 };
    const { csv, lines, bottles } = historyFile([...rows, { ...first, wine, gone: true }]), read = table(csv);
    expect([lines, bottles, read.map(({ bottle_id, event, vintage_year, in_collection }) => [bottle_id, event, vintage_year, in_collection])]).toEqual([3, 2, [
      [one, "Added to your collection", "2017", "no"], [two, "Received as a gift", "2016", "yes"], [two, "Added to your collection", "2016", "yes"],
    ]]);
    expect(csv.split("\r\n")[0]).not.toContain("status");
  });
});
