import { SETUP_WINE_BATCH_LIMIT, wineLineSchema, type WineLine } from "./onboarding-contract";

/**
 * Reads a wine list pasted from a spreadsheet or a CSV file. Columns, in order: producer, wine, vintage, bottle size.
 * A first row naming the columns is skipped. The first row decides how columns are separated: tabs (a spreadsheet
 * copy) or commas (a CSV file). Double quotes may wrap a value, and a quoted value may run over several lines.
 * Nothing is dropped or guessed silently: every row becomes either a wine to review or a problem with its reason,
 * and a row whose columns cannot be told apart with certainty is a problem, never a wine.
 */
export const DEFAULT_VOLUME_ML = 750;

export type ParsedWine = { row: number; line: WineLine; assumedSize: boolean };
/** `retry` is true when the row should be fixed and read again; false when it repeats a wine that was taken. */
export type WineProblem = { row: number; text: string; reason: string; retry: boolean };
type Delimiter = "," | "\t";
export type ParsedWineList = { delimiter: Delimiter; wines: ParsedWine[]; problems: WineProblem[]; tooMany: boolean };

const HEADER_FIRST = new Set(["producer", "maker", "winery", "domaine", "estate"]);
const HEADER_SECOND = new Set(["wine", "name", "wine name", "cuvee", "cuvée", "label"]);
function isHeader(cells: string[]): boolean {
  return HEADER_FIRST.has((cells[0] ?? "").toLowerCase()) && HEADER_SECOND.has((cells[1] ?? "").toLowerCase());
}

/** One pasted row: its first line number, its text as pasted, its cells, or why its cells can't be read. */
export type PastedRecord = { row: number; raw: string; cells: string[]; trouble: string | null; others: boolean };

const UNCLOSED = "A quote mark is not closed, so the columns can't be told apart. Close the quote or remove it.";
const AFTER_QUOTE = "There is text after a closing quote mark, so the columns can't be told apart. Put the whole value inside the quotes.";

/**
 * Splits pasted text into rows and cells. A quote opens only at the start of a value; inside it, two quote marks are
 * one quote mark and line breaks belong to the value. A quote anywhere else is kept as written. `others` says the
 * row also holds the separator the paste does not use, outside quotes.
 */
export function readRecords(text: string, delimiter: Delimiter): PastedRecord[] {
  const other = delimiter === "," ? "\t" : ",";
  const records: PastedRecord[] = [];
  let index = 0;
  let line = 1;
  while (index < text.length) {
    const start = index;
    const row = line;
    const cells: string[] = [];
    let cell = "";
    let quoted = false;
    let closed = false;
    let trouble: string | null = null;
    let others = false;
    for (;;) {
      if (index >= text.length) { if (quoted) trouble = UNCLOSED; break; }
      const char = text[index];
      if (quoted) {
        if (char === "\"" && text[index + 1] === "\"") { cell += "\""; index += 2; continue; }
        if (char === "\"") { quoted = false; closed = true; index += 1; continue; }
        const width = char === "\r" && text[index + 1] === "\n" ? 2 : 1;
        if (char === "\r" || char === "\n") line += 1;
        cell += text.slice(index, index + width);
        index += width;
        continue;
      }
      if (char === "\r" || char === "\n") break;
      if (char === delimiter) { cells.push(cell.trim()); cell = ""; closed = false; index += 1; continue; }
      if (closed && !/\s/.test(char)) trouble ??= AFTER_QUOTE;
      else if (char === "\"" && cell.trim() === "" && !closed) { quoted = true; cell = ""; }
      else {
        if (char === other) others = true;
        if (!closed) cell += char;
      }
      index += 1;
    }
    cells.push(cell.trim());
    const end = index;
    if (text[index] === "\r" && text[index + 1] === "\n") index += 2;
    else if (index < text.length) index += 1;
    if (index > end) line += 1;
    records.push({ row, raw: text.slice(start, end), cells, trouble, others });
  }
  return records;
}

/** The first row with text decides: a tab outside quotes means a spreadsheet copy, otherwise commas. */
function pasteDelimiter(text: string): Delimiter {
  const first = readRecords(text, ",").find((record) => record.raw.trim() !== "");
  return first?.others ? "\t" : ",";
}

export function splitRow(text: string): string[] {
  return readRecords(text, pasteDelimiter(text))[0]?.cells ?? [""];
}

export function parseVintage(value: string): Pick<WineLine, "vintageKind" | "vintageYear"> | null {
  const text = value.trim().toLowerCase();
  if (text === "" || text === "unknown" || text === "?") return { vintageKind: "unknown" };
  if (["nv", "n/v", "non-vintage", "non vintage", "nonvintage"].includes(text)) return { vintageKind: "non_vintage" };
  if (/^\d{4}$/.test(text)) {
    const year = Number(text);
    return year >= 1800 && year <= 2200 ? { vintageKind: "year", vintageYear: year } : null;
  }
  return null;
}

/**
 * "750", "750ml", "750 ml", "75cl", "1.5L", "1,5 l", "0,375 l", "1,500 ml" → millilitres. A comma before exactly
 * three digits groups thousands, except after a leading 0 or before litres (a thousand litres is never a bottle);
 * any other single comma is a decimal point. Blank → null (the caller assumes 750 ml).
 */
