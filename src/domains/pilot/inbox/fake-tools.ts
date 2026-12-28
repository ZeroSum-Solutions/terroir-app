import { INBOX_PAGE, type InboxAnswer, type InboxRefusalCode } from "./port";

/** The parts of `./fake` that know nothing of chats: refusals, times and pages. */

class Refused extends Error {
  constructor(readonly code: InboxRefusalCode) { super(code); }
}
export function refuse(code: InboxRefusalCode): never { throw new Refused(code); }
/** Runs without a pause, so two calls never mix. The copy keeps a caller from changing what is stored. */
export async function settle<T>(work: () => T): Promise<InboxAnswer<T>> {
  try {
    return { ok: true, value: structuredClone(work()) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.code };
    throw error;
  }
}

export const HOUR = 3_600_000_000;
/** The time and the id of a row. Both have one length, so they sort as text. */
const CURSOR = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z [0-9a-f-]{36}$/;
export const pair = (from: string, to: string) => `${from} ${to}`;
export const put = (set: Set<string>, key: string, yes: boolean) => { if (yes) set.add(key); else set.delete(key); };

export type Keyed<T> = { key: string; row: T };
/** One page. `after` is the last row of the page before. */
export function pageOf<T>(rows: Keyed<T>[], after: string | undefined, order: "newest" | "oldest"): { rows: T[]; next: string | null } {
  if (after !== undefined && !CURSOR.test(after)) refuse("INBOX_REQUEST_INVALID");
  const comes = (one: string, other: string) => (order === "oldest" ? one < other : one > other);
  const rest = rows.filter(({ key }) => after === undefined || comes(after, key)).sort((one, other) => (comes(one.key, other.key) ? -1 : 1));
  return { rows: rest.slice(0, INBOX_PAGE).map(({ row }) => row), next: rest.length > INBOX_PAGE ? rest[INBOX_PAGE - 1].key : null };
}
