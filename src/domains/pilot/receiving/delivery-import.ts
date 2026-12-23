import { describeVolume, parseVintage, parseVolume, readRecords, type PastedRecord } from "@/domains/setup/wine-csv";
import { deliveryDraftSchema, deliveryRowSchema, dispositionSchema, importDeliveryCsv, isOriginalFormat, newDeliveryRow, wholeCount, type DeliveryDraft, type DeliveryRow } from "./delivery-review";
import { normalizeIdentityText } from "./lookup";
import { MAX_RECEIVING_CSV_BYTES } from "./reviewed-csv";
import type { ReceivingScope } from "./review-draft";
import { isLedgerText } from "./text-rules";

/**
 * Reads a supplier's delivery list, or a sheet of opening stock, pasted from a spreadsheet or a CSV file. The first row
 * names the columns, in any order. Every other row becomes either a row to review or a problem with its reason; no row
 * is dropped and no unclear value is guessed.
 */
export const MAX_DELIVERY_ROWS = 100;
/** Longer columns are matched by the joined text alone. */
export const MAX_NAMED_LENGTH = 400;

type Field = "producer" | "wine" | "description" | "vintage" | "size" | "planned" | "arrived" | "accepted" | "excluded" | "disposition" | "note" | "invoice" | "unit";
type Fields = Record<Field, string>;
/** The producer and the wine as their own columns gave them, so one is never mistaken for the other. */
export type NamedColumns = { producer: string; wine: string };
export type DeliveryListRow = { sourceRow: number; product: string; sourceRef: string; /** Null when the list has no producer column. */ named: NamedColumns | null } & Pick<DeliveryRow, "planned" | "arrived" | "accepted" | "excluded" | "disposition" | "note">;
export type DeliveryListProblem = { sourceRow: number; text: string; reason: string };
export type DeliveryList = {
  rows: DeliveryListRow[]; problems: DeliveryListProblem[];
  /** Column names this list has that receiving does not read, such as a price. */
  unread: string[];
  /** Why nothing can be loaded from this paste at all. */
  refusal: string | null;
};

const HEADERS: Record<Field, readonly string[]> = {
  producer: ["producer", "producer name", "maker", "winery", "domaine", "estate"],
  wine: ["wine", "wine name", "name", "cuvee", "label"],
  description: ["description", "product", "product name", "product description", "item", "item name", "item description"],
  vintage: ["vintage", "year"],
  size: ["size", "bottle size", "format", "volume", "volume ml", "size ml"],
  planned: ["qty", "quantity", "count", "bottles", "bottle count", "package count", "packages", "planned", "ordered", "qty ordered", "quantity ordered", "units",
    "on hand", "qty on hand", "quantity on hand", "in stock", "stock"],
  arrived: ["arrived", "delivered", "received", "qty delivered", "qty received"],
  accepted: ["accepted"],
  excluded: ["excluded", "turned away", "rejected"],
  disposition: ["disposition"],
  note: ["note", "notes", "reason"],
  invoice: ["invoice", "invoice number", "invoice no", "invoice num", "delivery note", "delivery note number", "source ref", "reference", "ref"],
  unit: ["unit", "uom", "u m", "um", "unit of measure", "unit of measurement", "unit type", "qty unit", "quantity unit"],
};
const FIELD_OF = new Map(Object.entries(HEADERS).flatMap(([field, names]) => names.map((name) => [name, field as Field] as const)));
const COUNTS = [["planned", "quantity"], ["arrived", "arrived number"], ["accepted", "accepted number"], ["excluded", "turned-away number"]] as const;
const TOTALS = new Set(["total", "totals", "subtotal", "sub total", "grand total"]);
/** Units that count what a guest is poured from, one by one. A case, a pack or a dozen is none of these. */
const SINGLES = new Set(["b", "bt", "bts", "btl", "btls", "bot", "bottle", "bottles", "ea", "each", "pc", "pcs", "piece", "pieces", "unit", "units", "single", "singles", "can", "cans", "keg", "kegs"]);
/** "12x750", "6 x 75cl", "750ml x 12": how a supplier says bottles per case. It is not a number of bottles that came. */
const PACK_BEFORE = /(?<![\d.,])\d{1,2}\s*[x×]\s*(?=\d)/gi;
const PACK_AFTER = /\s*[x×]\s*\d{1,2}(?![\d.,])/gi;

