import type { SalesLine, SalesServing } from "./contract";
import { csvRecords, isBlankRecord, type CsvRecord, type Separator } from "./csv-records";
import { derivedLineIds, sourceLineId, type DerivedIdFields } from "./ids";
import { venueClock } from "./local-time";
import { profileColumns, salesFileProfileSchema, tidyText, type SalesFileProfile } from "./profile";
import { readSalesRow, type RowIssue, type SalesRowFacts } from "./read-row";
import { expandServings } from "./servings";

export const SALES_FILE_MAX_BYTES = 1_048_576;
export const SALES_FILE_MAX_ROWS = 1_000;
export const SALES_FILE_MAX_SERVINGS = 5_000;

/** Rows that were not read, and why. `row` counts as a spreadsheet does; `lastRow` is later only for a broken quote. */
export type SalesRowProblem = { row: number; lastRow: number; issues: RowIssue[] };
export type SalesFileRefusal = { ok: false; problems: string[] };
export type SalesFileHeadings = { ok: true; separator: Separator; headings: string[] };
export type SalesFileReading = {
  ok: true;
  /** One per serving, in file order. */
  servings: SalesServing[];
  problems: SalesRowProblem[];
  /** rows = readRows + problemRows, always. Blank rows are counted apart; the heading row is not counted. */
  summary: { rows: number; readRows: number; problemRows: number; blankRows: number; servings: number };
};

const refuse = (...problems: string[]): SalesFileRefusal => ({ ok: false, problems });
const count = (value: number) => value.toLocaleString("en-US");

function decode(file: Uint8Array): string | SalesFileRefusal {
  if (file.byteLength > SALES_FILE_MAX_BYTES) return refuse("This file is larger than 1 MB. Split it into smaller files, such as one for each day, and add them one at a time.");
  try {
    // Drops a leading byte order mark. Bytes that are not UTF-8 are refused, because accents would be read wrongly.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file);
    return text.trim() === "" ? refuse("This file is empty.") : text;
  } catch {
    return refuse("The letters in this file can't be read. Save it again as CSV UTF-8 and add it once more.");
  }
}

function headingRecord(text: string, separator: Separator): CsvRecord | null {
  for (const record of csvRecords(text, separator)) if (!isBlankRecord(record)) return record;
  return null;
}

/** The column headings, for the person to say which is which. No row below them is returned. */
export function readSalesHeadings(file: Uint8Array, separator?: Separator): SalesFileHeadings | SalesFileRefusal {
  const text = decode(file);
  if (typeof text !== "string") return text;
  const options = (separator ? [separator] : [",", ";"] as const).map((mark) => ({ mark, record: headingRecord(text, mark) }))
    .filter((option) => option.record && !option.record.broken)
    .sort((a, b) => (b.record?.cells.length ?? 0) - (a.record?.cells.length ?? 0));
  const [best, other] = options;
  if (!best?.record) return refuse("The first row can't be read. It should hold the column headings.");
  if (best.record.cells.length < 2) return refuse("Only one column was found. Use a file with commas or semicolons between the columns.");
  if (other?.record?.cells.length === best.record.cells.length) return refuse("The first row has as many commas as semicolons. Choose which one separates the columns.");
  return { ok: true, separator: best.mark, headings: best.record.cells.map(tidyText) };
}

type Candidate = { row: number; facts: SalesRowFacts };

/** Finds the mapped columns by heading. A missing or repeated heading stops the file: a wrong column must never be read. */
function placeColumns(headings: string[], profile: SalesFileProfile): Map<string, number> | SalesFileRefusal {
  const places = new Map<string, number>();
  const problems: string[] = [];
  for (const name of profileColumns(profile)) {
    const first = headings.indexOf(name);
    if (first === -1) problems.push(`The column "${name}" is not in this file. Check the columns again.`);
    else if (headings.indexOf(name, first + 1) !== -1) problems.push(`The file has more than one column called "${name}". Rename one of them.`);
    else places.set(name, first);
  }
  return problems.length > 0 ? refuse(...problems) : places;
}

const sameFacts = (a: SalesRowFacts, b: SalesRowFacts) => JSON.stringify(a) === JSON.stringify(b);

/** Rows that use one till id and revision twice: a plain repeat counts once, and a contradiction counts for neither. */
function repeatedRows(candidates: Candidate[], idOf: (facts: SalesRowFacts) => string): Map<number, string> {
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const key = JSON.stringify([idOf(candidate.facts), candidate.facts.revision]);
    groups.set(key, [...groups.get(key) ?? [], candidate]);
  }
  const repeated = new Map<number, string>();
  for (const [first, ...rest] of groups.values()) {
    const clash = rest.find((candidate) => !sameFacts(candidate.facts, first.facts));
    if (clash) repeated.set(first.row, `Row ${clash.row} has the same line id but says something different. Check which one is right.`);
    for (const candidate of rest) {
      repeated.set(candidate.row, clash
        ? `Row ${first.row} has the same line id but this file gives more than one version of it. Check which one is right.`
        : `This is the same line as row ${first.row}. It is counted once.`);
    }
  }
  return repeated;
}

