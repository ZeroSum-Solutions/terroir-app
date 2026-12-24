import type { ReceivingDb } from "./receiving-catalog";

type Row = Record<string, unknown>;
type Test = (row: Row) => boolean;
/** `answer: "nothing"` is a gateway that answers with no body: no rows and no error. "hidden" is row security: an empty list. */
type Failure = { table: string; call: number; answer?: "error" | "nothing" | "hidden" };

const text = (value: unknown) => value === null || value === undefined ? null : String(value);

function valueOf(row: Row, column: string): unknown {
  const [name, key] = column.split("->>");
  return key ? (row[name] as Row | null)?.[key] : row[name];
}

const moments = new Map<string, number | null>();
/** Microseconds since 1970 for a timestamp, as the database keeps them, or null for other text. */
function momentOf(value: string): number | null {
  if (!moments.has(value)) moments.set(value, /^\d{4}-\d{2}-\d{2}T/.test(value)
    ? Math.floor(Date.parse(value) / 1000) * 1_000_000 + Number((/\.(\d+)/.exec(value)?.[1] ?? "").padEnd(6, "0")) : null);
  return moments.get(value)!;
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  const left = text(a) ?? "", right = text(b) ?? "", from = momentOf(left), to = momentOf(right);
  if (from !== null && to !== null) return from - to;
  return left < right ? -1 : left > right ? 1 : 0;
}

function operator(column: string, name: string, value: string): Test {
  if (name === "imatch") { const pattern = new RegExp(value, "iu"); return (row) => pattern.test(text(valueOf(row, column)) ?? ""); }
  const holds: Record<string, (order: number) => boolean> = { eq: (o) => o === 0, lt: (o) => o < 0, gt: (o) => o > 0, gte: (o) => o >= 0 };
  if (!holds[name]) throw new Error(`unsupported operator ${name}`);
  return (row) => valueOf(row, column) !== null && valueOf(row, column) !== undefined && holds[name](compare(valueOf(row, column), value));
}

/** Reads PostgREST's own filter grammar: commas and brackets inside double quotes are text. */
function parseConditions(source: string): Test[] {
  const parts: string[] = []; let depth = 0, inQuotes = false, start = 0;
  for (let i = 0; i < source.length; i += 1) {
    const letter = source[i];
    if (inQuotes) { if (letter === "\\") i += 1; else if (letter === '"') inQuotes = false; }
    else if (letter === '"') inQuotes = true;
    else if (letter === "(") depth += 1;
    else if (letter === ")") depth -= 1;
    else if (letter === "," && depth === 0) { parts.push(source.slice(start, i)); start = i + 1; }
  }
  if (inQuotes || depth) throw new Error(`malformed filter ${source}`);
  parts.push(source.slice(start));
  return parts.map((part) => {
    if (part.startsWith("and(")) { const all = parseConditions(part.slice(4, -1)); return (row) => all.every((test) => test(row)); }
    const found = /^([a-z_]+(?:->>[a-z_]+)?)\.([a-z]+)\.([\s\S]*)$/.exec(part);
    if (!found) throw new Error(`malformed condition ${part}`);
    const value = found[3].startsWith('"') ? found[3].slice(1, -1).replace(/\\(.)/g, "$1") : found[3];
    return operator(found[1], found[2], value);
  });
}

/**
 * Tables held in memory behind the query builder the pilot reads use: filters,
 * order, limit and range are applied, not just recorded. `rowCap` is the
 * hosted limit that shortens every answer without saying so.
 */
