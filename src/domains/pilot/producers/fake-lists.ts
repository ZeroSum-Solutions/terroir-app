import { refuse } from "./fake-world";
import { PRODUCER_PAGE_LIMIT, PRODUCER_SORT_CHARS } from "./port";

/** One page of rows at a time, for `fake.ts`. */
type Sorted<T> = { sort: string; mark: string; row: T };
const TIME_MARK = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z [0-9a-f-]{36}$/;
const NAME_MARK = new RegExp(`^[0-9a-f-]{36} .{0,${PRODUCER_SORT_CHARS}}$`, "su");

export const compare = (one: string, other: string) => (one === other ? 0 : one < other ? -1 : 1);

/** One page in the order of `sort`. A row that came or went since the page before moves no other row. */
function listFrom<T>(rows: Sorted<T>[], after: string | undefined, first: "lowest" | "highest") {
  const sign = first === "lowest" ? 1 : -1;
  const rest = rows.filter(({ sort }) => after === undefined || sign * compare(sort, after) > 0).sort((one, other) => sign * compare(one.sort, other.sort));
  return { rows: rest.slice(0, PRODUCER_PAGE_LIMIT).map(({ row }) => row), next: rest.length > PRODUCER_PAGE_LIMIT ? rest[PRODUCER_PAGE_LIMIT - 1].mark : null };
}

export function byTime<T>(rows: { at: string; id: string; row: T }[], after: string | undefined, first: "lowest" | "highest") {
  if (after !== undefined && !TIME_MARK.test(after)) return refuse("PRODUCER_REQUEST_INVALID");
  return listFrom(rows.map(({ at, id, row }) => ({ sort: `${at} ${id}`, mark: `${at} ${id}`, row })), after, first);
}

/** The mark holds the first characters of the name and the id, so the row that it names is never looked up. */
export function byName<T>(rows: { name: string; id: string; row: T }[], after: string | undefined) {
  if (after !== undefined && !NAME_MARK.test(after)) return refuse("PRODUCER_REQUEST_INVALID");
  const sortOf = (mark: string) => `${mark.slice(37)}\u0000${mark.slice(0, 36)}`;
  const marked = rows.map(({ name, id, row }) => ({ mark: `${id} ${[...name].slice(0, PRODUCER_SORT_CHARS).join("")}`, row }));
  return listFrom(marked.map(({ mark, row }) => ({ sort: sortOf(mark), mark, row })), after === undefined ? undefined : sortOf(after), "lowest");
}
