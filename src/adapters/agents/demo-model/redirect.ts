/**
 * Jobs that live only on a screen. Ask says so, names the screen and changes nothing,
 * instead of answering with a menu of unrelated questions.
 */
import { isOpenOrder, OPEN_STATE_WORDS } from "./parse-intent";

export type RedirectJob = "service" | "receipt" | "order" | "team" | "place" | "venue" | "account" | "setup" | "move";
export type RedirectRequest = { kind: "redirect"; job: RedirectJob };

const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually|no|sorry)[\\s,]+)*(?:(?:can|could|would|will)\\s+you\\s+|(?:i|we)(?:['’]d|\\s+would)?\\s+(?:want|like|need)\\s+(?:you\\s+)?to\\s+|let(?:['’]s|\\s+us)\\s+|please\\s+)*";
/** "Open Road" is a name. "Open a bottle", "open the Barolo" and "open 2 bottles" are jobs. */
const DETERMINED = "(?:a|an|the|this|that|another|one|some|my|our|up|\\d+|bottle)\\b";
/** What is opened on a page and is no bottle: "open orders", "open the count". */
const NOT_POURED = new Set(["order", "orders", "delivery", "deliveries", "service", "receive", "receiving", "purchasing", "cellar", "today", "team", "settings", "setup", "account", "ask", "menu"]);
const OPEN_NAMED = new RegExp(`${LEAD}open\\s+([\\p{L}\\p{N}]+)`, "iu");
/** "Can you open Barolo?" asks for the job, though it ends like a question. */
const ASKS_ASK = /\b(?:can|could|would|will)\s+you\s+(?:please\s+)?open\b/i;
const re = (body: string) => new RegExp(`${LEAD}(?:${body})`, "i");

/** What may stand between the verb and the place: "the", "a new". Anything else is a name or a bottle. */
const PLACE_GAP = "(?:(?:a|an|the|new|my|our|this|that|old|another|existing)\\s+)*";

const PEOPLE = "(?:team|staff|members?|users?)\\b(?!\\s+(?:dinner|lunch|meal|party|tasting|drinks?)\\b)";
const RIGHTS = "(?:access|permissions?|role)\\b";

const RULES: readonly (readonly [RedirectJob, RegExp])[] = [
  ["receipt", re("undo\\b.*\\b(?:deliver(?:y|ies)|receipts?|receiv\\w*|shipments?)\\b")],
  ["service", re(`(?:open|close|uncork|finish)\\s+${DETERMINED}|(?:pour|undo|write[\\s-]*off|waste|dump|comp|log\\s+a\\s+pour)\\b|take\\s+(?:a\\s+)?(?:pour|glass)\\b`)],
  ["order", re("(?:re-?order|order(?!\\s+of\\b)|buy|purchase)\\b|place\\s+an?\\s+order\\b")],
  ["move", re("(?:transfer|move|relocate|shift)\\b")],
  ["team", re(`(?:invite|add|remove|change)\\b.*\\b(?:${PEOPLE}|${RIGHTS})|(?:give|revoke)\\b.*\\b${RIGHTS}|who\\s+(?:has|can)\\s+access\\b`)],
  ["venue", re("(?:change|set|edit|update)\\b.*\\b(?:time\\s*zone|currency)\\b")],
  ["setup", re(`(?:set\\s*up|create|add|rename|change|edit|delete|remove)\\s+${PLACE_GAP}(?:(?:restaurant|business|venue)s?|wine\\s+list)\\b`)],
  ["place", re(`(?:rename|add|create|change|edit|delete|remove)\\s+${PLACE_GAP}(?:room|rack|cellar|bar|bin|place|location)s?\\b(?!.*\\b(?:bottles?|wines?|to\\s+\\d+\\s*$))`)],
  ["account", re("(?:reset|change|update|forgot)\\b.*\\bpassword\\b|(?:sign|log)\\s*(?:out|off)\\b")],
];

export function parseRedirect(text: string): RedirectRequest | null {
  if (/\bcount(?:s|ed|ing)?\b/i.test(text)) return null;
  // "Open Nebbiolo" is a job; "Is Open Road in stock?" is a wine.
  const named = OPEN_NAMED.exec(text)?.[1].toLowerCase();
  if (named && !OPEN_STATE_WORDS.has(named) && !NOT_POURED.has(named) && (isOpenOrder(text) || ASKS_ASK.test(text))) return { kind: "redirect", job: "service" };
  for (const [job, pattern] of RULES) if (pattern.test(text)) return { kind: "redirect", job };
  return null;
}

const NOT_DONE = "Nothing was changed.";
const ACCESS = "If it isn’t in your menu, ask the restaurant’s owner.";

const SAY: Readonly<Record<RedirectJob, string>> = {
  service: `Opening, pouring, closing and writing off a bottle are done on the Service screen, not here. Open Service, pick the bottle and use its buttons. ${ACCESS} ${NOT_DONE}`,
  receipt: `A delivery is undone or corrected on its own screen, not here. A receipt that can still be undone has a button for it on the Today screen. Any other is corrected on the Receive screen, under Past receipts. ${ACCESS} ${NOT_DONE}`,
  order: `Terroir doesn’t place orders, here or on any screen. The Purchasing screen shows what you have and how long it will last, to order from. ${NOT_DONE}`,
  move: `Moving a sealed bottle is done on the Service screen, under “Places and moving bottles”, not here. ${ACCESS} ${NOT_DONE}`,
  team: `Who has access is shown and changed on the Team screen, and only by the restaurant’s owner. ${NOT_DONE}`,
  place: `Rooms and bins are added on the Service screen, under “Places and moving bottles”, not here. One that is already there can’t be renamed or deleted yet. ${ACCESS} ${NOT_DONE}`,
  venue: `The time zone and currency are changed under Venue settings, and only by the restaurant’s owner. ${NOT_DONE}`,
  account: `Passwords and signing out are on your account page, not here. ${NOT_DONE}`,
  setup: `Restaurants, venues and the wine list are set up on the Set up screen, not here. ${ACCESS} ${NOT_DONE}`,
};

export const redirectText = (job: RedirectJob): string => SAY[job];
