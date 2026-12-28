import { setupNameSchema } from "../onboarding-contract";
import { DEFAULT_VOLUME_ML, parseVintage, parseVolume, readRecords } from "../wine-csv";
import { findColumns, type Columns } from "./columns";
import { CELLAR_BOTTLES_MAX, CELLAR_COST_MAX, type CellarLine } from "./contract";
import { foldName, splitProducers } from "./producer-split";
import { readXlsx, SheetError, SHEET_FILE_LIMIT, type Sheet, type SheetRow } from "./xlsx";

/**
 * Turns a cellar sheet into lines to save. Every row with text ends up in one of two places: a line, with a note for
 * anything read differently from what the sheet says, or the rows left out, with the reason.
 */
export type NoteKind = "part_bottle" | "no_bottles" | "no_cost" | "cost_rounded" | "cost_unread" | "total_differs" | "vintage_unread" | "bottles_unread";
export type PlanLine = CellarLine & { full: string | null; sure: boolean; assumedSize: boolean; notes: { kind: NoteKind; text: string }[] };
export type LeftOut = { row: number; text: string; reason: string };
export type CellarPlan = { sheet: string; unread: string[]; lines: PlanLine[]; leftOut: LeftOut[]; repeats: number; hasBottles: boolean; hasCost: boolean };
export type CellarFile = { name: string; sha256: string; sheets: Sheet[] };

export const CELLAR_ROW_LIMIT = 5_000;

export async function readCellarFile(file: File): Promise<CellarFile> {
  if (file.size > SHEET_FILE_LIMIT) throw new SheetError("This file is over 5 MB. Keep only the wine list and save it again.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!zip && /\.(xls|numbers|pdf|ods)$/i.test(file.name)) throw new SheetError("Terroir reads .xlsx and CSV files. Save or export the list as one of those, then drop it again.");
  const [digest, sheets] = await Promise.all([crypto.subtle.digest("SHA-256", bytes), zip ? readXlsx(bytes) : textSheets(bytes)]);
  return { name: file.name, sha256: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join(""), sheets };
}

/** A CSV or tab-separated file, in the encodings spreadsheets save: UTF-8, UTF-16 and Windows. */
function textSheets(bytes: Uint8Array): Sheet[] {
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes);
  else {
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder("windows-1252").decode(bytes); }
  }
  if (text.includes("\u0000")) throw new SheetError("This file isn't a list Terroir can read. Use .xlsx or CSV.");
  const first = text.split(/\r\n|\n|\r/).find((line) => line.trim() !== "") ?? "";
  const count = (mark: string) => first.split(mark).length;
  const semicolons = count(";") > count(",") && count(";") > count("\t");
  // The reader knows commas and tabs. A list that uses semicolons has them turned into tabs outside quotes.
  const source = semicolons ? text.replace(/"(?:[^"]|"")*"|;/g, (part) => (part === ";" ? "\t" : part)) : text;
  const rows = readRecords(source, semicolons || count("\t") > count(",") ? "\t" : ",").map((record): SheetRow => {
    if (record.trouble) throw new SheetError(`Row ${record.row}: ${record.trouble}`);
    return { row: record.row, cells: record.cells };
  });
  return [{ name: "", rows }];
}

/** "$1,234.50" → 1234.50 as text. Null when it isn't an amount. */
function amountText(value: string): string | null {
  const text = value.replace(/[\s\u00a0]/g, "").replace(/^(?:US)?[$€£¥]|(?:USD|EUR|GBP|[$€£¥])$/gi, "");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) return text.replace(/,/g, "");
  if (/^\d+,\d{1,2}$/.test(text)) return text.replace(",", ".");
  return /^(\d+(\.\d*)?|\.\d+)$/.test(text) ? text : null;
}

/** An amount in the currency's smallest unit, by its digits and never as a fraction, so no cent is lost on the way. */
export function minorUnits(text: string, digits: number): { minor: bigint; rounded: boolean } {
  const [whole, part = ""] = text.split(".");
  const kept = part.slice(0, digits).padEnd(digits, "0");
  const rest = part.slice(digits);
  const minor = BigInt(`${whole || "0"}${kept}`) + (rest !== "" && rest[0] >= "5" ? BigInt(1) : BigInt(0));
  return { minor, rounded: /[1-9]/.test(rest) };
}

