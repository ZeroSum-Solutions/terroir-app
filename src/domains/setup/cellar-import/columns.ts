import { currencyMarks } from "./amounts";
import type { SheetRow } from "./xlsx";

/** The columns a cellar sheet may have. Only the wine's name has to be there. */
export type Field = "producer" | "wine" | "vintage" | "volume" | "bottles" | "cost" | "total";
/** `marks`: the currency the headings of the costs name, as in "Cost (€)". */
export type Columns = { header: number; at: Partial<Record<Field, number>>; unread: string[]; marks: string[] };

const HEADINGS: Record<Field, string[]> = {
  producer: ["producer", "producer name", "maker", "winery", "domaine", "estate", "grower"],
  wine: ["wine name", "wine", "name", "wine description", "description", "item", "item name", "cuvee", "label", "product", "product name"],
  vintage: ["vintage", "year", "vint", "vtg"],
  volume: ["volume", "size", "bottle size", "format", "bottle format", "bottle volume", "size ml", "volume ml"],
  bottles: ["quantity", "qty", "bottles", "bottle count", "count", "on hand", "qty on hand", "quantity on hand", "in stock", "stock", "number of bottles"],
  cost: ["cost price", "unit cost", "cost", "cost per bottle", "bottle cost", "cost bottle", "purchase price", "unit cost price"],
  total: ["total cost price", "total cost", "total", "total value", "extended cost", "cost value", "inventory value"],
};
/** "Cost EUR" is a cost: the currency beside it is not part of the name. */
const CURRENCY = /(?:\b[A-Za-z]{1,2})?\$|[€£¥]|\b[A-Z]{3}\b/g;
const withoutCurrency = (text: string) => text.replace(CURRENCY, (word) => (currencyMarks(word).length > 0 ? " " : word));
const FIELDS = Object.keys(HEADINGS) as Field[];
const HEADER_SEARCH = 20;

const heading = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The row that names the columns: the first of the top rows with a wine column and at least one more. */
export function findColumns(rows: SheetRow[]): Columns | null {
  for (let index = 0; index < Math.min(rows.length, HEADER_SEARCH); index += 1) {
    const names = rows[index].cells.map((name) => heading(name));
    const costs = rows[index].cells.map((name) => heading(withoutCurrency(name)));
    const at: Columns["at"] = {};
    for (const field of FIELDS) {
      // The likelier heading wins, wherever it stands: "Wine Name" before "Label".
      const column = HEADINGS[field].map((name) => (names.includes(name) || (field !== "cost" && field !== "total") ? names : costs).indexOf(name)).find((position) => position >= 0);
      if (column !== undefined) at[field] = column;
    }
    if (at.wine === undefined || Object.keys(at).length < 2) continue;
    const read = new Set(Object.values(at));
    const marks = [at.cost, at.total].flatMap((column) => (column === undefined ? [] : (rows[index].cells[column].match(CURRENCY) ?? []).flatMap(currencyMarks)));
    return { header: index, at, marks, unread: rows[index].cells.filter((name, column) => name !== "" && !read.has(column)) };
  }
  return null;
}