export function parseVolume(value: string): number | null | "invalid" {
  const compact = value.trim().toLowerCase().replace(/\s+/g, "");
  if (compact === "") return null;
  const grouped = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?(ml|cl)?$/.test(compact);
  const text = grouped ? compact.replace(/,/g, "") : compact.replace(/^(\d+),(\d+)/, "$1.$2");
  const match = /^(\d+(?:\.\d+)?)(ml|cl|l)?$/.exec(text);
  if (!match) return "invalid";
  const amount = Number(match[1]);
  const unit = match[2] ?? (amount < 30 ? "l" : "ml");
  const ml = Math.round(unit === "l" ? amount * 1000 : unit === "cl" ? amount * 10 : amount);
  return ml >= 50 && ml <= 30000 ? ml : "invalid";
}

/** The same sameness the server uses: case and runs of spaces do not make a different wine. */
export function wineIdentity(line: WineLine): string {
  return [line.producer, line.wine, line.vintageKind, line.vintageYear ?? "", line.volumeMl]
    .map((part) => String(part).trim().replace(/\s+/g, " ").toLowerCase()).join("|");
}

function rowTrouble(record: PastedRecord, delimiter: Delimiter): string | null {
  if (record.trouble) return record.trouble;
  if (record.cells.some((cell) => /[\r\n]/.test(cell))) return "A value runs over more than one line. Put it on one line.";
  if (!record.others) return null;
  // A comma inside a spreadsheet cell is normal when all four columns are there; a tab in a CSV row never is.
  if (delimiter === "\t" && record.cells.length === 4) return null;
  return delimiter === ","
    ? "This row has a tab between values, but the list is separated by commas. Use one or the other."
    : "The list is separated by tabs, but this row also has commas, so the columns can't be told apart. Use tabs between all four columns, or add this wine by typing it in.";
}

export function parseWineList(text: string): ParsedWineList {
  const delimiter = pasteDelimiter(text);
  const wines: ParsedWine[] = [];
  const problems: WineProblem[] = [];
  const seen = new Map<string, number>();
  let first = true;
  for (const record of readRecords(text, delimiter)) {
    if (record.raw.trim() === "") continue;
    const { row, cells } = record;
    const problem = (reason: string, retry = true) => { problems.push({ row, text: record.raw, reason, retry }); };
    const header = first && !record.trouble && isHeader(cells);
    first = false;
    if (header) continue;
    const trouble = rowTrouble(record, delimiter);
    if (trouble) { problem(trouble); continue; }
    const [producer = "", wine = "", vintage = "", size = "", ...extra] = cells;
    if (extra.some((cell) => cell !== "")) { problem("Has more than four columns. Use producer, wine, vintage, bottle size."); continue; }
    if (producer === "") { problem("The producer is missing."); continue; }
    if (wine === "") { problem("The wine name is missing."); continue; }
    const parsedVintage = parseVintage(vintage);
    if (!parsedVintage) { problem(`"${vintage}" is not a vintage. Use a year such as 2019, or NV.`); continue; }
    const volume = parseVolume(size);
    if (volume === "invalid") { problem(`"${size}" is not a bottle size. Use a size such as 750 ml or 1.5 L.`); continue; }
    const checked = wineLineSchema.safeParse({ producer, wine, ...parsedVintage, volumeMl: volume ?? DEFAULT_VOLUME_ML });
    if (!checked.success) { problem("A name is too long or has characters that can't be saved."); continue; }
    const identity = wineIdentity(checked.data);
    const earlier = seen.get(identity);
    if (earlier !== undefined) { problem(`Same wine as row ${earlier} of this paste. It is added once.`, false); continue; }
    seen.set(identity, row);
    wines.push({ row, line: checked.data, assumedSize: volume === null });
  }
  return { delimiter, wines, problems, tooMany: wines.length > SETUP_WINE_BATCH_LIMIT };
}

/**
 * The paste box after a read: the rows still to fix, exactly as pasted, numbered as they now stand there. A row naming
 * the columns goes first, so the rows keep the separator they were read with whichever of them comes first or is fixed.
 * A repeat of a wine already taken is only reported (row 0).
 */
export function keptRows({ delimiter, problems }: Pick<ParsedWineList, "delimiter" | "problems">): { paste: string; problems: WineProblem[] } {
  const kept = [["Producer", "Wine", "Vintage", "Size"].join(delimiter)];
  let line = 2;
  const numbered = problems.map((problem) => {
    if (!problem.retry) return { ...problem, row: 0 };
    kept.push(problem.text);
    const row = line;
    line += problem.text.split(/\r\n|\n|\r/).length;
    return { ...problem, row };
  });
  return { paste: kept.length > 1 ? kept.join("\n") : "", problems: numbered };
}

export function describeVintage(line: Pick<WineLine, "vintageKind" | "vintageYear">): string {
  if (line.vintageKind === "year") return String(line.vintageYear);
  return line.vintageKind === "non_vintage" ? "NV" : "Vintage not known";
}

export function describeVolume(volumeMl: number): string {
  return volumeMl >= 1000 && volumeMl % 100 === 0 ? `${volumeMl / 1000} L` : `${volumeMl} ml`;
}
