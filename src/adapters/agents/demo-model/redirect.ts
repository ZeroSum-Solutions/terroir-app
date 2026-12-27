/**
 * Jobs that live only on a screen. Ask says so, names the screen and changes nothing,
 * instead of answering with a menu of unrelated questions.
 */
import { isOpenOrder } from "./parse-intent";

export type RedirectJob = "service" | "order" | "team" | "venue" | "account" | "setup" | "move";
export type RedirectRequest = { kind: "redirect"; job: RedirectJob };

const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually|no|sorry)[\\s,]+)*(?:(?:can|could|would|will)\\s+you\\s+|(?:i|we)(?:['’]d|\\s+would)?\\s+(?:want|like|need)\\s+(?:you\\s+)?to\\s+|let(?:['’]s|\\s+us)\\s+|please\\s+)*";
/** "Open Road" is a name. "Open a bottle", "open the Barolo" and "open 2 bottles" are jobs. */
const DETERMINED = "(?:a|an|the|this|that|another|one|some|my|our|up|\\d+|bottle)\\b";
const STATE_WORDS = new Set(["bottle", "bottles", "wine", "wines", "one", "ones", "stock", "package", "packages", "lot", "lots"]);
const OPEN_NAMED = new RegExp(`${LEAD}open\\s+(\\S+)`, "i");
const re = (body: string) => new RegExp(`${LEAD}(?:${body})`, "i");

/** What may stand between the verb and the place: "the", "a new". Anything else is a name or a bottle. */
const PLACE_GAP = "(?:(?:a|an|the|new|my|our|this|that|old|another|existing)\\s+)*";

const RULES: readonly (readonly [RedirectJob, RegExp])[] = [
  ["service", re(`(?:open|close|uncork|finish)\\s+${DETERMINED}|(?:pour|undo|write[\\s-]*off|waste|dump|comp|log\\s+a\\s+pour)\\b|take\\s+(?:a\\s+)?(?:pour|glass)\\b`)],
  ["order", re("(?:re-?order|order(?!\\s+of\\b)|buy|purchase)\\b|place\\s+an?\\s+order\\b")],
  ["move", re("(?:transfer|move|relocate|shift)\\b")],
  ["team", re("(?:invite|add|remove|give|revoke|change)\\b.*\\b(?:team|staff|member|user|access|permissions?|role)\\b|who\\s+(?:has|can)\\s+access\\b")],
  ["venue", re(`(?:rename|add|create|change|edit|delete|remove)\\s+${PLACE_GAP}(?:room|rack|cellar|bar|bin|place|venue|location)s?\\b(?!.*\\b(?:bottles?|wines?|to\\s+\\d+\\s*$))`)],
  ["account", re("(?:reset|change|update|forgot)\\b.*\\bpassword\\b|(?:sign|log)\\s*(?:out|off)\\b")],
  ["setup", re(`(?:set\\s*up|create|add)\\s+${PLACE_GAP}(?:restaurant|business|venue|wine\\s+list)\\b`)],
];

export function parseRedirect(text: string): RedirectRequest | null {
  if (/\bcount(?:s|ed|ing)?\b/i.test(text)) return null;
  // "Open Nebbiolo" is a job; "Is Open Road in stock?" is a wine.
  const named = OPEN_NAMED.exec(text)?.[1];
  if (named && named[0] !== named[0].toLowerCase() && !STATE_WORDS.has(named.toLowerCase()) && isOpenOrder(text)) return { kind: "redirect", job: "service" };
  for (const [job, pattern] of RULES) if (pattern.test(text)) return { kind: "redirect", job };
  return null;
}

const NOT_DONE = "Nothing was changed.";
const ACCESS = "If it isn’t in your menu, ask the restaurant’s owner.";

const SAY: Readonly<Record<RedirectJob, string>> = {
  service: `Opening, pouring, closing and writing off a bottle are done on the Service screen, not here. Open Service, pick the bottle and use its buttons. ${ACCESS} ${NOT_DONE}`,
  order: `Orders are made on the Purchasing screen, not here. ${NOT_DONE}`,
  move: `Moving a bottle is done on the Service screen, under the restaurant’s places, not here. ${ACCESS} ${NOT_DONE}`,
  team: `Who has access is shown and changed on the Team screen, and only by the restaurant’s owner. ${NOT_DONE}`,
  venue: `Rooms and places are changed under Venue settings, and only by the restaurant’s owner. ${NOT_DONE}`,
  account: `Passwords and signing out are on your account page, not here. ${NOT_DONE}`,
  setup: `Setting up a restaurant is done on the Set up screen, not here. ${NOT_DONE}`,
};

export const redirectText = (job: RedirectJob): string => SAY[job];
