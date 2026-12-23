import type { ReceivingDb } from "./receiving-catalog";

export type Row = Record<string, unknown>;
type Call = [string, ...unknown[]];
/** A table named in `failing` answers with an error, one in `silent` never answers, and `pageLimit` caps every page. */
type Options = { failing?: string[]; silent?: string[]; pageLimit?: number };
const PAIR = /^lot_id\.gt\.([^,]+),and\(lot_id\.eq\.([^,]+),account_id\.gt\.([^)]+)\)$/;
const at = (row: Row, column: unknown) => String(column).split(".").reduce<unknown>((value, key) => (value as Row)?.[key], row) as string;
function matches(row: Row, [method, column, value, list]: Call): boolean {
  if (method === "or") {
    const cursor = PAIR.exec(String(column)); if (!cursor) throw new Error(`Unknown filter ${String(column)}`);
    return at(row, "lot_id") > cursor[1] || (at(row, "lot_id") === cursor[2] && at(row, "account_id") > cursor[3]);
  }
  if (method === "is" || method === "eq") return at(row, column) === value;
  if (method === "in") return (value as unknown[]).includes(at(row, column));
  if (method === "gt") return at(row, column) > (value as string);
  if (method === "lt") return at(row, column) < (value as string);
  return method !== "not" || !String(list).slice(1, -1).split(",").includes(at(row, column));
}
/** Answers the filters the evidence readers send, over plain rows that are listed in the order the reader asks for. */
export function fakeEvidenceDb(tables: Record<string, Row[]>, { failing = [], silent = [], pageLimit = Infinity }: Options = {}) {
  const asked: { table: string; calls: Call[] }[] = [];
  const client = { from(table: string) {
    const calls: Call[] = []; asked.push({ table, calls });
    const query: Row = {};
    for (const method of ["select", "eq", "in", "is", "or", "not", "gt", "lt", "order", "range"]) query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query; };
    query.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
      if (silent.includes(table)) return new Promise(() => {});
      if (failing.includes(table)) return Promise.resolve({ data: null, count: null, error: { message: "refused" } }).then(resolve, reject);
      const rows = (tables[table] ?? []).filter(row => calls.every(call => matches(row, call)));
      const head = (calls.find(call => call[0] === "select")?.[2] as { head?: boolean } | undefined)?.head;
      return Promise.resolve(head ? { data: null, count: rows.length, error: null } : { data: rows.slice(0, pageLimit), error: null }).then(resolve, reject);
    };
    return query;
  } } as unknown as ReceivingDb;
  return { client, asked };
}
