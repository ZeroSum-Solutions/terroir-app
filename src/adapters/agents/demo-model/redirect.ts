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
const END = "(?:[\\s,]+(?:please|now|today|thanks))*[\\s.!?]*$";
/** Each pattern is the whole message, so words that change its meaning keep the help menu: "Open the bottle list". */
const whole = (body: string) => new RegExp(`${LEAD}(?:${body})${END}`, "iu");

const OF = "(?:\\s+of\\s+(?!(?:water|beer|juice|milk|coffee|tea|soda)\\b)[\\p{L}\\p{N}'’ -]{1,80})?";
const BOTTLES = "(?:(?:new|sealed|open|opened|empty|broken|corked)\\s+)?bottles?";
const LAST = "(?:(?:the|my|our|that|this|last|latest)\\s+)*";
const NAME = "(?!(?:a|an|the|some|any|all|my|our|your|me|myself|us|you|them|him|her|it|guests?|friends?|family|customers?|people|everyone|everybody|wines?|bottles?|cases?|venues?|rooms?|places?)\\b)[\\p{L}'’-]+";
const TEAM = "(?:(?:the|our|my)\\s+)?(?:team|staff)";

const RULES: readonly (readonly [RedirectJob, RegExp])[] = [
  ["open_or_pour", whole(`open\\s+(?:up\\s+)?(?:a|another|one|the|this|that|\\d+)\\s+${BOTTLES}${OF}|pour\\s+(?:me\\s+|us\\s+)?(?:a|another|one|two|\\d+)\\s*(?:ml|glass(?:es)?|pours?)${OF}`)],
  ["close_bottle", whole(`close\\s+(?:a|an|the|this|that)\\s+${BOTTLES}${OF}`)],
  // Said with "bottle", it is read as a question about stock. Bills are written off too, and not here.
  ["write_off", whole("write\\s+off\\s+(?:the|this|that)\\s+(?!.*\\b(?:bills?|invoices?|receipts?|tabs?|checks?|debts?|costs?|loss(?:es)?|expenses?|tax(?:es)?|orders?|glass(?:es)?|stock)\\b)[\\p{L}\\p{N}'’ -]{1,80}")],
  ["undo_pour", whole(`undo\\s+${LAST}(?:pour|glass|waste)`)],
  ["undo_delivery", whole(`undo\\s+${LAST}(?:delivery|receipt|shipment)`)],
  ["order", whole(`order\\s+(?:me\\s+|us\\s+)?(?:(?:(?:more|another|some|\\d+)\\s+)+(?:bottles?|cases?)${OF}|(?:some\\s+)?(?:more\\s+)?wine)|place\\s+an\\s+order`)],
  ["team", whole(`invite\\s+${NAME}|give\\s+${NAME}\\s+access|(?:invite|add|remove)\\s+${NAME}(?:\\s+(?!to\\b|from\\b)[\\p{L}'’-]+)?\\s+(?:to|from)\\s+${TEAM}`)],
  ["venue_settings", whole("(?:change|set|edit|update)\\s+(?:(?:the|our|my)\\s+)?(?:venue(?:['’]s)?\\s+)?(?:time\\s*zone|currency)")],
  ["venue", whole("(?:add|create|set\\s+up)\\s+(?:a|another)\\s+(?:new\\s+)?venue")],
  ["password", whole("(?:reset|change|update)\\s+(?:my|the)\\s+password|(?:i\\s+)?forgot\\s+my\\s+password")],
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
  write_off: `Bottles are written off on the Service screen, not here: “Write off” for a sealed bottle, “Waste” for what is lost from an open one. ${MENU}`,
  undo_pour: `If the last pour or waste can still be undone, that is done on the Service screen, not here. ${MENU}`,
  undo_delivery: "If a delivery can still be corrected, that is done on the Receive screen, under “Past receipts and corrections”. It takes the right to correct deliveries, which the restaurant’s owner gives. A delivery recorded from Ask can also have an Undo button on its card.",
  order: "Terroir doesn’t place orders. The Purchasing screen can help you decide what to order.",
  team: "Only the restaurant’s owner can change who has access, on the Team screen. Someone new needs their own Terroir account first.",
  venue: "Only the restaurant’s owner can add a venue, on the Set up screen.",
  venue_settings: "Only the restaurant’s owner can change the time zone and currency, under Venue settings. The currency may be fixed once prices or costs are recorded.",
  password: "You change your password on your account page, with your current one. If you forgot it, ask the owner of your venue’s account to help you sign in.",
  sign_out: "You sign out on your account page.",
};

export const redirectText = (job: RedirectJob): string => `${SAY[job]} Nothing was changed.`;
