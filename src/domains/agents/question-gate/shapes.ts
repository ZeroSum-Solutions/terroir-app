/**
 * Every sentence the live assistant takes. A message passes only when all of
 * it is one of these, so a word that isn't here is refused, whatever it means.
 *
 * A slot takes a whole name from the venue's records: {wine} a wine, its
 * producer or both, {producer} a producer, {place} a place. {stocked} is a place
 * whose label says it is one, wherever "in" could ask what is in a wine. All else is fixed words, numbers and
 * dates. Square brackets hold a part that may be left out. Written as plain small letters without marks, as `fold` leaves them.
 */
const NUMBER = "(?:\\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|an?|a dozen)";
const DAY = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)";
const DATE = `(?: (?:today|yesterday|tonight|recently|yet|this (?:morning|week|month)|last (?:night|week|month|${DAY})|(?:on |since )?${DAY}|in the last ${NUMBER} (?:days|weeks)))?`;
const UNITS = "(?:bottles?|cases?|magnums?|packages?|kegs?|cans)";
/** "Of" is needed, since a wine may be called For My Mother. */
const OF = `(?:(?:open |sealed )?${UNITS} of )?[(?:open|sealed) ][(?:the|our) ]`;
/** A vintage and a size may follow a wine's name. */
const RELEASE = "(?: (?:19|20)\\d\\d| nv)?(?: \\d{3,4} ?ml)?";
const WINE = `{wine}${RELEASE}`;
/** Written before a wine too: "2019 Merlot". */
const YEAR = "(?:(?:19|20)\\d\\d )?";
const LEFT = "(?: (?:(?:do )?we (?:still )?have|have we got|are there|is there|are|is))?(?: (?:left|in stock|on hand|open|sealed))?";
const IN = " (?:in|on|at) (?:the |our )?{stocked}";
const CAME = "(?:came in|arrived|was delivered|were delivered|did we (?:receive|get))";
const INVOICE = "(?: invoice(?: number)? \\d{1,12})?";

export const WHOLE: readonly string[] = [
  // Stock
  "what is in stock(?: here)?", "what do we have(?: left| in stock| open)?", "what is (?:left|open|low|running low)", "(?:do we have )?any open bottles", "show (?:me )?(?:the )?open bottles", `what is open${IN}`, "(?:which|what) (?:bottles|wines) are open", "show (?:me )?(?:the |our )?stock", "how many (?:open |sealed )?bottles do we have(?: left| in stock| open)?", "check stock on this wine",
  `how (?:many|much) ${OF}${YEAR}${WINE}${LEFT}`, `how much is left in (?:the )?${WINE}`, `how many ${OF}${WINE}(?: are)?${IN}`,
  `(?:is there |are there |got )?any (?:more )?${OF}${WINE}(?: left| in stock| open)`, `any ${OF}${WINE}${IN}`, `got any (?:more )?${OF}${WINE}`, `(?:are we|have we run) out of ${WINE}`, `${WINE} (?:stock|left|in stock)`, `show (?:me )?(?:the )?${WINE}`, `how many ${OF}${WINE} do we have${IN}`, "how many of this wine do we have(?: left)?",
  ...["(?:left|in stock|open)", IN.trim()].flatMap((end) => ["do (?:we|you) (?:still )?have", "have we got"].map((have) => `${have} (?:any |a )?(?:more )?${OF}${WINE}[ ${end}]`)),
  `is (?:the )?${WINE} (?:in stock|out of stock|open|left)`, `is (?:the )?${WINE}${IN}`, `how long has (?:the )?${WINE} been open`,
  // Places
  `where (?:is|are|do we keep) [(?:the|our) ]${WINE}`, `(?:which|what) (?:rack|bin|shelf|fridge|room|place) is (?:the )?${WINE} in`, "what is (?:in|on|at) (?:the |our )?{stocked}", `what do we have${IN}`, `(?:which|what) (?:bottles|wines) are${IN}`, `how many bottles (?:are|do we have)${IN}`, "show (?:me )?(?:the |our )?{place}",
  `move ${NUMBER} ${OF}${WINE}[ from (?:the |our )?{place}] to (?:the |our )?{place}`,
  // Deliveries
  `what ${CAME}${DATE}[ from {producer}]`, "(?:show (?:me )?)?(?:the )?(?:recent|latest|last) deliver(?:y|ies)", `(?:any|were there any) deliveries${DATE}`, "when (?:is the next|was the last) delivery", `when did (?:the )?${WINE} (?:arrive|come in)`, `did we (?:get|receive) (?:the )?${WINE}${DATE}`, `(?:has|did) (?:the )?${WINE} (?:arrived?|come in)${DATE}`, `how many ${OF}${WINE} ${CAME}${DATE}`,
  `can we receive ${OF}${WINE}`, "(?:which|what) wines can we receive(?: here)?", "(?:which|what) wines are approved(?: here)?", `receive ${NUMBER} ${OF}${WINE}[ from {producer}]${INVOICE}`,
  `(?:(?:we |just |we just )?received |(?:we |just |we just )got )${NUMBER} ${OF}${WINE}${DATE}[ from {producer}]${INVOICE}`, `${NUMBER} ${OF}${WINE} (?:just )?(?:came in|arrived)${DATE}[ from {producer}]${INVOICE}`,
  // Counts
  `(?:i |we )?counted ${NUMBER} ${OF}${WINE}[${IN}]`, `(?:i|we) counted ${NUMBER} sealed(?: and \\d{1,4} ?ml open)?`, `count (?:the )?${WINE}`, "count (?:the |our )?{place}", `when did we last (?:count|get|receive) (?:the )?${WINE}`, "when did we last count (?:the |our )?{place}", "when was the last count",
  `why are we short[ on (?:the )?${WINE}](?: today| tonight)?`, "explain the variance", "what is missing", "what are we (?:(?:running )?low on|out of)", `are we (?:running )?low on ${WINE}`, "what do we need to (?:order|reorder|count)", `do we need (?:more|to order|to order more) ${WINE}`,
  // What is open on the page
  "what is this(?: bottle| delivery| count)?", "what happened to this (?:bottle|wine|delivery|count)", `what happened to the ${WINE}`,
];

/** These mean something only right after an accepted question. */
export const FOLLOW_UPS: readonly string[] = [
  `(?:and |what about |how about |and what about )?(?:the )?${WINE}`, "(?:and |what about |and what about )?(?:in |on |at )?(?:the |our )?{stocked}", "how many (?:are )?(?:left|open|sealed|in stock)", `how many are${IN}`, "where (?:are they|is it)", "(?:which|what) (?:rack|bin|shelf|fridge|room|place)", "yes|yeah|yep|no|never mind", `${NUMBER} ${UNITS}`, "\\d{2,4} ?ml",
];
