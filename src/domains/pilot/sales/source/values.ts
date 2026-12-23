import { MAX_PRICE_MINOR } from "./contract";
import type { LocalTime } from "./local-time";
import type { SalesFileProfile } from "./profile";

type DecimalMark = SalesFileProfile["decimalMark"];
type DateOrder = "ymd" | "dmy" | "mdy";
type Clock = "24h" | "12h";
type Decimal = { negative: boolean; whole: string; fraction: string };

/** Reads digits only, never a float. Thousands marks are read only where the caller allows them. */
function readDecimal(value: string, mark: DecimalMark, grouping: boolean): Decimal | null {
  const text = value.trim().replace(/^[-\u2212]\s*/, "-");
  const point = mark === "." ? "\\." : ",";
  const thousands = mark === "." ? "," : "\\.";
  // A space inside a number is a thousands mark or a mistake, never something to close up.
  const whole = grouping ? `\\d+|\\d{1,3}(?:${thousands}\\d{3})+|\\d{1,3}(?:\\s\\d{3})+` : "\\d+";
  const match = new RegExp(`^(-?)(${whole})(?:${point}(\\d+))?$`).exec(text);
  if (!match) return null;
  return { negative: match[1] === "-", whole: match[2].replace(/[.,\s]/g, "").replace(/^0+(?=\d)/, ""), fraction: match[3] ?? "" };
}

/** "2", "2.00" or "-1". Null for a part quantity or anything else. */
export function readQuantity(value: string, mark: DecimalMark): { amount: number; negative: boolean } | null {
  const decimal = readDecimal(value, mark, false);
  if (!decimal || /[^0]/.test(decimal.fraction) || decimal.whole.length > 7) return null;
  return { amount: Number(decimal.whole), negative: decimal.negative };
}

const NO_MINOR = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_MINOR = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
const minorDigits = (currency: string) => (NO_MINOR.has(currency) ? 0 : THREE_MINOR.has(currency) ? 3 : 2);

export function isKnownCurrency(currency: string): boolean {
  return Intl.supportedValuesOf("currency").includes(currency);
}

/** The ways a price may name its currency, longest first so "CA$" is not read as "$". */
function currencyMarks(currency: string): string[] {
  const symbols = (["symbol", "narrowSymbol"] as const).map((currencyDisplay) => new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay })
    .formatToParts(0).find((part) => part.type === "currency")?.value.replace(/\s+/g, " ") ?? currency);
  return [currency, ...symbols].sort((a, b) => b.length - a.length);
}

/** Takes one currency mark off the start, after any minus, or off the end. Anywhere else it is a mistake and stays. */
function withoutCurrency(value: string, currency: string): string {
  const text = value.trim();
  const minus = /^[-\u2212]\s*/.exec(text)?.[0] ?? "";
  const amount = text.slice(minus.length);
  for (const mark of currencyMarks(currency)) {
    if (amount.startsWith(mark)) return minus + amount.slice(mark.length).trimStart();
    if (amount.endsWith(mark)) return minus + amount.slice(0, -mark.length).trimEnd();
  }
  return text;
}

/** "$1,234.50" or "14,50 EUR" in whole minor units. Null when it is not a price in this currency or has a part of a cent. */
export function readPrice(value: string, mark: DecimalMark, currency: string): { amountMinor: number; negative: boolean } | null {
  const decimal = readDecimal(withoutCurrency(value, currency), mark, true);
  const digits = minorDigits(currency);
  if (!decimal || /[^0]/.test(decimal.fraction.slice(digits))) return null;
  const amountMinor = Number(decimal.whole + decimal.fraction.slice(0, digits).padEnd(digits, "0"));
  return amountMinor > MAX_PRICE_MINOR ? null : { amountMinor, negative: decimal.negative };
}

function readDate(value: string, order: DateOrder): Pick<LocalTime, "year" | "month" | "day"> | null {
  const match = order === "ymd"
    ? /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(value)
    : /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})$/.exec(value);
  if (!match) return null;
  const [first, second, third] = [match[1], match[3], match[4]].map(Number);
  if (order === "ymd") return { year: first, month: second, day: third };
  const year = match[4].length === 2 ? 2000 + third : third;
  return order === "dmy" ? { year, month: second, day: first } : { year, month: first, day: second };
}

/** A 12-hour file must say AM or PM on every time; without it, 7:30 could be morning or evening. */
function readTime(value: string, clock: Clock): Pick<LocalTime, "hour" | "minute" | "second"> | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*([ap])\.?m\.?)?$/i.exec(value);
  if (!match || Boolean(match[4]) !== (clock === "12h")) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? 0);
  if (clock === "12h") {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (match[4].toLowerCase() === "p" ? 12 : 0);
  }
  return hour > 23 || minute > 59 || second > 59 ? null : { hour, minute, second };
}

export function readLocalTime(date: string, time: string, order: DateOrder, clock: Clock): LocalTime | null {
  const day = readDate(date, order);
  const at = readTime(time, clock);
  return day && at ? { ...day, ...at } : null;
}

/** "22/12/2026 19:30", "2026-12-22T19:30:00" or "12/22/2026, 7:30 PM". */
export function splitDateAndTime(value: string): [date: string, time: string] | null {
  const match = /^([\d./-]+)(?:T|,?\s+)(\d.*)$/.exec(value);
  return match ? [match[1], match[2]] : null;
}

/** A time that states its own offset, in UTC to the second. Null without an offset, outside 2000 to 2099 or for a date that does not exist. */
export function readOffsetTime(value: string): string | null {
  const match = /^(20\d{2}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?(?:\.\d+)?\s?(Z|[+-]\d{2}:?\d{2})$/.exec(value);
  if (!match) return null;
  const local = `${match[1]}T${match[2]}${match[3] ?? ":00"}`;
  const naive = Date.parse(`${local}Z`);
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 19) !== local) return null;
  const offset = match[4] === "Z" ? "Z" : `${match[4].slice(0, 3)}:${match[4].slice(-2)}`;
  const instant = Date.parse(`${local}${offset}`);
  return Number.isFinite(instant) ? new Date(instant).toISOString().replace(".000Z", "Z") : null;
}
