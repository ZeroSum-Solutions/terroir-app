import { normalizeText, tokenize } from "../parse-intent";
import { parseUnitToken, parseWineDetails, type ReceivingPackageKind, type WineDetails } from "../receiving/receiving-handler";

export type DeliveriesRequest = { kind: "deliveries"; days: number; /** "in the last 7 days" */ period: string; wineTokens: string[] };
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
const AMOUNT_LEAD = /^\s*(?:(?:\d+(?:\.\d+)?|more|some|any|an?|the)\s+)*(?:(bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\s_-]*in[\s_-]*box(?:es)?)\s+(?:of\s+)?)?/i;
const UNNAMED = /^(?:(?:this|that|it|these|those|one)(?:\s+(?:one|wine|bottle|package))?)?$/i;

const HAPPENED = /\bwhat(?:['’]?s|\s+has|\s+have)?\s+happened\s+(?:to|with)\b/i;
const HISTORY = /\bhistory\b/i;
const WHEN_OR_WHO = new RegExp(`${LEAD}(?:when|who)\\b.*\\b(?:open(?:ed)?|pour(?:ed)?|closed?|moved?|count(?:ed)?)\\b`, "i");
const THIS_BOTTLE = /\b(?:this|that|it|its|bottle)\b/i;
const ON_PAGE = /\b(?:this|its?|that\s+(?:bottle|one))\b/i;
const HISTORY_WORDS = new Set(["happened", "has", "history", "with", "that", "its", "was", "when", "who", "opened", "poured", "pour", "close", "closed", "move", "moved",
  "did", "last", "first", "been", "s", "and", "so", "ok", "okay", "what", "see", "full", "whole"]);

const ARRIVED = /\b(?:c[ao]me\s+in|delivered|arrived?|received?|deliver(?:y|ies)?|receipts?|shipments?|arrivals?)\b/i;
const NOT_PAST = /\b(?:tomorrow|next|coming|expect(?:ed|ing)?|due|will|going\s+to|should|orders?|ordered|how\s+(?:do|can|should|to))\b/i;
const DELIVERY_ASK = new RegExp(`${LEAD}(?:what(?:['’]?s)?|which|when|did|has|have|how\\s+(?:many|much)|any(?:thing)?|show|list|tell|check|were|was)\\b`, "i");
const DELIVERY_NAME = new RegExp(`${LEAD}(?:(?:the|our|my)\\s+)?(?:(?:recent|latest|last|newest|today['’]?s|yesterday['’]?s|this\\s+week['’]?s)\\s+(?:deliver(?:y|ies)|receipts?|shipments?|arrivals?)|deliveries|shipments|arrivals)\\b`, "i");
const DELIVERY_WORDS = new Set(["came", "come", "been", "was", "were", "delivered", "arrive", "arrived", "receive", "received", "delivery", "deliveries", "receipt",
  "receipts", "shipment", "shipments", "arrival", "arrivals", "did", "has", "anything", "everything", "new", "recent", "recently", "latest", "newest", "last", "past",
  "when", "since", "during", "within", "over", "our", "my", "get", "s", "and", "so", "ok", "okay", "but", "also", "today", "yesterday", "tonight", "week", "weeks", "month",
  "months", "year", "day", "days", "morning", "afternoon", "evening", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "far", "with", "by", "that", "total",
  "lately", "had", "every", "each", "just", "already", "deliver", "supplier", "suppliers", "currently"]);

const MAX_DAYS = 365;
const UNIT_DAYS: Readonly<Record<string, number>> = { day: 1, week: 7, month: 31 };
const PERIOD = /\b(?:last|past|previous)\s+(\d{1,4})\s+(day|week|month)s?\b/i;

/** The days to look back over. A venue keeps no time zone, so "today" is the last 24 hours and says so. */
function periodOf(text: string): { days: number; period: string; rest: string } {
  const span = PERIOD.exec(text);
  const last = (days: number, rest = text) => ({ days, period: days === 1 ? "in the last 24 hours" : `in the last ${days} days`, rest });
  if (span) return last(Math.min(MAX_DAYS, Math.max(1, Number(span[1]) * UNIT_DAYS[span[2].toLowerCase()])), text.replace(span[0], " "));
  if (/\b(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/i.test(text)) return last(1);
  if (/\byesterday\b/i.test(text)) return last(2);
  if (/\b(?:last|previous)\s+week\b/i.test(text)) return last(14);
  if (/\bweek\b|day\b/i.test(text)) return last(7);
  if (/\b(?:last|previous)\s+month\b/i.test(text)) return last(62);
  if (/\byear\b/i.test(text)) return last(MAX_DAYS);
  return last(30);
}

function parseCatalog(text: string): CatalogRequest | null {
  if (WHAT_CAN_RECEIVE.test(text)) return { kind: "catalog", details: { wineQuery: "" }, unnamed: false };
  const found = CAN_RECEIVE.exec(text) ?? ON_LIST.exec(text);
  if (!found) return null;
  const lead = AMOUNT_LEAD.exec(found[1])!;
  const { packageKind } = parseUnitToken(lead[1]);
  const { wineQuery, vintage, volumeMl } = parseWineDetails(found[1].slice(lead[0].length));
  const unnamed = UNNAMED.test(wineQuery) && vintage === undefined && volumeMl === undefined;
  return { kind: "catalog", unnamed, details: { wineQuery: UNNAMED.test(wineQuery) ? "" : wineQuery,
    ...(vintage === undefined ? {} : { vintage }), ...(volumeMl === undefined ? {} : { volumeMl }), ...(packageKind ? { packageKind } : {}) } };
}

function parseHistory(text: string): HistoryRequest | null {
  const asks = HAPPENED.test(text) || (HISTORY.test(text) && !ARRIVED.test(text)) || (WHEN_OR_WHO.test(text) && THIS_BOTTLE.test(text));
  if (!asks) return null;
  return { kind: "history", named: !ON_PAGE.test(text) && tokenize(text).some((word) => !HISTORY_WORDS.has(word)) };
}

function parseDeliveries(text: string): DeliveriesRequest | null {
  if (NOT_PAST.test(text) || !(DELIVERY_NAME.test(text) || (DELIVERY_ASK.test(text) && ARRIVED.test(text)))) return null;
  const { rest, ...window } = periodOf(text);
  return { kind: "deliveries", ...window, wineTokens: tokenize(rest).filter((word) => !DELIVERY_WORDS.has(word)) };
}

/** Questions that one read tool answers: recent deliveries, a bottle's history, what is on the page, what can be received. */
export function parseLookup(raw: string): LookupRequest | null {
  const text = raw.trim();
  if (normalizeText(text) === "") return null;
  if (DESCRIBE.test(text)) return { kind: "describe" };
  return parseCatalog(text) ?? parseHistory(text) ?? parseDeliveries(text);
}