export function fakePostgrest(tables: Record<string, Row[]>, options: { rowCap?: number; fail?: Failure; rpc?: (name: string, args: Record<string, unknown>) => unknown } = {}) {
  const calls: { table: string; filters: string[]; columns: string }[] = [], rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  // A long table is sorted once per order, and again when a test adds a row.
  const sorted = new Map<string, Row[]>();
  function inOrder(table: string, orders: { column: string; ascending: boolean }[]): Row[] {
    const rows = tables[table] ?? [], key = JSON.stringify([table, rows.length, orders]);
    if (!sorted.has(key)) sorted.set(key, [...rows].sort((a, b) => {
      for (const { column, ascending } of orders) { const order = compare(a[column], b[column]); if (order) return ascending ? order : -order; }
      return 0;
    }));
    return sorted.get(key)!;
  }
  const client = { async rpc(name: string, args: Record<string, unknown>) {
    rpcCalls.push({ name, args });
    const data = options.rpc?.(name, args);
    return data === undefined ? { data: null, error: { code: "PGRST202", message: "no such function" } } : { data, error: null };
  }, from(table: string) {
    const tests: Test[] = [], orders: { column: string; ascending: boolean }[] = [], call = { table, filters: [] as string[], columns: "" };
    let first = 0, count = Infinity;
    const add = (name: string, column: string, value: unknown, test: Test) => { call.filters.push(`${column}.${name}.${String(value)}`); tests.push(test); return query; };
    const query = {
      select(columns: string) { call.columns = columns; return query; },
      eq: (column: string, value: string | boolean) => add("eq", column, value, operator(column, "eq", String(value))),
      is: (column: string, value: null) => add("is", column, value, (row) => (valueOf(row, column) ?? null) === value),
      lt: (column: string, value: string) => add("lt", column, value, operator(column, "lt", value)),
      gte: (column: string, value: string) => add("gte", column, value, operator(column, "gte", value)),
      in: (column: string, values: string[]) => { const set = new Set(values); return add("in", column, values, (row) => set.has(String(valueOf(row, column)))); },
      or(filter: string) { const any = parseConditions(filter); call.filters.push(`or(${filter})`); tests.push((row) => any.some((test) => test(row))); return query; },
      order(column: string, { ascending = true }: { ascending?: boolean } = {}) { orders.push({ column, ascending }); return query; },
      limit(value: number) { count = value; return query; },
      range(from: number, to: number) { first = from; count = to - from + 1; return query; },
      then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) {
        return Promise.resolve().then(() => {
          calls.push(call);
          if (options.fail?.table === table && calls.filter((made) => made.table === table).length === options.fail.call) return options.fail.answer === "hidden" ? { data: [], error: null } : { data: null, error: options.fail.answer === "nothing" ? null : { message: "down" } };
          const rows = inOrder(table, orders).filter((row) => tests.every((test) => test(row)));
          return { data: rows.slice(first, first + Math.min(count, options.rowCap ?? Infinity)), error: null };
        }).then(resolve, reject);
      },
    };
    return query;
  } } as unknown as ReceivingDb;
  return { client, calls, rpcCalls };
}

const pad = (n: number) => String(n).padStart(12, "0");
export const receiptId = (n: number) => `50000000-0000-4000-8000-${pad(n)}`;
export const packageId = (n: number) => `40000000-0000-4000-8000-${pad(n)}`;
export const VENUE = { businessId: "10000000-0000-4000-8000-000000000001", venueId: "20000000-0000-4000-8000-000000000002" };

/** One line of `pilot_receipt_history`, as the view returns it. */
export function historyLine(receipt: number, wine: number, patch: Row = {}): Row {
  return { receipt_id: receiptId(receipt), owner_tenant_id: VENUE.businessId, venue_id: VENUE.venueId, source_ref: `INV-${receipt}`,
    received_at: "2026-10-11T00:00:00+00:00", corrects_receipt_id: null, package_id: packageId(wine), package_count: 6, package_volume_ml: 750,
    identity_snapshot: { producer_name: `Producer ${wine}`, wine_name: `Wine ${wine}`, vintage_kind: "year", vintage_year: 2021 },
    reversed: false, reversed_at: null, correction_event_id: null, ...patch };
}

/** What `pilot_receipt_corrections` answers when it knows these corrections and carried counts: only the ones asked for. */
export const answerCorrections = (corrections: Row[], carried: Row[] = [], patch: Row = {}) => (_name: string, args: Record<string, unknown>) => {
  const asked = new Set(args.p_receipt_ids as string[]), known = (rows: Row[]) => rows.filter((row) => asked.has(String(row.receiptId)));
  return { version: 1, ...VENUE, corrections: known(corrections), carried: known(carried), ...patch };
};
export const correctionNote = (receipt: number, patch: Row = {}): Row => ({ receiptId: receiptId(receipt), correctedAt: "2026-10-12T00:00:00+00:00", reason: "Wrong number typed",
  self: false, role: "receiver", email: null, replacedBy: null, countedPackages: null, countKept: false, ...patch });
/** `historyLine`, taken back. */
export const reversedLine = (receipt: number, wine: number, patch: Row = {}) => historyLine(receipt, wine, { reversed: true, reversed_at: "2026-10-12T00:00:00+00:00", correction_event_id: packageId(9000 + receipt), ...patch });

/** `lines` lines, three to a receipt, five receipts to each moment, a day between moments, newest receipt number last. */
export function longHistory(lines: number, newest = "2026-12-20T09:00:00.123456+00:00"): Row[] {
  const receipts = Math.ceil(lines / 3);
  return Array.from({ length: lines }, (_, index) => {
    const receipt = Math.floor(index / 3) + 1, daysAgo = Math.floor((receipts - receipt) / 5);
    const day = new Date(Date.parse(newest) - daysAgo * 86_400_000).toISOString().slice(0, 10);
    return historyLine(receipt, index % 3 + 1, { received_at: `${day}${newest.slice(10)}` });
  });
}
