import type { ReceivingDb } from "../receiving-catalog";

export const PAGE_SIZE = 1000;
/** Rows can arrive while they are read. This many tries to see a set that stood still. */
const READ_TRIES = 3;
const PARALLEL = 6;

export type ReadQuery = ReturnType<ReturnType<ReceivingDb["from"]>["select"]>;
export type ReadRefusal = "unavailable" | "too_many" | "cursor" | "changed";

export type CompleteRead<T> = {
  client: ReceivingDb;
  table: string;
  columns: string;
  /** The filters that say which rows are wanted. Pages and the count both use them. */
  narrow: (query: ReadQuery) => ReadQuery;
  /** Checks one row. It throws for a row that should not be here. */
  parse: (raw: unknown) => T;
  /** The unique column to page by, and its value in a checked row. */
  key: string;
  keyOf: (row: T) => string;
  maxRows: number;
  refuse: (reason: ReadRefusal) => Error;
  /**
   * False for rows that `readsStoodStill` must not count again: those that service changes all the
   * time and that have a check of their own, and lookups by id, whose answer can never change.
   */
  recount?: false;
};

export type CountedRead = Pick<CompleteRead<unknown>, "client" | "table" | "columns" | "narrow" | "refuse">;

export async function inTurns<T>(jobs: readonly (() => Promise<T[]>)[]): Promise<T[]> {
  const results: T[] = [];
  for (let n = 0; n < jobs.length; n += PARALLEL) for (const rows of await Promise.all(jobs.slice(n, n + PARALLEL).map((job) => job()))) results.push(...rows);
  return results;
}

const logs = new WeakMap<ReceivingDb, { read: CountedRead; rows: number }[]>();

/** The same client for one report. Every read made with it is remembered, for `readsStoodStill`. */
export function withReadLog(client: ReceivingDb): ReceivingDb {
  const logged = Object.create(client) as ReceivingDb;
  logs.set(logged, []);
  return logged;
}

/**
 * Whether every read remembered for this client would find the same rows now. Ask it last. One
 * report takes many questions, and an import, an undo or a delivery saved between two of them is
 * seen by one and missed by the other. These tables only gain rows, so equal counts after the
 * last read prove that all of them show one moment.
 */
export async function readsStoodStill(client: ReceivingDb): Promise<boolean> {
  const log = logs.get(client);
  if (!log) throw new Error("read_log_missing");
  return (await inTurns(log.map(({ read, rows }) => async () => [await countRows(read) === rows]))).every(Boolean);
}

/** How many rows match now. An answer without a number is refused: it proves nothing. */
export async function countRows({ client, table, columns, narrow, refuse }: CountedRead): Promise<number> {
  const { count, error } = await narrow(client.from(table).select(columns, { count: "exact", head: true }));
  if (error || typeof count !== "number") throw refuse("unavailable");
  return count;
}

/**
 * Every row that matches, or an error: never a part of them. A server may cap a page below
 * what was asked for, so a short page is not the end. Paging by id also passes over a row
 * added behind the cursor, so the rows are counted once more when the last page is read.
 * An equal count proves none was missed in a table that only gains rows, and almost all of them
 * do. The one list that also loses rows, the open bottles, is read between two equal reads of the
 * stock events that change it.
 */
export async function readComplete<T>(read: CompleteRead<T>): Promise<T[]> {
  const rows = await readAll(read);
  if (read.recount !== false) logs.get(read.client)?.push({ read, rows: rows.length });
  return rows;
}

async function readAll<T>(read: CompleteRead<T>): Promise<T[]> {
  const { client, table, columns, narrow, parse, key, keyOf, maxRows, refuse } = read;
  const totalOf = (count: number | null | undefined) => {
    if (typeof count !== "number") throw refuse("unavailable");
    if (count > maxRows) throw refuse("too_many");
    return count;
  };
  for (let tries = 0; tries < READ_TRIES; tries += 1) {
    const rows: T[] = [];
    let cursor: string | undefined;
    let complete = false;
    for (;;) {
      let query = narrow(client.from(table).select(columns, cursor === undefined ? { count: "exact" } : undefined));
      if (cursor !== undefined) query = query.gt(key, cursor);
      const { data, error, count } = await query.order(key).range(0, PAGE_SIZE - 1);
      if (error || !Array.isArray(data)) throw refuse("unavailable");
      // One answer that holds as many rows as it counted needs no second look.
      if (cursor === undefined) complete = totalOf(count) === data.length;
      for (const item of data as unknown[]) {
        const row = parse(item);
        const next = keyOf(row);
        if (cursor !== undefined && next <= cursor) throw refuse("cursor");
        cursor = next;
        rows.push(row);
      }
      if (rows.length > maxRows) throw refuse("too_many");
      if (complete) return rows;
      if (data.length === 0) break;
    }
    if (await countRows(read) === rows.length) return rows;
  }
  throw refuse("changed");
}
