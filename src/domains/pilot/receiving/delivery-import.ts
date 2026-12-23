import { describeVolume, parseVintage, parseVolume, readRecords, type PastedRecord } from "@/domains/setup/wine-csv";
import { deliveryDraftSchema, deliveryRowSchema, dispositionSchema, importDeliveryCsv, newDeliveryRow, wholeCount, type DeliveryDraft, type DeliveryRow } from "./delivery-review";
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

type Field = "producer" | "wine" | "description" | "vintage" | "size" | "planned" | "arrived" | "accepted" | "excluded" | "disposition" | "note" | "invoice";
type Fields = Record<Field, string>;
export type DeliveryListRow = { sourceRow: number; product: string; sourceRef: string } & Pick<DeliveryRow, "planned" | "arrived" | "accepted" | "excluded" | "disposition" | "note">;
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
};
const FIELD_OF = new Map(Object.entries(HEADERS).flatMap(([field, names]) => names.map((name) => [name, field as Field] as const)));
const COUNTS = [["planned", "quantity"], ["arrived", "arrived number"], ["accepted", "accepted number"], ["excluded", "turned-away number"]] as const;
const TOTALS = new Set(["total", "totals", "subtotal", "sub total", "grand total"]);
/** "12x750", "6 x 75cl", "750ml x 12": how a supplier says bottles per case. It is not a number of bottles that came. */
const PACK_BEFORE = /(?<![\d.,])\d{1,2}\s*[x×]\s*(?=\d)/i;
const PACK_AFTER = /\s*[x×]\s*\d{1,2}(?![\d.,])/i;

/** The pack notation in a supplier's words, such as "12x750", or null. */
export function packNotation(text: string): string | null {
  return /(?<![\d.,])\d{1,2}\s*[x×]\s*\d+(?:[.,]\d+)?(?:\s*(?:ml|cl|l)\b)?|\d+(?:[.,]\d+)?\s*(?:ml|cl|l)\s*[x×]\s*\d{1,2}(?!\d)/i.exec(text)?.[0].trim() ?? null;
}
export function withoutPack(text: string): string {
  return PACK_BEFORE.test(text) ? text.replace(PACK_BEFORE, "") : packNotation(text) ? text.replace(PACK_AFTER, "") : text;
}

function headerName(cell: string): string {
  return cell.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/#/g, " number ").replace(/[^a-z0-9]+/g, " ").trim();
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

function rowTrouble(record: PastedRecord, delimiter: "," | "\t", width: number): string | null {
  if (record.trouble) return record.trouble;
  if (record.cells.some((cell) => /[\r\n]/.test(cell))) return "A value runs over more than one line. Put it on one line.";
  if (delimiter === "," && record.others) return "This row has a tab between values, but the list is separated by commas. Use one or the other.";
  if (record.cells.slice(width).some((cell) => cell !== "")) return "This row has more values than there are columns. If a name has a comma in it, put the name in double quotes.";
  if (record.cells.length < width) return "This row has fewer values than there are columns, so they can’t be told apart. Leave a blank value for anything missing.";
  return null;
}

/** Joins the parts a supplier splits over columns, leaving out a part another one already says. */
function productText(parts: string[]): string {
  const kept: string[] = [];
  const words = (text: string) => normalizeIdentityText(text).split(" ").filter(Boolean);
  parts.forEach((part, index) => {
    const own = words(part);
    const others = [...kept, ...parts.slice(index + 1)];
    if (own.length > 0 && !others.some((other) => own.every((word) => words(other).includes(word)))) kept.push(part);
    else if (own.length === 0 && part !== "") kept.push(part);
  });
  return kept.join(" ");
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
  const disposition = dispositionSchema.safeParse(values.disposition === "" ? "none" : values.disposition);
  if (!disposition.success) return `"${values.disposition}" is not a disposition. Use none, delivery_difference, excluded, damage or substitution.`;
  if (values.invoice !== "" && !isLedgerText(values.invoice, 400)) return "The invoice number is too long or has characters that can’t be saved.";
  if (values.note.length > 400) return "The note is longer than 400 characters.";
  const vintageText = vintage.vintageKind === "year" ? String(vintage.vintageYear) : vintage.vintageKind === "non_vintage" ? "NV" : "";
  const sizeText = volume === null ? "" : /[a-z]/i.test(values.size) ? values.size : describeVolume(volume);
  const product = productText([values.producer, values.wine, values.description, vintageText, sizeText]);
  if (!isLedgerText(product, 200) || product.length > 200) return "The wine’s name is longer than 200 characters or has characters that can’t be saved.";
  return { sourceRow, product, sourceRef: values.invoice, planned: values.planned, arrived: values.arrived, accepted: values.accepted,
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
    const row = rowTrouble(record, delimiter, header.cells.length) ?? readRow(values, sourceRow);
    if (typeof row === "string") problems.push({ sourceRow, text: record.raw.trim(), reason: row });
    else rows.push(row);
  });
  return { rows, problems, unread: columns.unread, refusal: rows.length === 0 ? "No row of this list could be read. Fix the rows below, then load it again." : null };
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
    rows: list.rows.map(({ sourceRow, product, sourceRef, ...counts }) => deliveryRowSchema.parse({ ...newDeliveryRow(uuid(), sourceRow, product, sourceRef), ...counts })) });
}
