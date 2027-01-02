import { CLAIM_CONFIDENCES, CLAIM_KINDS, CLAIM_SOURCES, ENTRY_SOURCES, OUT_REASONS, WASTE_REASONS, type BottlesRead, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";
import { COLLECTION_LOCATION_SEPARATOR } from "@/domains/pilot/collection/contract";
import { csvCell } from "@/domains/pilot/csv";

import { LEFT, newestLines, reasonWords, SOURCE_WORDS } from "./history-words";

type Claim = Extract<HistoryEntry, { kind: "claim" }>;
/** One line of a bottle. `status` is only known where one bottle is read: for all of them the server doesn't say it. */
export type FileRow = BottlesRead<"records">["rows"][number] & { status?: OwnBottle["state"]["status"] };

/** The names that the copy of the collection has too are the same there, and so are its places, so both files can be put side by side. */
const COLUMNS = [
  "bottle_id", "producer", "wine", "vintage_kind", "vintage_year", "volume_ml", "status", "in_collection", "line_id", "recorded_utc", "recorded_by", "event",
  "amount_ml", "left_ml", "kept_with", "reason", "undone", "undoes_line_id", "location_id", "location", "from_location_id", "from_location",
  "storage_id", "storage", "slot", "bottles_added", "note", "vintage_kind_before", "vintage_year_before", "vintage_kind_after", "vintage_year_after", "date_you_gave", "how_you_know", "how_sure_you_are", "your_words", "taken_back_utc", "corrected_by_line_id",
] as const;
type Cells = Partial<Record<(typeof COLUMNS)[number], string | number | null>>;

const EVENTS: Record<Exclude<HistoryEntry["kind"], "claim">, string> = {
  added: "Added to your collection", open: "Opened", pour: "Poured", waste: "Threw away", undo: "Put back", close: "Finished",
  count: "Measured what was left", move: "Moved", placed: "Put in storage", left: "Left storage",
  take_out: "Taken out of your collection", put_back: "Put back in your collection", year: "Vintage corrected",
};
const nameOf = ({ path }: { path: readonly string[] }) => path.join(COLLECTION_LOCATION_SEPARATOR);

/** What only this kind of line has. */
function ownCells(entry: Exclude<HistoryEntry, Claim>): Cells {
  switch (entry.kind) {
    case "added": return { bottles_added: entry.count, location_id: entry.place.locationId, location: nameOf(entry.place), note: entry.note };
    case "open": return { kept_with: entry.preservation };
    case "pour": case "waste": return {
      amount_ml: entry.amountMl, left_ml: entry.remainingMl, undone: entry.undone ? "yes" : "no", ...(entry.kind === "waste" && { reason: reasonWords(WASTE_REASONS, entry.reason) }),
    };
    case "undo": return { amount_ml: entry.amountMl, left_ml: entry.remainingMl, undoes_line_id: entry.undoes };
    case "close": return {};
    case "count": return { left_ml: entry.remainingMl };
    case "move": return {
      from_location_id: entry.from.locationId, from_location: nameOf(entry.from), location_id: entry.to.locationId, location: nameOf(entry.to),
    };
    case "take_out": return { reason: reasonWords(OUT_REASONS, entry.reason), note: entry.note, undone: entry.undone ? "yes" : "no" };
    case "put_back": return { undoes_line_id: entry.undoes };
    case "year": return {
      vintage_kind_before: entry.before.vintageKind, vintage_year_before: entry.before.vintageYear, vintage_kind_after: entry.after.vintageKind, vintage_year_after: entry.after.vintageYear,
    };
    case "placed": case "left": return { storage_id: entry.unitId, storage: entry.unitName, slot: entry.slotName, ...(entry.kind === "left" && { reason: LEFT[entry.reason] }) };
  }
}

/** What the owner said before stands on lines of its own, oldest first, so a correction hides nothing. */
const claimLines = ({ entryId, at, said, takenBackAt, earlier }: Claim): Cells[] =>
  [...earlier, { entryId, at, said }].map((one, index, all) => ({
    line_id: one.entryId, recorded_utc: one.at, event: CLAIM_KINDS[one.said.kind], date_you_gave: one.said.when, how_you_know: CLAIM_SOURCES[one.said.source],
    how_sure_you_are: CLAIM_CONFIDENCES[one.said.confidence], your_words: one.said.words, corrected_by_line_id: all[index + 1]?.entryId ?? null,
    taken_back_utc: index === all.length - 1 ? takenBackAt : null,
  }));

/**
 * The whole history of one bottle or of many as a table, one line for each thing that was recorded, in the order that it was read. A line
 * that came twice, because something changed between two pages, is there once. Every line names its bottle.
 */
export function historyFile(rows: readonly FileRow[]): { csv: string; lines: number; bottles: number } {
  const byBottle = new Map<string, FileRow[]>();
  for (const row of rows) {
    const own = byBottle.get(row.bottleId);
    if (own) own.push(row);
    else byBottle.set(row.bottleId, [row]);
  }
  const lines = [...byBottle].flatMap(([bottleId, own]) => {
    // A bottle can change between two pages. All its lines say what the last one said, so it never looks like two.
    const { wine, capacityMl, status, gone } = own[own.length - 1];
    const about: Cells = {
      bottle_id: bottleId, producer: wine.producerName, wine: wine.wineName, vintage_kind: wine.vintageKind, vintage_year: wine.vintageYear, volume_ml: capacityMl, status, in_collection: gone ? "no" : "yes",
    };
    const once = new Map(newestLines(own.map(({ entry }) => entry)).map((entry) => [entry.entryId, entry]));
    return [...once.values()].flatMap((entry) => (entry.kind === "claim" ? claimLines(entry) : [{ line_id: entry.entryId, recorded_utc: entry.at, event: EVENTS[entry.kind], ...ownCells(entry) }])
      .map((cells): Cells => ({ ...about, recorded_by: SOURCE_WORDS[ENTRY_SOURCES[entry.kind]], ...cells })));
  });
  const columns = COLUMNS.filter((column) => column !== "status" || rows.some(({ status }) => status !== undefined));
  const table = [columns.map(csvCell), ...lines.map((cells) => columns.map((column) => csvCell(cells[column] ?? null)))];
  return { csv: table.map((row) => `${row.join(",")}\r\n`).join(""), lines: lines.length, bottles: byBottle.size };
}
