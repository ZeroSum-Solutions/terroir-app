/**
 * Reads the cell text of an .xlsx workbook in the browser, so a cellar sheet shows up at once and nothing is sent
 * before the person has checked it. Only what a wine list needs: shared and inline strings, numbers and the last
 * saved answer of a formula. A format is read only to tell a date or a currency from a plain number. Macros and links are
 * ignored, and nothing in the file is run.
 */
import { currencyMarks } from "./amounts";

export type SheetRow = { row: number; cells: string[] };
/** `text` says how a text file separates its columns; a workbook has none. */
export type Sheet = { name: string; rows: SheetRow[]; text?: "plain" | "semicolons" };

export class SheetError extends Error {
  constructor(message: string) { super(message); this.name = "SheetError"; }
}

export const SHEET_FILE_LIMIT = 5 * 1024 * 1024;
const INFLATED_LIMIT = 60 * 1024 * 1024;
const COLUMN_LIMIT = 64;
const SHEET_ROW_LIMIT = 20_000;
const DAMAGED = "This spreadsheet can't be opened. Save it again as .xlsx or CSV and try once more.";
const TOO_LARGE = "This spreadsheet is too large to read here. Keep only the wine list and save it again.";

type Entry = { method: number; start: number; size: number };

/** The files in the zip, by name, from its central directory. */
function zipEntries(bytes: Uint8Array): Map<string, Entry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const lowest = Math.max(0, end - 65_535);
  while (end >= lowest && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < lowest) throw new SheetError(DAMAGED);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = new Map<string, Entry>();
  const names = new TextDecoder();
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new SheetError(DAMAGED);
    if (view.getUint16(at + 8, true) & 1) throw new SheetError("This spreadsheet has a password. Save a copy without one and try again.");
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    entries.set(names.decode(bytes.subarray(at + 46, at + 46 + nameLength)), {
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      start: local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

function unpacker(bytes: Uint8Array) {
  const entries = zipEntries(bytes);
  // Counted while unpacking: the sizes a file claims for itself can't be trusted.
  let left = INFLATED_LIMIT;
  return async (name: string): Promise<string | null> => {
    const entry = entries.get(name);
    if (!entry) return null;
    const packed = bytes.slice(entry.start, entry.start + entry.size);
    if (entry.method === 0) {
      left -= packed.length;
      if (left < 0) throw new SheetError(TOO_LARGE);
      return new TextDecoder().decode(packed);
    }
    if (entry.method !== 8) throw new SheetError(DAMAGED);
    const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      left -= value.length;
      if (left < 0) { await reader.cancel(); throw new SheetError(TOO_LARGE); }
      text += decoder.decode(value, { stream: true });
    }
  };
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
function plain(text: string): string {
  if (!text.includes("&") && !text.includes("_x")) return text;
  return text
    .replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (whole, hex?: string, decimal?: string, name?: string) => {
      if (name !== undefined) return NAMED[name] ?? whole;
      const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(decimal);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/_x([0-9A-F]{4})_/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

// Office may write every element with a prefix (<x:c>), so names are matched with an optional one.
const TEXT_RUN = /<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?t>/g;
const PHONETIC = /<(?:\w+:)?rPh[\s>][\s\S]*?<\/(?:\w+:)?rPh>/g;
/** The text of one string: its runs joined, without the reading aids some languages add. */
function runs(xml: string): string {
  let text = "";
  for (const match of xml.replace(PHONETIC, "").matchAll(TEXT_RUN)) text += match[1];
  return plain(text);
}

const attribute = (attributes: string, name: string): string | undefined =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes)?.slice(1).find((value) => value !== undefined);

function columnIndex(reference: string): number {
  let column = 0;
  for (const letter of /^[A-Z]+/.exec(reference)?.[0] ?? "") column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
}

/** 33.340000000000003 is how a file stores 33.34: fifteen digits is what a spreadsheet itself shows. */
export function numberText(stored: string): string {
  const value = Number(stored);
  if (stored.trim() === "" || !Number.isFinite(value)) return stored;
  const text = String(Number(value.toPrecision(15)));
  return text.includes("e") ? stored : text;
}

/** Built-in formats that show a date or a time, those of other languages included, and those that show dollars. */
const DATE_FORMAT = /^(1[4-9]|2[0-2]|2[7-9]|3[0-6]|4[5-7]|5[0-8])$/;
const DOLLAR_FORMAT = /^([5-8]|42|44)$/;
/** The currency a format writes beside the number: [$€-407], "EUR", $. */
function currencyOf(code: string): string {
  const written = [...code.matchAll(/\[\$([^\-\]]+)[^\]]*\]|"([^"]*)"|\\(.)|([$€£¥])/g)].map((match) => (match[1] ?? match[2] ?? match[3] ?? match[4]).trim());
  return written.find((text) => currencyMarks(text).join("") === text.toUpperCase() && text !== "") ?? "";
}

/** What each cell style shows: "date", a currency's own mark such as "€", or nothing special. */
function cellFormats(xml: string): string[] {
  const codes = new Map([...xml.matchAll(/<(?:\w+:)?numFmt(\s[^>]*?)\/?>/g)].map(([, attributes]) => [attribute(attributes, "numFmtId"), plain(attribute(attributes, "formatCode") ?? "")]));
  const styles = /<(?:\w+:)?cellXfs[\s>][\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(xml)?.[0] ?? "";
  return [...styles.matchAll(/<(?:\w+:)?xf(\s[^>]*?)?\/?>/g)].map(([, attributes = ""]) => {
    const id = attribute(attributes, "numFmtId") ?? "0";
    const code = codes.get(id);
    if (code === undefined) return DATE_FORMAT.test(id) ? "date" : DOLLAR_FORMAT.test(id) ? "$" : "";
    if (/[ymdhs]/i.test(code.replace(/"[^"]*"|\\.|\[(?![hms]+\])[^\]]*\]/gi, ""))) return "date";
    return currencyOf(code);
  });
}

function shownNumber(stored: string, format: string): string {
  const text = numberText(stored);
  if (text === "" || format === "") return text;
  if (format !== "date") return `${format}${text}`;
  const day = new Date(Date.UTC(1899, 11, 30) + Number(stored) * 86_400_000);
  return Number.isNaN(day.getTime()) ? "a date" : day.toISOString().slice(0, 10);
}

function sheetRows(xml: string, shared: string[], formats: string[]): SheetRow[] {
  const rows: SheetRow[] = [];
  let previous = 0;
  for (const match of xml.matchAll(/<(?:\w+:)?row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const row = Number(attribute(match[1] ?? "", "r") ?? previous + 1);
    previous = row;
    if (rows.length >= SHEET_ROW_LIMIT) throw new SheetError(TOO_LARGE);
    const cells: string[] = [];
    let column = -1;
    for (const cell of (match[2] ?? "").matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attributes = cell[1] ?? "";
      const reference = attribute(attributes, "r");
      column = reference ? columnIndex(reference) : column + 1;
      if (column < 0 || column >= COLUMN_LIMIT) continue;
      const type = attribute(attributes, "t") ?? "n";
      const content = cell[2] ?? "";
      const stored = /<(?:\w+:)?v(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?v>/.exec(content)?.[1] ?? "";
      const text = type === "s" ? shared[Number(stored)] ?? "" : type === "inlineStr" ? runs(content) : type === "n" ? shownNumber(stored, formats[Number(attribute(attributes, "s") ?? -1)] ?? "") : plain(stored);
      while (cells.length < column) cells.push("");
      cells[column] = text.trim();
    }
    rows.push({ row, cells });
  }
  return rows;
}

export async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  try {
    const read = unpacker(bytes);
    const [workbook, links, strings, styles] = [await read("xl/workbook.xml"), await read("xl/_rels/workbook.xml.rels"), await read("xl/sharedStrings.xml"), await read("xl/styles.xml")];
    if (workbook === null || links === null) throw new SheetError(DAMAGED);
    const targets = new Map([...links.matchAll(/<(?:\w+:)?Relationship(\s[^>]*?)\/?>/g)].map(([, attributes]) => [attribute(attributes, "Id"), attribute(attributes, "Target")]));
    const shared = [...(strings ?? "").matchAll(/<(?:\w+:)?si(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map((match) => runs(match[1] ?? ""));
    const formats = cellFormats(styles ?? "");
    const sheets: Sheet[] = [];
    for (const [, attributes] of workbook.matchAll(/<(?:\w+:)?sheet(\s[^>]*?)\/?>/g)) {
      if ((attribute(attributes, "state") ?? "visible") !== "visible") continue;
      const target = targets.get(attribute(attributes, "\\w+:id"));
      if (!target) continue;
      const xml = await read(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
      if (xml !== null) sheets.push({ name: plain(attribute(attributes, "name") ?? ""), rows: sheetRows(xml, shared, formats) });
    }
    return sheets;
  } catch (error) {
    if (error instanceof SheetError) throw error;
    throw new SheetError(DAMAGED);
  }
}
