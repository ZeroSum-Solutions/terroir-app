import { normalizeText, tokenize } from "../parse-intent";
import { DAYS_TO_READ, type CalendarPeriod } from "./calendar";
import { parseUnitToken, parseWineDetails, sizeInWords, type ReceivingPackageKind, type WineDetails } from "../receiving/receiving-handler";

export type DeliveriesRequest = { kind: "deliveries"; days: number; /** "in the last 7 days", or the calendar days that were named. */ period: string | CalendarPeriod; /** What about the time that was named can't be looked up. */ note?: string; wineTokens: string[]; /** "375ml", held to the size of a wine and never to a number in its name. */ sizeMl?: number };
export type HistoryRequest = { kind: "history"; /** The question names a wine instead of the bottle on the page. */ named: boolean };
export type DescribeRequest = { kind: "describe" };
export type CatalogRequest = { kind: "catalog"; details: WineDetails & { packageKind?: ReceivingPackageKind }; /** "Can we receive this?" */ unnamed: boolean };
export type LookupRequest = DeliveriesRequest | HistoryRequest | DescribeRequest | CatalogRequest;

const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually)[\\s,]+)*";
const THING = "(?:one|wine|bottle|package|delivery|thing|item)";
const DESCRIBE = new RegExp(`${LEAD}(?:(?:what(?:['’]?s|\\s+is)|tell\\s+me\\s+(?:more\\s+)?about|describe)\\s+(?:this|that|it)(?:\\s+${THING})?|(?:what|which)\\s+${THING}\\s+is\\s+(?:this|that|it)|what\\s+am\\s+i\\s+looking\\s+at)\\s*[?.!]*\\s*$`, "i");

const CAN_RECEIVE = new RegExp(`${LEAD}(?:(?:can|could|may)\\s+(?:we|i|you)|(?:are\\s+we|am\\s+i)\\s+(?:able|allowed)\\s+to)\\s+(?:receive|accept|take\\s+in)\\b(.*)$`, "i");
const WHAT_CAN_RECEIVE = new RegExp(`${LEAD}(?:what|which)(?:\\s+(?:wines?|bottles?))?\\s+can\\s+(?:we|i)\\s+receive\\s*[?.!]*\\s*$`, "i");
const ON_LIST = new RegExp(`${LEAD}(?:is|are|do\\s+we\\s+have|have\\s+we\\s+got)\\s+(.+?)\\s+(?:on|in)\\s+(?:our|the|my|your)\\s+(?:wine\\s+)?(?:list|catalogu?e?)\\s*[?.!]*\\s*$`, "i");
const UNIT = "(?:bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\\s_-]*in[\\s_-]*box(?:es)?)\\b";
/** "6 bottles of", "some", "a case of". A number is an amount only with a unit after it: "19 Crimes" is a name. */
const AMOUNT_LEAD = new RegExp(`^\\s*(?:(?:(?:more|some|any|an?|the)\\b|\\d+(?:\\.\\d+)?(?=\\s*(?:more\\s+)?${UNIT}))\\s*)*(?:(${UNIT})\\s*(?:of\\s+)?)?`, "i");
const UNNAMED = /^(?:(?:this|that|it|these|those|one)(?:\s+(?:one|wine|bottle|package))?)?$/i;

