import { winesQuerySchema } from "@/domains/pilot/wines/port";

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
  // The order that a list has anyway. The form shows it as no choice.
  if (asked.order === "best") delete asked.order;
  if (!isAskable(asked)) { delete asked.fromYear; delete asked.toYear; }
  return asked;
}

export function findAddress(asked: Asked): string {
  const query = new URLSearchParams(ASKED_KEYS.flatMap((key) => asked[key] ? [[key, asked[key]]] : []));
  return query.size === 0 ? "/pilot/wines" : `/pilot/wines?${query}`;
}

/** The form that adds a wine. What somebody read off a label never goes along: an address stays in the browser's history. */
export const ADD_ADDRESS = "/pilot/wines?add=yes";
/** Where moderators say whether two pages are one wine. */
export const REVIEW_MERGES = "/pilot/wines?review=merges";
/** Where moderators find a page to check, and the page with what they check. `isMerged`: they came to check another page, which is part of this one now. */
export const REVIEW_PAGES = "/pilot/wines?review=pages";
export const checkAddress = (wineId: string, isMerged = false) => `/pilot/wines?${new URLSearchParams({ id: wineId, check: isMerged ? "merged" : "yes" })}`;