async function buildLines(candidates: Candidate[], profile: SalesFileProfile): Promise<{ lines: SalesLine[]; repeated: Map<number, string> }> {
  const toLine = ({ check: _check, line: _line, revision, revisionSequence, ...facts }: SalesRowFacts, sourceEventId: string, idOrigin: SalesLine["idOrigin"]): SalesLine => ({
    sourceEventId, idOrigin, revision, ...(revisionSequence === null ? {} : { revisionSequence }), ...facts,
  });
  if (profile.identity.kind === "derived") {
    const ids = await derivedLineIds(candidates.map(({ facts }): DerivedIdFields => facts));
    return { lines: candidates.map(({ facts }, index) => toLine(facts, ids[index], "derived")), repeated: new Map() };
  }
  const idOf = ({ check, line }: SalesRowFacts) => sourceLineId(...[check, line].filter((part) => part !== null));
  const repeated = repeatedRows(candidates, idOf);
  return { lines: candidates.filter(({ row }) => !repeated.has(row)).map(({ facts }) => toLine(facts, idOf(facts), "source")), repeated };
}

/**
 * Reads an ordinary sales export with the columns a person chose. Only the mapped columns come back; names of staff or
 * guests, card details and every other column are dropped here. A row is either read in full or reported with its number.
 * `timeZone` is the venue's named zone and has no fallback: a wrong zone would move every sale.
 */
export async function readSalesFile(file: Uint8Array, columnProfile: SalesFileProfile, timeZone: string): Promise<SalesFileReading | SalesFileRefusal> {
  const parsed = salesFileProfileSchema.safeParse(columnProfile);
  if (!parsed.success) return refuse("The column choices are not complete. Check the columns again.");
  const profile = parsed.data;
  const clock = venueClock(timeZone);
  if (!clock) return refuse("The venue's time zone is not set or not known, so the times can't be read.");
  const text = decode(file);
  if (typeof text !== "string") return text;

  const records: CsvRecord[] = [];
  let heading: CsvRecord | null = null;
  let rows = 0;
  let blankRows = 0;
  for (const record of csvRecords(text, profile.separator)) {
    if (isBlankRecord(record)) { blankRows += 1; continue; }
    if (!heading) { heading = record; continue; }
    records.push(record);
    rows += record.lastRow - record.row + 1;
  }
  if (!heading || heading.broken) return refuse("The first row can't be read. It should hold the column headings.");
  const places = placeColumns(heading.cells.map(tidyText), profile);
  if (!(places instanceof Map)) return places;
  if (rows === 0) return refuse("This file has headings but no sales.");
  if (rows > SALES_FILE_MAX_ROWS) return refuse(`This file has ${count(rows)} rows. Split it into files of at most ${count(SALES_FILE_MAX_ROWS)} rows and add them one at a time.`);

  const width = heading.cells.length;
  const candidates: Candidate[] = [];
  const problems: SalesRowProblem[] = [];
  for (const { row, lastRow, cells, broken } of records) {
    const report = (issues: RowIssue[]) => { problems.push({ row, lastRow, issues }); };
    // No value is quoted back from a row whose columns may have shifted: it could be a guest's name.
    if (broken) { report([{ field: null, message: broken }]); continue; }
    if (cells.length < width || cells.slice(width).some((cell) => cell.trim() !== "")) {
      report([{ field: null, message: `This row has ${cells.length} columns and the headings have ${width}, so the values can't be matched to their columns.` }]);
      continue;
    }
    const result = readSalesRow((name) => cells[places.get(name) ?? -1] ?? "", profile, clock);
    if (result.ok) candidates.push({ row, facts: result.facts });
    else report(result.issues);
  }

  const servingTotal = candidates.reduce((total, { facts }) => total + (facts.unit === "ml" ? 1 : facts.quantity), 0);
  if (servingTotal > SALES_FILE_MAX_SERVINGS) return refuse(`This file has ${count(servingTotal)} servings. Split it into files of at most ${count(SALES_FILE_MAX_SERVINGS)} servings and add them one at a time.`);

  const { lines, repeated } = await buildLines(candidates, profile);
  for (const [row, message] of repeated) problems.push({ row, lastRow: row, issues: [{ field: "line", message }] });
  problems.sort((a, b) => a.row - b.row);
  const servings = expandServings(lines);
  return {
    ok: true, servings, problems,
    summary: { rows, readRows: lines.length, problemRows: rows - lines.length, blankRows, servings: servings.length },
  };
}