const HAPPENED = /\bwhat(?:['’]?s|\s+has|\s+have)?\s+happened\s+(?:to|with)\b/i;
const HISTORY = /\bhistory\b/i;
const WHEN_OR_WHO = new RegExp(`${LEAD}(?:when|who)\\b.*\\b(?:open(?:ed)?|pour(?:ed)?|closed?|moved?|count(?:ed)?)\\b`, "i");
const THIS_BOTTLE = /\b(?:this|that|it|its|bottle)\b/i;
/** "This bottle", "that one", "this?" or "it". "This week" and "this bottle of Chablis" point at something else. */
const ON_PAGE = /\b(?:its?\b|(?:this|that)(?:\s+(?:open\s+)?(?:bottle|one)\b(?!\s+of\b)|\s*[?.!]*\s*$))/i;
/** What the history is asked of, right after "happened to" or "history of". */
const SUBJECT = /\b(?:happened\s+(?:to|with)|history\s+(?:of|for|on))\s+(?:(?:the|our|my|open|same)\s+)*([^\s?.!,]+)/i;
const TIME_WORDS = ["today", "yesterday", "tonight", "week", "weeks", "month", "months", "year", "day", "days", "morning", "afternoon", "evening", "night", "monday", "tuesday",
  "wednesday", "thursday", "friday", "saturday", "sunday", "since", "during", "within", "over", "past", "recently", "lately", "ago", "hour", "hours", "far"];
const HISTORY_WORDS = new Set(["happened", "has", "history", "with", "that", "its", "was", "when", "who", "opened", "poured", "pour", "close", "closed", "move", "moved",
  "did", "last", "first", "been", "s", "and", "so", "ok", "okay", "what", "see", "full", "whole", "our", "my", "same", "yet", "just", ...TIME_WORDS]);

const ARRIVED = /\b(?:c[ao]me\s+in|delivered|arrived?|received?|deliver(?:y|ies)?|receipts?|shipments?|arrivals?)\b/i;
const NOT_PAST = /\b(?:tomorrow|next|coming|expect(?:ed|ing)?|due|will|going\s+to|should|orders?|ordered|how\s+(?:do|can|should|to))\b/i;
const DELIVERY_ASK = new RegExp(`${LEAD}(?:what(?:['’]?s)?|which|when|did|has|have|how\\s+(?:many|much)|any(?:thing)?|show|list|tell|check|were|was)\\b`, "i");
const DELIVERY_NAME = new RegExp(`${LEAD}(?:(?:the|our|my)\\s+)?(?:(?:recent|latest|last|newest|today['’]?s|yesterday['’]?s|this\\s+week['’]?s)\\s+(?:deliver(?:y|ies)|receipts?|shipments?|arrivals?)|deliveries|shipments|arrivals)\\b`, "i");
const DELIVERY_WORDS = new Set(["came", "come", "been", "was", "were", "delivered", "arrive", "arrived", "receive", "received", "delivery", "deliveries", "receipt",
  "receipts", "shipment", "shipments", "arrival", "arrivals", "did", "has", "anything", "everything", "new", "recent", "latest", "newest", "last", "previous",
  "when", "our", "my", "get", "s", "and", "so", "ok", "okay", "but", "also", "with", "by", "that", "total",
  "had", "before", "every", "each", "just", "already", "deliver", "supplier", "suppliers", "currently", ...TIME_WORDS]);

const MAX_DAYS = 365;
const UNIT_DAYS: Readonly<Record<string, number>> = { day: 1, week: 7, month: 31 };
const PERIOD = /\b(?:last|past|previous)\s+(\d{1,4})\s+(day|week|month)s?\b/i;

const MONTH = "(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)";
const WEEKDAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)day";
/** Times this can't look up. Each is named in the answer, and never taken for a wine: "in November", "3 days ago", "on Monday". A month after "of" or "from" can start a wine's name, so it has to end the phrase. */
const UNREAD = new RegExp(`\\b(?:between\\s+${MONTH}.*?\\s+and\\s+${MONTH}(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?|(?:from|for|of|by)\\s+${MONTH}(?=\\s*(?:\\d|[?.!,]|$))(?:\\s+\\d{1,4}(?:st|nd|rd|th)?)?`
  + `|(?:in|since|during|last|this|early|late|until|before)\\s+(?:(?:the\\s+)?(?:start|end|middle)\\s+of\\s+)?${MONTH}(?:\\s+(?:\\d{4}|\\d{1,2}(?:st|nd|rd|th)?))?`
  + `|(?<!\\bday\\s)before\\s+(?:today|yesterday|(?:this|last)\\s+(?:week|month))|(?:the\\s+)?(?:week|month)\\s+before\\s+last`
  + `|(?:on\\s+)?(?:(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?)(?:,?\\s+\\d{4})?|on\\s+the\\s+\\d{1,2}(?:st|nd|rd|th)|\\d{4}-\\d{2}-\\d{2}`
  + `|(?:(?:on|since|last|this)\\s+)+${WEEKDAY}s?|(?:\\d+|an?|two|three|four|five|six|few)\\s+(?:hour|day|week|month|year)s?\\s+ago|(?<!the\\s)(?:last|previous)\\s+year|(?:last|previous|this)\\s+(?:quarter|weekend|season|summer|spring|autumn|fall|winter))\\b`, "i");
const PART_OF_DAY = /\b(?:last\s+night|yesterday\s+(?:morning|afternoon|evening|night)|this\s+(?:morning|afternoon|evening)|tonight)\b/i;

/** The time a question names, and what is said when it is only partly understood. */
function windowOf(text: string): ReturnType<typeof periodOf> & { note?: string } {
  const unread = UNREAD.exec(text)?.[0];
  if (unread !== undefined) {
    const { days, period, rest } = periodOf(/year/i.test(unread) ? "last year" : text.replace(unread, " "));
    return { days, period, rest: /year/i.test(unread) ? text.replace(unread, " ") : rest,
      note: `“${unread}” isn’t a time this can look up. Ask for today, yesterday, this week, last month or the last 90 days instead.` };
  }
  const part = PART_OF_DAY.exec(text)?.[0];
  return { ...periodOf(text), ...(part === undefined ? {} : { note: `This covers the whole day, not only “${part.toLowerCase()}”.` }) };
}

/** The days to look back over. A day, week, month or year that is named is the venue's own; a number of days, "the past week" and no period at all run back from now. */
function periodOf(text: string): { days: number; period: string | CalendarPeriod; rest: string } {
  const span = PERIOD.exec(text);
  const last = (days: number, rest = text) => ({ days, period: days === 1 ? "in the last 24 hours" : `in the last ${days} days`, rest });
  const since = /\bsince\b/i.test(text);
  const named = (name: CalendarPeriod["name"], open = since) => ({ days: DAYS_TO_READ[name], period: { name, ...(open ? { since: true as const } : {}) }, rest: text });
  if (span) return last(Math.min(MAX_DAYS, Math.max(1, Number(span[1]) * UNIT_DAYS[span[2].toLowerCase()])), text.replace(span[0], " "));
  // "Last week and this week" is one stretch, from the first of them to now.
  for (const [unit, nearer] of [["month", "(?:this|last)\\s+week|this\\s+month|yesterday|today"], ["week", "this\\s+week|yesterday|today"]] as const) {
    if (new RegExp(`\\b(?:last|previous)\\s+${unit}\\b`, "i").test(text) && new RegExp(`\\b(?:${nearer})\\b`, "i").test(text)) return named(`last ${unit}`, true);
  }
  const today = /\b(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/i.test(text);
  if (/\bday\s+before\s+yesterday\b/i.test(text)) return named("the day before yesterday");
  if (/\b(?:yesterday|last\s+night)\b/i.test(text)) return named("yesterday", since || today);
  if (today) return named("today");
  if (/\b(?:last|previous)\s+week\b/i.test(text)) return named("last week");
  if (/\bpast\s+week\b/i.test(text)) return last(7);
  if (/\bweek\b/i.test(text)) return named("this week");
  if (/day\b/i.test(text)) return last(7);
  if (/\b(?:last|previous)\s+month\b/i.test(text)) return named("last month");
  if (/\bpast\s+month\b/i.test(text)) return last(31);
  if (/\bmonth\b/i.test(text)) return named("this month");
  if (/\b(?:this|the)\s+year\b/i.test(text)) return named("this year");
  if (/\byear\b/i.test(text)) return last(MAX_DAYS);
  return last(30);
}

function parseCatalog(text: string): CatalogRequest | null {
  if (WHAT_CAN_RECEIVE.test(text)) return { kind: "catalog", details: { wineQuery: "" }, unnamed: false };
  const found = CAN_RECEIVE.exec(text) ?? ON_LIST.exec(text);
  if (!found) return null;
  // The vintage and the size come out first, so neither is ever taken for an amount.
  const { wineQuery: named, vintage, volumeMl, oddSize } = parseWineDetails(found[1]);
  const lead = AMOUNT_LEAD.exec(named)!;
  const { packageKind } = parseUnitToken(lead[1]);
  // "A magnum of Chablis" leaves "of Chablis" once the size is out.
  const wineQuery = named.slice(lead[0].length).replace(/^(?:\d+\s+)?of\s+/i, "");
  // "Can we receive cans?" says what is wanted; "a bottle of this" doesn't.
  const unnamed = UNNAMED.test(wineQuery) && vintage === undefined && volumeMl === undefined && oddSize === undefined && !(wineQuery === "" && packageKind !== undefined);
  return { kind: "catalog", unnamed, details: { wineQuery: UNNAMED.test(wineQuery) ? "" : wineQuery,
    ...(vintage === undefined ? {} : { vintage }), ...(volumeMl === undefined ? {} : { volumeMl }), ...(oddSize === undefined ? {} : { oddSize }), ...(packageKind ? { packageKind } : {}) } };
}

function parseHistory(text: string): HistoryRequest | null {
  const asks = HAPPENED.test(text) || (HISTORY.test(text) && !ARRIVED.test(text)) || (WHEN_OR_WHO.test(text) && THIS_BOTTLE.test(text));
  if (!asks) return null;
  const names = (words: string) => tokenize(words).some((word) => !HISTORY_WORDS.has(word));
  const subject = SUBJECT.exec(text)?.[1];
  return { kind: "history", named: (subject !== undefined && names(subject)) || (!ON_PAGE.test(text) && names(text)) };
}

function parseDeliveries(text: string): DeliveriesRequest | null {
  if (NOT_PAST.test(text) || !(DELIVERY_NAME.test(text) || (DELIVERY_ASK.test(text) && ARRIVED.test(text)))) return null;
  const { rest, ...window } = windowOf(text);
  const words = sizeInWords(rest), size = /\b(\d+) ml\b/.exec(words);
  return { kind: "deliveries", ...window, wineTokens: tokenize(size ? words.replace(size[0], " ") : words).filter((word) => !DELIVERY_WORDS.has(word)), ...(size ? { sizeMl: Number(size[1]) } : {}) };
}

/** Questions that one read tool answers: recent deliveries, a bottle's history, what is on the page, what can be received. */
export function parseLookup(raw: string): LookupRequest | null {
  const text = raw.trim();
  if (normalizeText(text) === "") return null;
  if (DESCRIBE.test(text)) return { kind: "describe" };
  return parseCatalog(text) ?? parseHistory(text) ?? parseDeliveries(text);
}
