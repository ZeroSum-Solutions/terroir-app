import { isYear } from "../follow-up/amounts";

const UNIT = "(?:sealed\\s+)?(?:bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\\s_-]*in[\\s_-]*box(?:es)?|boxes)\\b";
const SPELLED = "(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";

/** "1,000" is one number. A comma with a space after it, or with fewer digits, is left as it is. */
export const ungroupNumbers = (text: string) => text.replace(/(?<![\w.,-])\d{1,3}(?:,\d{3})+(?![\d,]|\.\d)/g, (number) => number.replaceAll(",", ""));

const DOZEN = `(?:(?:(?:about|half|\\d+(?:\\.\\d+)?|${SPELLED}|several|(?:a\\s+)?few|(?:a\\s+)?couple(?:\\s+of)?)\\s+)+)dozens?\\b(?:\\s+of\\b)?`;
const RANGE = "(?:between\\s+)?\\d+\\s*(?:-|–|—|to\\b|or\\b|and\\b)\\s*\\d+";
/** The second number of a range or a pair. A year or a size there is the wine's: "6 x 2019 Chablis", "6, 375ml Chablis". */
const SECOND = "(?!(?:1[89]|2[01])\\d{2}(?!\\d))\\d+(?!\\d)(?!(?:\\.\\d+)?\\s*(?:ml|cl|l|millilit(?:er|re)s?|centilit(?:er|re)s?|lit(?:er|re)s?)\\b)(?!\\.\\d)";
/** An amount no single whole number was said for: "2 dozen", "6-12", "1,5", "2 x 6", "6+", "6 and a half". */
const NO_NUMBER = new RegExp(`^(?:${DOZEN}|(?:between\\s+)?\\d+\\s*(?:-|–|—|to\\b|or\\b|and\\b|[,/x×])\\s*${SECOND}|\\d+\\s*(?:\\+|½)|\\d+\\s+and\\s+a\\s+half\\b)`, "i");

/** How much of the text is an amount that can't be used, when it opens with one. */
export const unusableAmount = (text: string): string | undefined => NO_NUMBER.exec(text)?.[0];

const DOZEN_SAID = new RegExp(`(?:^|[\\s,])(${DOZEN}(?:\\s*${UNIT})?)`, "i");
const RANGE_SAID = new RegExp(`(?:^|[\\s,])(${RANGE}\\s*${UNIT})`, "i");
const UNIT_AT_END = new RegExp(`${UNIT}$`, "i");
const RANGE_ALONE = new RegExp(`^\\s*(?:${RANGE}|\\d+\\s*(?:\\+|½)|\\d+,\\d+)[\\s.!]*$`, "i");

/** A reply without the dozen or the range in it, and the unit that was said with it. Undefined when it holds neither. "2019 or 2020" are vintages. */
export function withoutUnusable(text: string): { rest: string; unit?: string } | undefined {
  if (RANGE_ALONE.test(text)) return (text.match(/\d+/g) ?? []).some(isYear) ? undefined : { rest: "" };
  const found = DOZEN_SAID.exec(text) ?? RANGE_SAID.exec(text);
  if (!found) return undefined;
  const unit = UNIT_AT_END.exec(found[0])?.[0];
  return { rest: `${text.slice(0, found.index)} ${text.slice(found.index + found[0].length)}`.replace(/^[\s,]+|[\s,]+$/g, ""), ...(unit === undefined ? {} : { unit }) };
}

export const AMOUNT_NOTE = "A dozen or a range isn’t used, so give one whole number.";
export const isPartNote = (value: string, unit: string, about: "count" | "receive" = "receive") =>
  `“${value}” is also part of a wine’s name, vintage or size, so it wasn’t used. If ${about === "count" ? `you counted ${value}` : `${value} arrived`}, say “${value} ${unit}”.`;

const WITH_UNIT = new RegExp(`(?<![\\w.-])\\d+\\s*${UNIT}`, "gi");
const AND_MORE = new RegExp(`(?:\\band\\b|\\bplus\\b|&)\\s*(?:also\\s+|then\\s+)?(\\d+)\\s+(?!(?:ml|cl|l|or|to)\\b)(?:of\\s+)?(?:the\\s+)?[\\p{L}\\d]`, "giu");

/** "6 bottles of Chablis and 4 bottles of Merlot", "the 2019 and 4 of the 2020": more than one amount was said. */
export const saysSeveral = (text: string) => (text.match(WITH_UNIT) ?? []).length > 1 || [...text.matchAll(AND_MORE)].some(([, number]) => !isYear(number));

export const SEVERAL = "Each delivery is one wine and one amount, and this says more than that. No delivery was prepared. Say them one at a time, such as “Receive 6 bottles of Nebbiolo”.";
