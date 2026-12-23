import { isYear, unitOf, withoutThanks, type SaidAmount } from "../follow-up/amounts";
import { asksSomething } from "../follow-up/answer";
import { foldWords, type Option } from "../follow-up/options";
import type { OpenQuestion } from "../follow-up/questions";
import { parseUnitToken, parseWineDetails, type ReceivingIntentDraft } from "./parse-receiving";
import { dayRefused, otherDay, placeIn, placeRefused, withoutVenueStock } from "./place";
import { REFERENCE_UNCLEAR, takeReference } from "./reference";
import { AMOUNT_NOTE, saysSeveral, SEVERAL, ungroupNumbers, withoutUnusable } from "./said-amount";

/** A reply to a question about a delivery, once what no wine's name can hold has been taken out of it. */
export type ScreenedReply = {
  /** The words left, to be read as an answer. */
  text: string;
  /** The request with the reference that was said, and without the last note. */
  intent: ReceivingIntentDraft;
  /** "Yes, 750 bottles": an amount, though a listed wine has that number too. */
  amount?: SaidAmount;
  /** A dozen or a range was said, so an amount is still to come. */
  unusable?: true;
};

/** Words that ask for something of their own, or tell of a count. */
const OWN_REQUEST = /^\s*(?:show|list|tell|check|find|count(?:ed|ing)?|inventory|stock)\b/i;
const CONDITION = /[\s,]+(?:in\s+(?:good|great|perfect|fine)\s+(?:condition|shape|order)|just\s+now|today|this\s+(?:morning|afternoon|evening))(?=[\s,.!]*$)/i;
/** "Not that one", "wrong wine". "Not 6" and "not cases" are about the amount. */
const TURNS_DOWN = /\b(?:not|isn['’]?t|wasn['’]?t)\s+(?!(?:\d|cases?\b|bottles?\b|cans?\b|kegs?\b|boxes\b|sure\b|yet\b|all\b|more\b|less\b|counted\b))\p{L}|\bwrong\b|\b(?:another|different|other)\s+(?:one|wine)\b/iu;
const SIZED = /^\s*((?:(?:yes|yeah|yep|ok|okay|correct|right|but|and|it\s+was|make\s+it)\b[\s,]*)*)(\d+)\s*(?:sealed\s+)?(bottles?|btls?|cans?|kegs?|bag[\s-]*in[\s-]*box(?:es)?|boxes)\b\s*,?\s*(?!of\b)(.*)$/i;
const TOLD = /\b(?:about|actually|all|altogether|and|approximately|arrived|around|at|bottles?|btls?|but|came|cans?|cases?|correct|counted|delivered|each|exactly|got|i|in|is|it|just|kegs?|least|maybe|more|most|not|of|ok|okay|only|or|per|please|received|roughly|sealed|so|sorry|that|the|there|think|total|units?|was|we|were|with|yeah|yep|yes)\b/gi;

/** "6 bottles of Merlot" where only an amount was asked for: it names something the question didn't. */
export const namesMore = (text: string) => /\p{L}{2,}/u.test(text.replace(TOLD, " "));
export const OTHER_WINE = "That names another wine or says more than the amount, so no delivery was prepared. Say the whole delivery again, such as “Receive 6 bottles of Nebbiolo”.";
const TURNED_DOWN = "You said that isn’t the wine that arrived, so no delivery was prepared. Say the whole delivery again with the right one, such as “Receive 6 bottles of Nebbiolo”.";

/**
 * Whether what stands beside an amount gives anything else: another wine,
 * vintage, size, container or number. The one wine the question is about may
 * be said again.
 */
function addsMore(said: string, options: readonly Option[]): boolean {
  const { wineQuery, vintage, volumeMl, oddSize, packageKind } = parseWineDetails(withoutThanks(` ${said}`));
  const [only] = options.length === 1 ? options : [];
  if (oddSize !== undefined || (vintage !== undefined && String(vintage).toLowerCase() !== only?.vintage)) return true;
  if ((volumeMl !== undefined && volumeMl !== only?.volumeMl) || (packageKind !== undefined && only !== undefined && packageKind !== only.kind)) return true;
  return foldWords(wineQuery.replace(TOLD, " ")).some((word) => /\d|\p{L}{2}/u.test(word) && !only?.name.includes(word));
}

/** An amount that is also a listed vintage or size, where it can't be picking one of several wines. */
function sizedAmount(text: string, options: readonly Option[], wants: OpenQuestion["wants"]): { amount: SaidAmount; text: string } | undefined {
  const [, lead, value, unit, rest] = SIZED.exec(text) ?? [];
  if (value === undefined || !(isYear(value) || options.some((option) => option.volumeMl === Number(value)))) return undefined;
  const picks = wants === "which" && options.some((option) => option.vintage === value || option.volumeMl === Number(value))
    && !options.every((option) => option.vintage === value || option.volumeMl === Number(value));
  return picks ? undefined : { amount: { value, unit: unitOf(unit) }, text: `${lead} ${rest}`.replace(/^[\s,]+|[\s,]+$/g, "") };
}

/**
 * Reads a reply for the parts of a delivery that no list of wines can settle:
 * its reference, a place, a day, a second delivery, a wine turned down. What
 * can't be used ends the request and is named, so no later answer picks it up
 * again without it.
 */
export function screenReply(raw: string, intent: ReceivingIntentDraft, options: readonly Option[], wants: OpenQuestion["wants"]): ScreenedReply {
  const { note: _, ...held } = intent;
  if (asksSomething(raw) || OWN_REQUEST.test(raw)) return { text: raw, intent: held };
  const refuse = (refusal: string): ScreenedReply => ({ text: raw, intent: { ...held, refusal } });
  const { text: words, ref, unclear } = takeReference(ungroupNumbers(raw));
  if (unclear) return refuse(REFERENCE_UNCLEAR);
  const text = withoutVenueStock(words).replace(CONDITION, "").trim();
  const names = options.map((option) => option.name);
  const place = placeIn(text, names), day = otherDay(text, names);
  if (place !== undefined) return refuse(placeRefused(place, true));
  if (day !== undefined) return refuse(dayRefused(day));
  if (saysSeveral(text)) return refuse(SEVERAL);
  const wantsAmount = wants === "amount" || wants === "bottles";
  if (wantsAmount && TURNS_DOWN.test(text)) return refuse(TURNED_DOWN);
  const next = ref === undefined ? held : { ...held, sourceRef: ref };
  const dozen = withoutUnusable(text);
  if (dozen !== undefined) {
    const { packageKind: container } = parseUnitToken(dozen.unit);
    // Nothing beside the amount is read where only an amount was asked for, so it must not be dropped unsaid.
    if (wantsAmount && (addsMore(dozen.rest, options) || (container !== undefined && options.length === 1 && options[0].kind !== container))) return refuse(OTHER_WINE);
    return { text: dozen.rest, unusable: true, intent: { ...next, note: AMOUNT_NOTE, ...(container === undefined ? {} : { container }), ...(wantsAmount ? {} : { quantity: 0, rawQuantity: "", bareNumber: undefined }) } };
  }
  const sized = sizedAmount(text, options, wants);
  if (!sized || !wantsAmount) return { intent: next, text, ...sized };
  return addsMore(sized.text, options) ? refuse(OTHER_WINE) : { intent: next, amount: sized.amount, text: "" };
}