/** A number with a unit of volume, anywhere in a supplier's words. */
export const VOLUME = /(?<![\d.,])(\d+(?:[.,]\d+)*)\s*(ml|cl|litres?|liters?|ltr|lt|l)(?![a-z'’])/gi;
/** "Case" in the words themselves: the count beside it may be cases. It can also be part of a name, so it only warns. */
export const CASE_WORDS: ReadonlySet<string> = new Set(["case", "cases", "cs"]);
/** The word for a case in a supplier's words, as written, or null. */
export function caseWord(text: string): string | null { return /(?<![\p{L}\d])(?:cases?|cs)(?![\p{L}\d])/iu.exec(text)?.[0] ?? null; }

/** The pack notation in a supplier's words, such as "12x750", or null. */
export function packNotation(text: string): string | null {
  return /(?<![\d.,])\d{1,2}\s*[x×]\s*\d+(?:[.,]\d+)?(?:\s*(?:ml|cl|l)\b)?|\d+(?:[.,]\d+)?\s*(?:ml|cl|l)\s*[x×]\s*\d{1,2}(?!\d)/i.exec(text)?.[0].trim() ?? null;
}
export function withoutPack(text: string): string {
  const alone = text.replace(PACK_BEFORE, "");
  return alone !== text ? alone : packNotation(text) ? text.replace(PACK_AFTER, "") : text;
}
/** A size cell in one spelling, "12x750 ml", so nothing reads it differently later. */
function sizeWords(cell: string, volumeMl: number): string {
  const pack = /^\s*(\d{1,2})\s*[x×]|[x×]\s*(\d{1,2})\s*$/i.exec(cell), count = pack?.[1] ?? pack?.[2];
  return `${count ? `${count}x` : ""}${describeVolume(volumeMl)}`;
}

/** Keeps the letters and numbers of every script: a word for "case" in another one must not vanish from "Qty" or from a unit. */
function headerName(cell: string): string {
  return cell.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/#/g, " number ").replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
}
/** Only an empty cell says nothing about the count. A dash or a mark is a unit nobody can read. */
const countsSingles = (unit: string) => unit.trim() === "" || /^[\p{L}\p{M}\p{N}\s./(),]+$/u.test(unit) && (SINGLES.has(headerName(unit)) || isSize(unit));

/** Words for more than one bottle at a time. */
const PACK_WORDS = ["case", "cases", "cs", "carton", "cartons", "ctn", "ctns", "pack", "packs", "pk", "pks", "dozen", "dozens", "doz", "dz", "箱", "ケース"];
/** "case of 12", "CS12", "12/cs" and "6-pack", read the way `headerName` spells them. */
const STARTS_PACKED = new RegExp(`^(?:(?:\\d+|half)\\s*)?(?:(?:${PACK_WORDS.filter((word) => /^[a-z]/.test(word)).join("|")})(?!\\p{L})|箱|ケース)`, "u");
const UNIT_WORDS = new Set(["unit", "units", "uom", "measure"]);
const PACKAGING_WORDS = new Set(["packaging", "package", "packages", "packing", "pack", "packs", "container", "containers", "type", "sold"]);
/** "Type" may also say what kind of wine it is, where CS is a grape. */
const WINE_WORDS = new Set(["wine", "grape", "grapes", "variety", "varietal", "colour", "color", "style"]);
const MONEY_WORDS = new Set(["price", "cost", "value", "total", "amount", "net", "gross", "discount", "tax", "vat", "deposit", "usd", "eur", "gbp", "cad", "aud", "chf", "jpy", "cny", "krw", "kwd"]);
const CURRENCY = /[\p{Sc}円元圓원]/u;
/** An amount of money or a percentage says nothing about what the count counts. */
const isAmount = (cell: string) => /\d/.test(cell) && (CURRENCY.test(cell) || cell.includes("%") || headerName(cell).split(" ").some((word) => /^[a-z]{3}$/.test(word) && MONEY_WORDS.has(word) && !["net", "tax", "vat"].includes(word)));
/** Words of another script in a heading may say what the number counts, so nothing under it can be taken as bottles. */
const hasOtherScript = (heading: string) => /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(heading);

/** True when a column that receiving doesn't read may say that the count is of cases or packs. */
function mayCountPacks(heading: string, cell: string): boolean {
  const words = headerName(heading).split(" "), has = (set: ReadonlySet<string>) => words.some((word) => set.has(word));
  if (cell.trim() === "" || has(MONEY_WORDS) || CURRENCY.test(heading) || isAmount(cell)) return false;
  const packed = STARTS_PACKED.test(headerName(cell)), other = hasOtherScript(heading);
  if (packed && (has(UNIT_WORDS) || other || has(PACKAGING_WORDS) && !has(WINE_WORDS))) return true;
  if (!has(UNIT_WORDS) || words.includes("size") || words.includes("volume")) return false;
  // "Unit (cases)" counts cases. "Units per case" and "Units/case" say how many bottles are in one.
  if (!words.includes("per") && !heading.includes("/") && words.some((word) => PACK_WORDS.includes(word))) return true;
  return other || !countsSingles(cell) && !/^[\d.,\s]+$/.test(cell);
}
/** Why the count of a row may not be bottles, going by a column that receiving doesn't read. A unit column that says single bottles settles it. */
function unreadUnit(columns: Columns, header: string[], cells: string[]): string | null {
  const unit = cells[columns.fields.indexOf("unit")] ?? "";
  if (unit.trim() !== "" && countsSingles(unit)) return null;
  const index = header.findIndex((heading, column) => columns.fields[column] === null && mayCountPacks(heading, cells[column] ?? ""));
  if (index < 0) return null;
  return `The column "${header[index]}" says "${cells[index]}", so the number may not count single bottles. Write how many bottles came and take that column out, then load the list again.`;
}

type Columns = { fields: (Field | null)[]; unread: string[] };
function readColumns(cells: string[]): Columns | string {
  const fields = cells.map((cell) => FIELD_OF.get(headerName(cell)) ?? null);
  if (!fields.some((field) => field === "producer" || field === "wine" || field === "description")) {
    return "The first row must name the columns, such as producer, wine, vintage, size, qty and invoice number. Add that row, then load the list again.";
  }
  if (!fields.includes("wine") && !fields.includes("description")) return "No column names the wine. Name one column wine or description, then load the list again.";
  for (const field of new Set(fields)) {
    const same = cells.filter((_, index) => field !== null && fields[index] === field);
    if (same.length > 1) return `The columns ${same.map((name) => `"${name}"`).join(" and ")} mean the same thing here. Keep one of them, then load the list again.`;
  }
  return { fields, unread: cells.filter((cell, index) => fields[index] === null && cell !== "") };
}

/**
 * A comma list may end in extra empty values only when its first row does too, which `width` then counts. Otherwise an
 * extra value means that a comma split a number, such as 1,000 bottles or 1,5 L, and every value after it is in the
 * wrong column.
 */
function rowTrouble(record: PastedRecord, delimiter: "," | "\t", width: number): string | null {
  if (record.trouble) return record.trouble;
  if (record.cells.some((cell) => /[\r\n]/.test(cell))) return "A value runs over more than one line. Put it on one line.";
  if (delimiter === "," && record.others) return "This row has a tab between values, but the list is separated by commas. Use one or the other.";
  if (record.cells.slice(width).some((cell) => cell !== "")) return "This row has more values than there are columns. If a name has a comma in it, put the name in double quotes.";
  if (delimiter === "," && record.cells.length > width) {
    return "This row has an extra comma, so a number such as 1,000 or 1,5 may have been split in two. Write numbers without a comma, such as 1000 or 1.5, and remove the extra comma. If every row ends in a comma, end the first row in one too.";
  }
  if (record.cells.length < width) return "This row has fewer values than there are columns, so they can’t be told apart. Leave a blank value for anything missing.";
  return null;
}

/** Every number in a text with its unit of volume, if it has one: "1.5 L 2019" says "1.5l" and "2019", and never "1 L". */
function numbersIn(text: string): { amount: string; unit: string }[] {
  return [...text.matchAll(/(\d+(?:[.,]\d+)*)(?:\s*(ml|cl|litres?|liters?|ltr|lt|l)(?![a-z'’]))?/gi)].map(([, amount, unit = ""]) => ({ amount: amount.replace(/,/g, "."), unit: unit.toLowerCase().replace(/^l.*$/, "l") }));
}
/** False when a size, a year or another number in `part` is not said, as a whole, in `other`. */
function saysNumbers(other: string, part: string): boolean {
  const said = numbersIn(other);
  return numbersIn(part).every(({ amount, unit }) => said.some((item) => item.amount === amount && (unit === "" || item.unit === unit)));
}

/** Joins the names a supplier splits over columns, leaving out one that another already says. Two that disagree on a size or a year both stay. */
function productText(parts: string[]): string {
  const kept: string[] = [];
  const words = (text: string) => normalizeIdentityText(text).split(" ").filter(Boolean);
  parts.forEach((part, index) => {
    const own = words(part);
    const others = [...kept, ...parts.slice(index + 1)];
    if (own.length > 0 && !others.some((other) => own.every((word) => words(other).includes(word)) && saysNumbers(other, part))) kept.push(part);
    else if (own.length === 0 && part !== "") kept.push(part);
  });
  return kept.join(" ");
}

/** Some lists put the bottle size in the unit column. A bare number there is not a size: it may be bottles per case. */
const isSize = (cell: string) => /[a-z]/i.test(cell) && typeof parseVolume(cell) === "number";

/** What the unit column adds about the wine itself: its size, that it comes in a can or a keg, or a bottle where the name says one of those. */
function unitWords(cell: string, name: string): string {
  if (/^(bottles?|btls?|bts?|bot)$/.test(headerName(cell))) return /\b(?:can|keg)s?\b/i.test(name) ? "bottle" : "";
  const volume = isSize(cell) ? parseVolume(cell) : null;
  return typeof volume === "number" ? describeVolume(volume) : /^(can|keg)s?$/.exec(headerName(cell))?.[1] ?? "";
}

function readRow(values: Fields, sourceRow: number): DeliveryListRow | string {
  const name = [values.producer, values.wine, values.description].filter(Boolean).join(" ");
  if (TOTALS.has(normalizeIdentityText(name))) return "This looks like a total, not a wine.";
  if (values.wine === "" && values.description === "") return "The wine is missing.";
  const vintage = parseVintage(values.vintage);
  if (!vintage) return `"${values.vintage}" is not a vintage. Use a year such as 2019, or NV.`;
  const volume = parseVolume(withoutPack(values.size));
  if (volume === "invalid") return `"${values.size}" is not a bottle size. Use a size such as 750 ml or 1.5 L.`;
  for (const [field, words] of COUNTS) {
    if (values[field] !== "" && wholeCount(values[field]) === null) return `"${values[field]}" is not a whole number of bottles, so the ${words} can’t be read.`;
  }
  if (COUNTS.some(([field]) => values[field] !== "") && !countsSingles(values.unit)) {
    return `The unit is "${values.unit}", so the number may not count single bottles. Write how many bottles came and make the unit bottle, then load the list again.`;
  }
  const disposition = dispositionSchema.safeParse(values.disposition === "" ? "none" : values.disposition);
  if (!disposition.success) return `"${values.disposition}" is not a disposition. Use none, delivery_difference, excluded, damage or substitution.`;
  if (values.invoice !== "" && !isLedgerText(values.invoice, 400)) return "The invoice number is too long or has characters that can’t be saved.";
  if (values.note.length > 400) return "The note is longer than 400 characters.";
  const vintageText = vintage.vintageKind === "year" ? String(vintage.vintageYear) : vintage.vintageKind === "non_vintage" ? "NV" : "";
  // The vintage and size columns are always written out: "1 L" must not vanish because the description says "1.5 L".
  const product = [productText([values.producer, values.wine, values.description]), vintageText, volume === null ? "" : sizeWords(values.size, volume), unitWords(values.unit, name)].filter(Boolean).join(" ");
  if (!isLedgerText(product, 200) || product.length > 200) return "The wine’s name is longer than 200 characters or has characters that can’t be saved.";
  const wineColumns = [values.wine, values.description].filter(Boolean).join(" ");
  const named = values.producer === "" || Math.max(values.producer.length, wineColumns.length) > MAX_NAMED_LENGTH ? null : { producer: values.producer, wine: wineColumns };
  return { sourceRow, product, named, sourceRef: values.invoice, planned: values.planned, arrived: values.arrived, accepted: values.accepted,
    excluded: values.excluded, disposition: disposition.data, note: values.note };
}

const refused = (refusal: string): DeliveryList => ({ rows: [], problems: [], unread: [], refusal });

/** `sourceRow` counts the rows that hold text: the column names are row 1. */
export function readDeliveryList(input: string): DeliveryList {
  if (new TextEncoder().encode(input).length > MAX_RECEIVING_CSV_BYTES) return refused("This list is larger than 64 KB. Split it and load one part at a time.");
  const text = input.replace(/^\uFEFF/, "");
  const first = readRecords(text, ",").find((record) => record.raw.trim() !== "");
  if (!first) return refused("There is nothing to load yet. Paste the list first.");
  const delimiter = first.others ? "\t" as const : "," as const;
  const [header, ...body] = readRecords(text, delimiter).filter((record) => record.cells.some((cell) => cell !== "") || record.trouble !== null);
  if (!header) return refused("There is nothing to load yet. Paste the list first.");
  if (header.trouble) return refused("The row that names the columns has a quote mark that is not closed. Fix it, then load the list again.");
  const columns = readColumns(header.cells);
  if (typeof columns === "string") return refused(columns);
  if (body.length === 0) return refused("The list has column names but no wines under them.");
  if (body.length > MAX_DELIVERY_ROWS) {
    return refused(`This list has ${body.length} rows. Load up to ${MAX_DELIVERY_ROWS} at a time: split it, keep the column names at the top of each part, and save one part before loading the next.`);
  }
  const rows: DeliveryListRow[] = [];
  const problems: DeliveryListProblem[] = [];
  body.forEach((record, index) => {
    const sourceRow = index + 2;
    const values = Object.fromEntries(Object.keys(HEADERS).map((field) => [field, ""])) as Fields;
    columns.fields.forEach((field, column) => { if (field) values[field] = record.cells[column] ?? ""; });
    const counted = COUNTS.some(([field]) => values[field] !== "");
    const row = rowTrouble(record, delimiter, header.cells.length) ?? (counted ? unreadUnit(columns, header.cells, record.cells) : null) ?? readRow(values, sourceRow);
    if (typeof row === "string") problems.push({ sourceRow, text: record.raw.trim(), reason: row });
    else rows.push(row);
  });
  return { rows, problems, unread: columns.unread, refusal: rows.length === 0 ? "No row of this list could be read. Fix the rows below, then load it again." : null };
}

/**
 * Why a row that is already loaded may hold the wrong number, by its source row: a list loaded before its units were read this
 * closely keeps its rows. The two original formats have no column that says what is counted, so nothing in them is in doubt.
 */
export function doubtfulRows(draft: Pick<DeliveryDraft, "kind" | "sourceText" | "rows">): ReadonlyMap<number, string> {
  if (draft.kind !== "csv" || isOriginalFormat(draft.sourceText)) return new Map();
  const { rows, problems, refusal } = readDeliveryList(draft.sourceText);
  if (refusal !== null && !rows.length && !problems.length) return new Map(draft.rows.map((row) => [row.sourceRow, refusal]));
  return new Map(problems.map((problem) => [problem.sourceRow, problem.reason]));
}

/**
 * The delivery to review. A list in one of the two original formats loads exactly as before; any other list, and an
 * original-format list with a row that can't be read, loads its readable rows. `readDeliveryList` names the rest.
 */
export function importDeliveryList(scope: ReceivingScope, text: string, uuid: () => string): DeliveryDraft {
  try { return importDeliveryCsv(scope, text, uuid); } catch { /* Read it by its column names instead. */ }
  const list = readDeliveryList(text);
  if (list.refusal !== null) throw new Error(list.refusal);
  return deliveryDraftSchema.parse({ version: 2, scope, kind: "csv", sourceText: text, activeRowId: null,
    rows: list.rows.map(({ sourceRow, product, sourceRef, named: _named, ...counts }) => deliveryRowSchema.parse({ ...newDeliveryRow(uuid(), sourceRow, product, sourceRef), ...counts })) });
}