export function currencyDigits(currency: string): number {
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

type Read = Omit<PlanLine, "producer" | "wine" | "sure" | "full"> & { name: string; producerCell: string };

function readRow({ row, cells }: SheetRow, { at }: Columns, digits: number): Read | LeftOut | null {
  const cell = (field: keyof Columns["at"]) => (at[field] === undefined ? "" : (cells[at[field]] ?? "").replace(/\s+/g, " ").trim());
  const [name, producerCell, vintage, size, bottles, cost, total] = [cell("wine"), cell("producer"), cell("vintage"), cell("volume"), cell("bottles"), cell("cost"), cell("total")];
  const shown = [producerCell, name, vintage, size, bottles, cost, total].filter(Boolean).join(" · ");
  if (shown === "") return null;
  const out = (reason: string): LeftOut => ({ row, text: shown, reason });
  if (name === "" && producerCell === "") return out("There is no wine name in this row.");
  const volume = parseVolume(size);
  if (volume === "invalid") return out(`"${size}" is not a bottle size.`);
  const notes: PlanLine["notes"] = [];
  const note = (kind: NoteKind, text: string) => { notes.push({ kind, text }); };
  const year = parseVintage(vintage.replace(/^(\d{4})\.0+$/, "$1"));
  if (!year) note("vintage_unread", `"${vintage}" is not a year, so the vintage is saved as not known.`);

  const amount = bottles === "" ? null : amountText(bottles);
  const count = amount === null ? 0 : Math.floor(Number(amount));
  if (count > CELLAR_BOTTLES_MAX) return out(`${bottles} bottles is more than one row can hold.`);
  if (at.bottles !== undefined) {
    if (amount === null) note(bottles === "" ? "no_bottles" : "bottles_unread", bottles === "" ? "The sheet gives no number of bottles, so none are added." : `"${bottles}" is not a number of bottles, so none are added.`);
    else if (Number(amount) !== count) note("part_bottle", `The sheet says ${bottles} bottles. ${count === 0 ? "No whole bottle is added." : `${count} whole ${count === 1 ? "bottle is" : "bottles are"} added.`}`);
    else if (count === 0) note("no_bottles", "The sheet says 0 bottles. The wine is listed without stock.");
  }

  let costMinor: string | null = null;
  const price = cost === "" ? null : amountText(cost);
  if (price !== null) {
    const { minor, rounded } = minorUnits(price, digits);
    if (minor > CELLAR_COST_MAX) return out(`A cost of ${cost} is more than one bottle can have.`);
    costMinor = String(minor);
    if (rounded) note("cost_rounded", `The cost ${cost} is rounded.`);
  } else if (at.cost !== undefined) note(cost === "" ? "no_cost" : "cost_unread", cost === "" ? "The sheet gives no cost." : `"${cost}" is not a cost, so none is saved.`);
  const sum = total === "" ? null : amountText(total);
  if (sum !== null && price !== null && amount !== null && Math.abs(Number(price) * Number(amount) - Number(sum)) > 0.011) {
    note("total_differs", `The sheet's total is ${total}, but ${bottles} × ${cost} is ${(Number(price) * Number(amount)).toFixed(digits)}. The cost per bottle is used.`);
  }
  return { row, name, producerCell, ...(year ?? { vintageKind: "unknown" as const }), volumeMl: volume ?? DEFAULT_VOLUME_ML, assumedSize: volume === null, bottles: count, costMinor, notes };
}

export function planCellar(file: CellarFile, currency: string): CellarPlan {
  const picked = file.sheets.map((sheet) => ({ sheet, columns: findColumns(sheet.rows) })).find((item) => item.columns !== null);
  if (!picked?.columns) throw new SheetError("No row names the columns. The sheet needs a heading such as Wine Name, with Vintage, Quantity or Cost beside it.");
  const { sheet, columns } = picked;
  const digits = currencyDigits(currency);
  const leftOut: LeftOut[] = [];
  const read: Read[] = [];
  for (const row of sheet.rows.slice(columns.header + 1)) {
    const result = readRow(row, columns, digits);
    if (result === null) continue;
    if ("reason" in result) leftOut.push(result);
    else read.push(result);
  }
  if (read.length === 0) throw new SheetError("There are no wines under the headings of this sheet.");
  if (read.length > CELLAR_ROW_LIMIT) throw new SheetError(`This sheet has ${read.length.toLocaleString("en")} wines. Bring in up to ${CELLAR_ROW_LIMIT.toLocaleString("en")} at a time.`);

  const joined = read.filter((item) => item.producerCell === "" && item.name !== "");
  const own = read.map((item) => item.producerCell).filter(Boolean);
  const splits = new Map(splitProducers(joined.map((item) => item.name), own).map((split, index) => [joined[index].row, split]));
  const lines: PlanLine[] = [];
  const seen = new Set<string>();
  let repeats = 0;
  for (const { name, producerCell, ...rest } of read) {
    const split = splits.get(rest.row) ?? { producer: producerCell, wine: name || producerCell, sure: name !== "" };
    if (!setupNameSchema.safeParse(split.producer).success || !setupNameSchema.safeParse(split.wine).success) {
      leftOut.push({ row: rest.row, text: name || producerCell, reason: "The name is too long or has characters that can't be saved." });
      continue;
    }
    const line: PlanLine = { ...rest, ...split, full: splits.has(rest.row) ? name : null };
    const identity = [foldName(line.producer), foldName(line.wine), line.vintageKind, line.vintageYear ?? "", line.volumeMl].join("|");
    if (seen.has(identity)) repeats += 1;
    seen.add(identity);
    lines.push(line);
  }
  return { sheet: sheet.name, unread: columns.unread, lines, leftOut: leftOut.sort((a, b) => a.row - b.row), repeats, hasBottles: columns.at.bottles !== undefined, hasCost: columns.at.cost !== undefined };
}

/**
 * The person's own word for a producer, for every line that has it now. Where the sheet wrote producer and wine
 * together, the words move between the two and none is lost; otherwise only the producer's name changes.
 */
export function renameProducer(lines: PlanLine[], from: string, to: string): PlanLine[] {
  const producer = to.trim().replace(/\s+/g, " ");
  if (!setupNameSchema.safeParse(producer).success) return lines;
  const wanted = foldName(producer);
  return lines.map((line) => {
    if (line.producer !== from) return line;
    const words = line.full?.split(" ") ?? [];
    const end = words.findIndex((_, index) => foldName(words.slice(0, index + 1).join(" ")) === wanted) + 1;
    return { ...line, producer, wine: end > 0 && end < words.length ? words.slice(end).join(" ") : line.wine, sure: true };
  });
}
