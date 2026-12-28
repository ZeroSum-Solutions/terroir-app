import { FIND_TEXT_MAX, findTextSchema, winesQuerySchema } from "@/domains/pilot/wines/port";

/** What `/pilot/wines` can be asked for without an id. It stands in the address, so a search can be shared and Back undoes it. */
export const ASKED_KEYS = ["text", "style", "country", "region", "grape", "fromYear", "toYear", "order"] as const;
export type AskedKey = (typeof ASKED_KEYS)[number];
export type Asked = Partial<Record<AskedKey, string>>;
type Params = Record<string, string | string[] | undefined>;

/** Whether the server would take this. */
export const isAskable = (asked: Asked): boolean => winesQuerySchema.safeParse({ view: "find", ...asked }).success;

/** An address can hold anything. What the server would refuse is left out, so an odd link still opens the list. */
export function askedOf(params: Params): Asked {
  const asked: Asked = {};
  for (const key of ASKED_KEYS) {
    const value = params[key];
    if (typeof value === "string" && value.trim() !== "" && isAskable({ [key]: value.trim() })) asked[key] = value.trim();
  }
  if (!isAskable(asked)) { delete asked.fromYear; delete asked.toYear; }
  return asked;
}

export function findAddress(asked: Asked): string {
  const query = new URLSearchParams(ASKED_KEYS.flatMap((key) => asked[key] ? [[key, asked[key]]] : []));
  return query.size === 0 ? "/pilot/wines" : `/pilot/wines?${query}`;
}

/** The form that adds a wine. `words` is what somebody looked for, so that they can read it there again. */
export function addAddress(words?: string): string {
  const known = findTextSchema.safeParse(words).data;
  return `/pilot/wines?${new URLSearchParams({ add: "yes", ...(known ? { words: known.slice(0, FIND_TEXT_MAX) } : {}) })}`;
}
