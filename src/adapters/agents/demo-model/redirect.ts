/**
 * Jobs that Ask can't do and a screen can. In place of the help menu, the reply names the screen and says that nothing
 * was changed. Only plain wordings are read: anything less clear keeps the help menu, and a request that Ask can answer
 * never gets here.
 */
export type RedirectJob = "open_or_pour" | "close_bottle" | "write_off" | "undo_pour" | "undo_delivery" | "order" | "team" | "venue" | "venue_settings" | "password" | "sign_out";
export type RedirectRequest = { kind: "redirect"; job: RedirectJob };

/** "Please", "can you", "how do I": what may stand before the job. */
const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually|sorry)[\\s,]+)*"
  + "(?:(?:(?:can|could|would|will)\\s+(?:you|i|we)|(?:how|where)\\s+(?:do|can)\\s+(?:i|we)|(?:i|we)\\s+(?:want|need)\\s+(?:you\\s+)?to|(?:i|we)(?:['’]d|\\s+would)\\s+like\\s+(?:you\\s+)?to|let(?:['’]s|\\s+us))\\s+)?(?:please\\s+)?";
const END = "(?:[\\s,]+(?:please|now|today|thanks))*\\s*[.!?]*\\s*$";
const re = (body: string) => new RegExp(`${LEAD}(?:${body})`, "iu");
const whole = (body: string) => new RegExp(`${LEAD}(?:${body})${END}`, "iu");

const LAST = "(?:(?:the|my|our|that|this|last|latest)\\s+)*";
const SOMEONE = "(?!(?:guests?|friends?|customers?|people|everyone|them)\\b)[\\p{L}'’-]+(?:\\s+(?!to\\b)[\\p{L}'’-]+)?";
const TEAM = "(?:(?:the|our|my)\\s+)?(?:team|staff|restaurant|terroir)";

const RULES: readonly (readonly [RedirectJob, RegExp])[] = [
  ["open_or_pour", re("open\\s+(?:up\\s+)?(?:a|an|another|one|the|this|that|\\d+)\\s+(?:(?:new|sealed)\\s+)?bottles?\\b|pour\\s+(?:me\\s+|us\\s+)?(?:a|another|one|two|\\d+)\\s*(?:ml|glass(?:es)?|pours?)\\b")],
  ["close_bottle", re("close\\s+(?:a|the|this|that)\\s+(?:(?:open|empty)\\s+)?bottle\\b")],
  ["write_off", re("write\\s+off\\s+(?:a|an|one|the|this|that|\\d+)\\b")],
  ["undo_pour", whole(`undo\\s+${LAST}(?:pour|glass|waste)`)],
  ["undo_delivery", whole(`undo\\s+${LAST}(?:delivery|receipt|shipment)`)],
  ["order", re("order\\s+(?:me\\s+|us\\s+)?(?:more|another|some|\\d+)\\b|place\\s+an\\s+order\\b")],
  ["team", whole(`invite\\s+${SOMEONE}(?:\\s+to\\s+${TEAM})?|give\\s+${SOMEONE}\\s+access(?:\\s+to\\s+${TEAM})?|(?:add|remove)\\s+(?:a\\s+)?${SOMEONE}\\s+(?:to|from)\\s+${TEAM}`)],
  ["venue_settings", whole("(?:change|set|edit|update)\\s+(?:(?:the|our|my)\\s+)?(?:venue(?:['’]s)?\\s+)?(?:time\\s*zone|currency)")],
  ["venue", whole("(?:add|create|set\\s+up)\\s+(?:a|another)\\s+(?:new\\s+)?venue")],
  ["password", whole("(?:reset|change|update)\\s+(?:my|the)\\s+password|i\\s+forgot\\s+my\\s+password|forgot\\s+my\\s+password")],
  ["sign_out", whole("(?:sign|log)\\s+(?:me\\s+)?out")],
];

export function parseRedirect(text: string): RedirectRequest | null {
  const job = RULES.find(([, pattern]) => pattern.test(text))?.[0];
  return job ? { kind: "redirect", job } : null;
}

const MENU = "If Service isn’t in your menu, ask the restaurant’s owner.";
const SAY: Readonly<Record<RedirectJob, string>> = {
  open_or_pour: `Opening and pouring are recorded on the Service screen, not here. ${MENU}`,
  close_bottle: `An empty bottle is closed on the Service screen, not here. ${MENU}`,
  write_off: `Write-offs are recorded on the Service screen, not here. ${MENU}`,
  undo_pour: `A pour or waste is undone on the Service screen, not here. The bottle’s history shows whether it still can be. ${MENU}`,
  undo_delivery: "A delivery is corrected on the Receive screen, under “Past receipts and corrections”, not here. That stops once any of it is opened, used or moved. If Receive isn’t in your menu, ask the restaurant’s owner.",
  order: "Terroir doesn’t place orders. The Purchasing screen can help you decide what to order.",
  team: "Only the restaurant’s owner can change who has access, on the Team screen.",
  venue: "Only the restaurant’s owner can add a venue, on the Set up screen.",
  venue_settings: "Only the restaurant’s owner can change the time zone and currency, under Venue settings.",
  password: "You change your password on your account page, with your current one. If you forgot it, start from the sign-in page.",
  sign_out: "You sign out on your account page.",
};

export const redirectText = (job: RedirectJob): string => `${SAY[job]} Nothing was changed.`;
